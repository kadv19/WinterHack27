import { GetCommand, ScanCommand, UpdateCommand } from "@aws-sdk/lib-dynamodb";
import { z } from "zod";
import {
  ForecastItemSchema,
  ShelterStatSchema,
  itemKey as makeItemKey,
  parseItemKey,
  type ForecastConfidence,
  type ForecastFactors,
  type ForecastItem,
  type Location,
  type Need,
  type PrePositionSuggestion,
  type ShelterStat,
} from "../../shared/contract";
import {
  COLD_NIGHT_LOOKAHEAD_HOURS,
  COLD_NIGHT_TEMP_C,
  FORECAST_BASE_DAYS,
  FORECAST_COLD_BASE_TEMP_C,
  FORECAST_COLD_MAX,
  FORECAST_COLD_MIN,
  FORECAST_COLD_PER_DEGREE,
  FORECAST_OCCUPANCY_TREND_MAX,
  FORECAST_OCCUPANCY_TREND_MIN,
  FORECAST_TREND_DAYS,
  WEATHER_CACHE_MINUTES,
} from "../../shared/scoring-constants";
import type { AppEnv } from "../lib/env";
import { resolveContext, type DomainOptions } from "./context";
import { buildEvent, eventPut } from "./events";
import { haversineKm } from "./geo";
import { listBundles, listLocations, listNeeds } from "./queries";
import { executeTransaction, TransactionConflictError } from "./tx";

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;
const WEATHER_CACHE_MS = WEATHER_CACHE_MINUTES * 60_000;
const FORECAST_HORIZON_HOURS = 48;
const OPEN_METEO_URL = "https://api.open-meteo.com/v1/forecast";
const WEEKDAYS = [
  "Sunday",
  "Monday",
  "Tuesday",
  "Wednesday",
  "Thursday",
  "Friday",
  "Saturday",
] as const;

export interface WeatherHour {
  readonly timeMs: number;
  readonly tempC: number;
}

export interface WeatherSnapshot {
  readonly available: boolean;
  readonly fetchedAt: number;
  readonly hourly: readonly WeatherHour[];
}

export type WeatherFetcher = (
  location: Location,
) => Promise<readonly WeatherHour[]>;

export interface ForecastOptions extends DomainOptions {
  readonly weatherFetcher?: WeatherFetcher;
}

export interface ForecastInput {
  readonly shelterId: string;
  readonly itemKey: string;
  readonly stats: readonly ShelterStat[];
  readonly minTempC?: number;
  readonly weatherAvailable?: boolean;
  readonly now: number;
}

export interface ForecastComputation {
  readonly predictedQty: number;
  readonly factors: ForecastFactors;
  readonly why: string;
  readonly confidence: ForecastConfidence;
  readonly simulated: boolean;
}

export interface GetForecastsInput {
  readonly shelterId?: string;
}

export interface ColdNightCheckResult {
  readonly checked: number;
  readonly changed: number;
  readonly on: number;
  readonly off: number;
  readonly skipped: number;
  readonly conflicts: number;
}

const WeatherHourSchema = z.object({
  timeMs: z.number().int().nonnegative(),
  tempC: z.number().finite(),
});

const WeatherCacheSchema = z.object({
  fetchedAt: z.number().int().nonnegative(),
  hourly: z.array(WeatherHourSchema).min(1),
});

type WeatherCache = z.infer<typeof WeatherCacheSchema>;

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function dateKey(epochMs: number): string {
  return new Date(epochMs).toISOString().slice(0, 10);
}

function itemLabel(itemKey: string): string {
  const parsed = parseItemKey(itemKey);
  if (parsed === null) {
    return "items";
  }
  return parsed.itemType === "blanket" ? "blankets" : "jackets";
}

function parseHourlyTime(raw: unknown): number | undefined {
  if (typeof raw === "number" && Number.isFinite(raw)) {
    return raw < 1_000_000_000_000 ? raw * 1000 : raw;
  }
  if (typeof raw === "string" && raw.trim() !== "") {
    const value = raw.trim();
    const ms = Date.parse(value.endsWith("Z") ? value : `${value}Z`);
    return Number.isFinite(ms) ? ms : undefined;
  }
  return undefined;
}

export function parseOpenMeteoPayload(
  payload: unknown,
  now: number,
): WeatherHour[] {
  if (typeof payload !== "object" || payload === null) {
    throw new Error("Open-Meteo response must be an object");
  }
  const hourly = (payload as { readonly hourly?: unknown }).hourly;
  if (typeof hourly !== "object" || hourly === null) {
    throw new Error("Open-Meteo response is missing hourly data");
  }
  const candidate = hourly as {
    readonly time?: unknown;
    readonly temperature_2m?: unknown;
  };
  if (!Array.isArray(candidate.temperature_2m)) {
    throw new Error("Open-Meteo response is missing hourly temperatures");
  }
  const times: readonly unknown[] = Array.isArray(candidate.time)
    ? candidate.time
    : [];
  const hours: WeatherHour[] = [];
  for (let index = 0; index < candidate.temperature_2m.length; index += 1) {
    const temperature = candidate.temperature_2m[index];
    if (typeof temperature !== "number" || !Number.isFinite(temperature)) {
      continue;
    }
    const parsedTime = parseHourlyTime(times[index]);
    const timeMs =
      parsedTime !== undefined
        ? parsedTime
        : now + index * HOUR_MS;
    hours.push({ timeMs: Math.round(timeMs), tempC: temperature });
  }
  if (hours.length === 0) {
    throw new Error("Open-Meteo response contained no usable temperatures");
  }
  hours.sort((a, b) => a.timeMs - b.timeMs);
  return hours;
}

export async function fetchOpenMeteoWeather(
  location: Location,
  now: number = Date.now(),
): Promise<WeatherHour[]> {
  const url = new URL(OPEN_METEO_URL);
  url.searchParams.set("latitude", String(location.lat));
  url.searchParams.set("longitude", String(location.lng));
  url.searchParams.set("hourly", "temperature_2m");
  url.searchParams.set("forecast_days", "2");

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 5000);
  try {
    const response = await fetch(url.toString(), {
      signal: controller.signal,
    });
    if (!response.ok) {
      throw new Error(`Open-Meteo responded with HTTP ${response.status}`);
    }
    const payload = (await response.json()) as unknown;
    return parseOpenMeteoPayload(payload, now);
  } finally {
    clearTimeout(timer);
  }
}

async function readWeatherCache(
  ddb: NonNullable<DomainOptions["ddb"]>,
  env: AppEnv,
  locationId: string,
): Promise<WeatherCache | undefined> {
  const response = await ddb.send(
    new GetCommand({
      TableName: env.TABLE_LOCATIONS,
      Key: { id: locationId },
      ProjectionExpression: "#weatherCache",
      ExpressionAttributeNames: { "#weatherCache": "weatherCache" },
      ConsistentRead: true,
    }),
  );
  if (response.Item === undefined) {
    return undefined;
  }
  const parsed = WeatherCacheSchema.safeParse(response.Item.weatherCache);
  return parsed.success ? parsed.data : undefined;
}

async function writeWeatherCache(
  ddb: NonNullable<DomainOptions["ddb"]>,
  env: AppEnv,
  locationId: string,
  cache: WeatherCache,
): Promise<void> {
  await ddb.send(
    new UpdateCommand({
      TableName: env.TABLE_LOCATIONS,
      Key: { id: locationId },
      UpdateExpression: "SET #weatherCache = :cache",
      ConditionExpression: "attribute_exists(#id)",
      ExpressionAttributeNames: {
        "#id": "id",
        "#weatherCache": "weatherCache",
      },
      ExpressionAttributeValues: {
        ":cache": cache,
      },
    }),
  );
}

export async function getWeatherSnapshot(
  location: Location,
  options?: ForecastOptions,
): Promise<WeatherSnapshot> {
  const resolved = resolveContext(options);
  const now = resolved.now;
  const cached = await readWeatherCache(
    resolved.ddb,
    resolved.env,
    location.id,
  );
  if (
    cached !== undefined &&
    cached.fetchedAt <= now &&
    now - cached.fetchedAt < WEATHER_CACHE_MS
  ) {
    return {
      available: true,
      fetchedAt: cached.fetchedAt,
      hourly: cached.hourly,
    };
  }

  try {
    const fetcher: WeatherFetcher =
      options?.weatherFetcher ??
      ((loc) => fetchOpenMeteoWeather(loc, now));
    const fetched = await fetcher(location);
    if (fetched.length === 0) {
      return { available: false, fetchedAt: 0, hourly: [] };
    }
    const cache: WeatherCache = {
      fetchedAt: now,
      hourly: fetched.map((hour) => ({
        timeMs: Math.round(hour.timeMs),
        tempC: hour.tempC,
      })),
    };
    await writeWeatherCache(resolved.ddb, resolved.env, location.id, cache);
    return {
      available: true,
      fetchedAt: cache.fetchedAt,
      hourly: cache.hourly,
    };
  } catch {
    return { available: false, fetchedAt: 0, hourly: [] };
  }
}

export function minTemperature(
  hourly: readonly WeatherHour[],
  fromMs: number,
  toMs: number,
  fallbackToAll = false,
): number | undefined {
  const inWindow = hourly.filter(
    (hour) => hour.timeMs >= fromMs && hour.timeMs <= toMs,
  );
  const candidates =
    inWindow.length > 0 ? inWindow : fallbackToAll ? hourly : [];
  if (candidates.length === 0) {
    return undefined;
  }
  let min = Number.POSITIVE_INFINITY;
  for (const hour of candidates) {
    if (hour.tempC < min) {
      min = hour.tempC;
    }
  }
  return Number.isFinite(min) ? min : undefined;
}

export function computeColdMultiplier(
  minTempC: number | undefined,
  weatherAvailable = minTempC !== undefined,
): number {
  if (!weatherAvailable || minTempC === undefined) {
    return FORECAST_COLD_MIN;
  }
  const coldDegrees = Math.max(0, FORECAST_COLD_BASE_TEMP_C - minTempC);
  return clamp(
    1 + FORECAST_COLD_PER_DEGREE * coldDegrees,
    FORECAST_COLD_MIN,
    FORECAST_COLD_MAX,
  );
}

function forecastWindowStats(
  stats: readonly ShelterStat[],
  shelterId: string,
  now: number,
): readonly ShelterStat[] {
  const byDate = new Map<string, ShelterStat>();
  for (const stat of stats) {
    if (stat.shelterId === shelterId) {
      byDate.set(stat.date, stat);
    }
  }
  const window: ShelterStat[] = [];
  for (let offset = 0; offset < FORECAST_BASE_DAYS; offset += 1) {
    const stat = byDate.get(dateKey(now - offset * DAY_MS));
    if (stat !== undefined) {
      window.push(stat);
    }
  }
  return window;
}

export function computeForecast(input: ForecastInput): ForecastComputation {
  const windowStats = forecastWindowStats(
    input.stats,
    input.shelterId,
    input.now,
  );
  const baseSum = windowStats.reduce(
    (sum, stat) => sum + (stat.deliveredByItemKey[input.itemKey] ?? 0),
    0,
  );
  const base = baseSum / FORECAST_BASE_DAYS;

  const occupancyValues = windowStats.map((stat) => stat.occupancy);
  const averageOccupancy =
    occupancyValues.length === 0
      ? 0
      : occupancyValues.reduce((sum, value) => sum + value, 0) /
        occupancyValues.length;
  const lastThreeOccupancy = occupancyValues.slice(0, FORECAST_TREND_DAYS);
  const recentOccupancy =
    lastThreeOccupancy.length === 0
      ? 0
      : lastThreeOccupancy.reduce((sum, value) => sum + value, 0) /
        lastThreeOccupancy.length;
  const occupancyTrend =
    averageOccupancy > 0
      ? clamp(
          recentOccupancy / averageOccupancy,
          FORECAST_OCCUPANCY_TREND_MIN,
          FORECAST_OCCUPANCY_TREND_MAX,
        )
      : 1;

  const weatherAvailable =
    input.weatherAvailable ?? input.minTempC !== undefined;
  const coldMultiplier = computeColdMultiplier(
    input.minTempC,
    weatherAvailable,
  );
  const predictedQty = Math.max(
    0,
    Math.round(base * occupancyTrend * coldMultiplier),
  );
  const simulated = windowStats.some((stat) => stat.simulated);
  const confidence: ForecastConfidence =
    windowStats.length >= Math.min(7, FORECAST_BASE_DAYS) &&
    base > 0 &&
    weatherAvailable
      ? "medium"
      : "low";
  const label = itemLabel(input.itemKey);
  const weatherText =
    weatherAvailable && input.minTempC !== undefined
      ? `cold multiplier ${coldMultiplier.toFixed(2)} from a forecast low of ${input.minTempC.toFixed(1)}°C`
      : "weather unavailable, so the cold multiplier is 1.00";
  const whyParts = [
    `Base ${base.toFixed(2)} ${label}/day from the last ${FORECAST_BASE_DAYS} days (${windowStats.length} days of history)`,
    `occupancy trend ${occupancyTrend.toFixed(2)} from the last ${FORECAST_TREND_DAYS} days versus the ${FORECAST_BASE_DAYS}-day average`,
    weatherText,
    `predicted ${predictedQty} ${label} for the next ${FORECAST_HORIZON_HOURS} hours`,
    ...(simulated ? ["Simulated history"] : []),
    `Simple model, confidence ${confidence}`,
  ];
  const why = `${whyParts.join(". ")}.`;
  return {
    predictedQty,
    factors: { base, occupancyTrend, coldMultiplier },
    why,
    confidence,
    simulated,
  };
}

function buildPrePosition(input: {
  readonly shelter: Location;
  readonly itemKey: string;
  readonly predictedQty: number;
  readonly points: readonly Location[];
  readonly availableByPoint: ReadonlyMap<string, number>;
  readonly deadline?: number;
  readonly now: number;
}): PrePositionSuggestion | null {
  if (input.predictedQty <= 0) {
    return null;
  }
  let nearest: Location | undefined;
  let nearestDistance = Number.POSITIVE_INFINITY;
  for (const point of input.points) {
    const available = input.availableByPoint.get(point.id) ?? 0;
    if (available <= 0) {
      continue;
    }
    const distance = haversineKm(input.shelter, point);
    if (
      distance < nearestDistance ||
      (distance === nearestDistance &&
        nearest !== undefined &&
        point.id.localeCompare(nearest.id) < 0)
    ) {
      nearest = point;
      nearestDistance = distance;
    }
  }
  if (nearest === undefined) {
    return null;
  }
  const available = input.availableByPoint.get(nearest.id) ?? 0;
  const qty = Math.min(input.predictedQty, available);
  if (qty <= 0) {
    return null;
  }
  const beforeMs =
    input.deadline !== undefined
      ? Math.max(input.deadline, input.now + HOUR_MS)
      : input.now + FORECAST_HORIZON_HOURS * HOUR_MS;
  const before = WEEKDAYS[new Date(beforeMs).getUTCDay()] ?? "soon";
  const label = itemLabel(input.itemKey);
  return {
    qty,
    fromPointId: nearest.id,
    fromPointName: nearest.name,
    toShelterId: input.shelter.id,
    toShelterName: input.shelter.name,
    before,
    text: `Move ${qty} ${label} from ${nearest.name} to ${input.shelter.name} before ${before}`,
  };
}

async function scanShelterStats(
  ddb: NonNullable<DomainOptions["ddb"]>,
  env: AppEnv,
): Promise<ShelterStat[]> {
  const stats: ShelterStat[] = [];
  let exclusiveStartKey: Record<string, unknown> | undefined;
  do {
    const response = await ddb.send(
      new ScanCommand({
        TableName: env.TABLE_SHELTER_STATS,
        ...(exclusiveStartKey !== undefined
          ? { ExclusiveStartKey: exclusiveStartKey }
          : {}),
      }),
    );
    for (const item of response.Items ?? []) {
      stats.push(ShelterStatSchema.parse(item));
    }
    exclusiveStartKey = response.LastEvaluatedKey as
      | Record<string, unknown>
      | undefined;
  } while (exclusiveStartKey !== undefined);
  return stats;
}

export async function getForecasts(
  input: GetForecastsInput = {},
  options?: ForecastOptions,
): Promise<ForecastItem[]> {
  const resolved = resolveContext(options);
  const { ddb, env, now } = resolved;
  const domainOptions: DomainOptions = { ddb, env, now };
  const [locations, needs, availableBundles, stats] = await Promise.all([
    listLocations(domainOptions),
    listNeeds({}, domainOptions),
    listBundles({ status: "AVAILABLE" }, domainOptions),
    scanShelterStats(ddb, env),
  ]);

  const shelters = locations
    .filter((location) => location.type === "SHELTER")
    .filter(
      (location) =>
        input.shelterId === undefined || location.id === input.shelterId,
    )
    .sort((a, b) => a.id.localeCompare(b.id));
  if (shelters.length === 0) {
    return [];
  }
  const points = locations
    .filter((location) => location.type === "POINT")
    .sort((a, b) => a.id.localeCompare(b.id));

  const needsByShelter = new Map<string, Need[]>();
  for (const need of needs) {
    const list = needsByShelter.get(need.shelterId) ?? [];
    list.push(need);
    needsByShelter.set(need.shelterId, list);
  }
  const statsByShelter = new Map<string, ShelterStat[]>();
  for (const stat of stats) {
    const list = statsByShelter.get(stat.shelterId) ?? [];
    list.push(stat);
    statsByShelter.set(stat.shelterId, list);
  }
  const availableByPointAndItem = new Map<string, number>();
  for (const bundle of availableBundles) {
    const key = makeItemKey(bundle.itemType, bundle.size);
    const mapKey = `${bundle.pointId}#${key}`;
    availableByPointAndItem.set(
      mapKey,
      (availableByPointAndItem.get(mapKey) ?? 0) + bundle.qty,
    );
  }

  const forecasts: ForecastItem[] = [];
  for (const shelter of shelters) {
    const shelterNeeds = needsByShelter.get(shelter.id) ?? [];
    const shelterStats = statsByShelter.get(shelter.id) ?? [];
    const keys = new Set<string>();
    for (const need of shelterNeeds) {
      keys.add(need.itemKey);
    }
    for (const stat of shelterStats) {
      for (const key of Object.keys(stat.deliveredByItemKey)) {
        keys.add(key);
      }
    }
    if (keys.size === 0) {
      continue;
    }
    const weather = await getWeatherSnapshot(shelter, {
      ...(options ?? {}),
      ddb,
      env,
      now,
    });
    const minTempC = weather.available
      ? minTemperature(
          weather.hourly,
          now,
          now + FORECAST_HORIZON_HOURS * HOUR_MS,
          true,
        )
      : undefined;
    const deadlines = new Map(
      shelterNeeds.map((need) => [need.itemKey, need.deadline]),
    );
    for (const key of [...keys].sort()) {
      const computed = computeForecast({
        shelterId: shelter.id,
        itemKey: key,
        stats: shelterStats,
        ...(minTempC !== undefined ? { minTempC } : {}),
        weatherAvailable: weather.available,
        now,
      });
      const availableByPoint = new Map<string, number>();
      for (const point of points) {
        const qty = availableByPointAndItem.get(`${point.id}#${key}`) ?? 0;
        if (qty > 0) {
          availableByPoint.set(point.id, qty);
        }
      }
      const deadline = deadlines.get(key);
      const prePosition = buildPrePosition({
        shelter,
        itemKey: key,
        predictedQty: computed.predictedQty,
        points,
        availableByPoint,
        ...(deadline !== undefined ? { deadline } : {}),
        now,
      });
      forecasts.push(
        ForecastItemSchema.parse({
          shelterId: shelter.id,
          itemKey: key,
          ...computed,
          prePosition,
        }),
      );
    }
  }
  forecasts.sort(
    (a, b) =>
      a.shelterId.localeCompare(b.shelterId) ||
      a.itemKey.localeCompare(b.itemKey),
  );
  return forecasts;
}

export async function runColdNightCheck(
  options?: ForecastOptions,
): Promise<ColdNightCheckResult> {
  const resolved = resolveContext(options);
  const { ddb, env, now } = resolved;
  const locations = await listLocations({ ddb, env, now });
  const shelters = locations.filter(
    (location) => location.type === "SHELTER",
  );
  let changed = 0;
  let on = 0;
  let off = 0;
  let skipped = 0;
  let conflicts = 0;

  for (const shelter of shelters) {
    const weather = await getWeatherSnapshot(shelter, {
      ...(options ?? {}),
      ddb,
      env,
      now,
    });
    if (!weather.available) {
      skipped += 1;
      continue;
    }
    const minTempC = minTemperature(
      weather.hourly,
      now,
      now + COLD_NIGHT_LOOKAHEAD_HOURS * HOUR_MS,
      false,
    );
    if (minTempC === undefined) {
      skipped += 1;
      continue;
    }
    const desired = minTempC < COLD_NIGHT_TEMP_C;
    const previous = shelter.coldNight === true;
    if (desired === previous) {
      continue;
    }
    const event = buildEvent({
      entityId: shelter.id,
      type: desired ? "COLD_NIGHT_ON" : "COLD_NIGHT_OFF",
      actor: "system",
      before: { coldNight: previous },
      after: {
        coldNight: desired,
        minTempC,
        lookaheadHours: COLD_NIGHT_LOOKAHEAD_HOURS,
      },
      now,
    });
    try {
      await executeTransaction(ddb, [
        {
          label: "location",
          item: {
            Update: {
              TableName: env.TABLE_LOCATIONS,
              Key: { id: shelter.id },
              UpdateExpression: "SET #coldNight = :desired",
              ConditionExpression:
                "attribute_exists(#id) AND (attribute_not_exists(#coldNight) OR #coldNight = :previous)",
              ExpressionAttributeNames: {
                "#id": "id",
                "#coldNight": "coldNight",
              },
              ExpressionAttributeValues: {
                ":desired": desired,
                ":previous": previous,
              },
            },
          },
        },
        { label: "event", item: eventPut(env.TABLE_EVENTS, event) },
      ]);
      changed += 1;
      if (desired) {
        on += 1;
      } else {
        off += 1;
      }
    } catch (error) {
      if (error instanceof TransactionConflictError) {
        conflicts += 1;
        continue;
      }
      throw error;
    }
  }

  return {
    checked: shelters.length,
    changed,
    on,
    off,
    skipped,
    conflicts,
  };
}
