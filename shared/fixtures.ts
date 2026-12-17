import {
  BundleSchema,
  ITEM_TYPES,
  LocationSchema,
  NeedSchema,
  SIZES,
  ShelterStatSchema,
  itemKey,
  type Bundle,
  type ItemType,
  type Location,
  type LocationType,
  type Need,
  type ShelterStat,
  type Size,
} from "./contract";

export const DEFAULT_FIXTURE_SEED = 0xb1a4c3e7;
export const FIXTURE_ID_TIME_MS = 1_735_689_600_000;
export const BROWSER_FALLBACK_CENTER = { lat: 12.9716, lng: 77.5946 } as const;

const DAY_MS = 86_400_000;
const HOUR_MS = 3_600_000;
const MINUTE_MS = 60_000;
const STATS_DAYS = 56;
const CROCKFORD_ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";

export type Rng = () => number;

export interface BuildFixturesOptions {
  centerLat: number;
  centerLng: number;
  now?: number;
  seed?: number;
}

export interface FixturesMeta {
  centerLat: number;
  centerLng: number;
  generatedAt: number;
  seed: number;
}

export interface Fixtures {
  meta: FixturesMeta;
  locations: Location[];
  bundles: Bundle[];
  needs: Need[];
  shelterStats: ShelterStat[];
}

interface LocationDef {
  readonly key: string;
  readonly type: LocationType;
  readonly name: string;
}

const LOCATION_DEFS: readonly LocationDef[] = [
  { key: "point_1", type: "POINT", name: "Point 1" },
  { key: "point_2", type: "POINT", name: "Point 2" },
  { key: "point_3", type: "POINT", name: "Point 3" },
  { key: "hub", type: "HUB", name: "Central Hub" },
  { key: "shelter_a", type: "SHELTER", name: "Shelter A" },
  { key: "shelter_b", type: "SHELTER", name: "Shelter B" },
  { key: "shelter_c", type: "SHELTER", name: "Shelter C" },
  { key: "shelter_d", type: "SHELTER", name: "Shelter D" },
];

const STREETS = [
  "Market Road",
  "Lake View Road",
  "Temple Street",
  "Station Road",
  "Park Avenue",
  "Old Mill Road",
  "Riverside Drive",
  "Garden Street",
] as const;

const ITEM_COMBOS: readonly { itemType: ItemType; size: Size }[] =
  ITEM_TYPES.flatMap((itemType) =>
    SIZES.map((size) => ({ itemType, size })),
  );

export function createRng(seed: number): Rng {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function dateKey(epochMs: number): string {
  return new Date(epochMs).toISOString().slice(0, 10);
}

function pick<T>(items: readonly T[], index: number): T {
  const item = items[index % items.length];
  if (item === undefined) {
    throw new Error("Cannot pick from an empty list");
  }
  return item;
}

function round(value: number, decimals: number): number {
  const factor = 10 ** decimals;
  return Math.round(value * factor) / factor;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function encodeBase32(value: number, length: number): string {
  let remaining = Math.max(0, Math.floor(value));
  let out = "";
  for (let i = 0; i < length; i += 1) {
    out = (CROCKFORD_ALPHABET[remaining % 32] ?? "0") + out;
    remaining = Math.floor(remaining / 32);
  }
  return out;
}

function nextUlid(rng: Rng, timeMs: number): string {
  let randomPart = "";
  for (let i = 0; i < 16; i += 1) {
    const index = Math.floor(rng() * 32);
    randomPart += CROCKFORD_ALPHABET[index] ?? "0";
  }
  return encodeBase32(timeMs, 10) + randomPart;
}

function offsetFromCenter(
  centerLat: number,
  centerLng: number,
  distanceKm: number,
  bearingRad: number,
): { lat: number; lng: number } {
  const kmPerDegLat = 110.574;
  const kmPerDegLng = 111.32 * Math.cos((centerLat * Math.PI) / 180);
  const dLat = (distanceKm * Math.cos(bearingRad)) / kmPerDegLat;
  const dLng =
    kmPerDegLng === 0
      ? 0
      : (distanceKm * Math.sin(bearingRad)) / kmPerDegLng;
  return {
    lat: clamp(round(centerLat + dLat, 6), -90, 90),
    lng: clamp(round(centerLng + dLng, 6), -180, 180),
  };
}

export function buildFixtures(options: BuildFixturesOptions): Fixtures {
  const { centerLat, centerLng } = options;
  if (!Number.isFinite(centerLat) || centerLat < -90 || centerLat > 90) {
    throw new Error(
      `centerLat must be a finite number between -90 and 90, got ${String(centerLat)}`,
    );
  }
  if (!Number.isFinite(centerLng) || centerLng < -180 || centerLng > 180) {
    throw new Error(
      `centerLng must be a finite number between -180 and 180, got ${String(centerLng)}`,
    );
  }
  const now = options.now ?? Date.now();
  if (!Number.isFinite(now) || now < 0) {
    throw new Error(`now must be a non-negative epoch ms, got ${String(now)}`);
  }
  const seed = (options.seed ?? DEFAULT_FIXTURE_SEED) >>> 0;
  const rng = createRng(seed);

  const locationIdsByKey = new Map<string, string>();
  const locations: Location[] = [];

  LOCATION_DEFS.forEach((def, index) => {
    const id = nextUlid(rng, FIXTURE_ID_TIME_MS);
    locationIdsByKey.set(def.key, id);
    const bearing =
      (index / LOCATION_DEFS.length) * Math.PI * 2 + (rng() - 0.5) * 0.6;
    const distanceKm = 1 + rng() * 5;
    const { lat, lng } = offsetFromCenter(
      centerLat,
      centerLng,
      distanceKm,
      bearing,
    );
    const street = pick(STREETS, index);
    const address = `${10 + Math.floor(rng() * 90)} ${street}`;
    locations.push(
      LocationSchema.parse({
        id,
        type: def.type,
        name: def.name,
        lat,
        lng,
        address,
        coldNight: false,
        simulated: true,
      }),
    );
  });

  const pointIds = locations
    .filter((location) => location.type === "POINT")
    .map((location) => location.id);
  const shelterIds = locations
    .filter((location) => location.type === "SHELTER")
    .map((location) => location.id);

  const bundles: Bundle[] = [];
  for (let i = 0; i < 20; i += 1) {
    const combo = pick(ITEM_COMBOS, i);
    const pointId = pick(pointIds, i);
    const qty =
      combo.itemType === "blanket"
        ? 5 * (3 + Math.floor(rng() * 7))
        : 5 * (3 + Math.floor(rng() * 4));
    const confirmedAgo =
      10 * MINUTE_MS + Math.floor(rng() * (5 * HOUR_MS - 10 * MINUTE_MS));
    const lastConfirmedAt = Math.max(0, Math.floor(now - confirmedAgo));
    const createdAt = Math.max(
      0,
      lastConfirmedAt - HOUR_MS - Math.floor(rng() * 47 * HOUR_MS),
    );
    bundles.push(
      BundleSchema.parse({
        bundleId: nextUlid(rng, FIXTURE_ID_TIME_MS),
        pointId,
        itemType: combo.itemType,
        size: combo.size,
        qty,
        status: "AVAILABLE",
        lastConfirmedAt,
        createdAt,
        simulated: true,
      }),
    );
  }

  const needs: Need[] = [];
  shelterIds.forEach((shelterId, shelterIndex) => {
    for (let k = 0; k < 4; k += 1) {
      const combo = pick(ITEM_COMBOS, shelterIndex * 2 + k);
      const qtyNeeded =
        combo.itemType === "blanket"
          ? 5 * (4 + Math.floor(rng() * 9))
          : 5 * (2 + Math.floor(rng() * 7));
      const deadlineHours = 3 + rng() * 27;
      const deadline = Math.floor(now + deadlineHours * HOUR_MS);
      const updatedAt = Math.max(0, Math.floor(now - rng() * 2 * HOUR_MS));
      needs.push(
        NeedSchema.parse({
          shelterId,
          itemKey: itemKey(combo.itemType, combo.size),
          qtyNeeded,
          qtyAllocated: 0,
          qtyDelivered: 0,
          deadline,
          updatedAt,
          simulated: true,
        }),
      );
    }
  });

  const shelterStats: ShelterStat[] = [];
  shelterIds.forEach((shelterId, shelterIndex) => {
    const baseOccupancy = 48 + Math.floor(rng() * 18);
    const neededCombos = Array.from({ length: 4 }, (_, k) =>
      pick(ITEM_COMBOS, shelterIndex * 2 + k),
    );
    for (let dayIndex = 0; dayIndex < STATS_DAYS; dayIndex += 1) {
      const daysAgo = STATS_DAYS - 1 - dayIndex;
      const date = dateKey(now - daysAgo * DAY_MS);
      const trend = dayIndex * 0.16;
      const noise = (rng() - 0.5) * 6;
      const coldSnap = dayIndex >= STATS_DAYS - 10 ? 12 + rng() * 6 : 0;
      const occupancy = round(
        clamp(baseOccupancy + trend + noise + coldSnap, 0, 100),
        1,
      );
      const deliveredByItemKey: Record<string, number> = {};
      for (const combo of neededCombos) {
        deliveredByItemKey[itemKey(combo.itemType, combo.size)] = Math.floor(
          rng() * 6,
        );
      }
      shelterStats.push(
        ShelterStatSchema.parse({
          shelterId,
          date,
          occupancy,
          deliveredByItemKey,
          simulated: true,
        }),
      );
    }
  });

  return {
    meta: {
      centerLat,
      centerLng,
      generatedAt: now,
      seed,
    },
    locations,
    bundles,
    needs,
    shelterStats,
  };
}

function readEnv(name: string): string | undefined {
  if (typeof process === "undefined" || process.env === undefined) {
    return undefined;
  }
  return process.env[name];
}

export function loadFixtures(now: number = Date.now()): Fixtures {
  const rawLat = readEnv("SEED_CENTER_LAT");
  const rawLng = readEnv("SEED_CENTER_LNG");
  const missingLat = rawLat === undefined || rawLat.trim() === "";
  const missingLng = rawLng === undefined || rawLng.trim() === "";

  if (missingLat || missingLng) {
    if (typeof process === "undefined") {
      return buildFixtures({
        centerLat: BROWSER_FALLBACK_CENTER.lat,
        centerLng: BROWSER_FALLBACK_CENTER.lng,
        now,
      });
    }
    throw new Error(
      "SEED_CENTER_LAT and SEED_CENTER_LNG must both be set to decimal degrees " +
        "(for example SEED_CENTER_LAT=12.9716 SEED_CENTER_LNG=77.5946). " +
        "In a browser, call buildFixtures({ centerLat, centerLng, now }) instead.",
    );
  }

  const centerLat = Number(rawLat);
  const centerLng = Number(rawLng);
  if (!Number.isFinite(centerLat) || !Number.isFinite(centerLng)) {
    throw new Error(
      `SEED_CENTER_LAT and SEED_CENTER_LNG must be finite numbers, got ${JSON.stringify(rawLat)} and ${JSON.stringify(rawLng)}`,
    );
  }
  return buildFixtures({ centerLat, centerLng, now });
}

export const fixtures: Fixtures = loadFixtures();
