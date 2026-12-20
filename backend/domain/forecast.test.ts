import { PutCommand } from "@aws-sdk/lib-dynamodb";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  ShelterStatSchema,
  type Allocation,
  type Bundle,
  type Location,
  type Need,
  type ShelterStat,
} from "../../shared/contract";
import {
  configureProcessEnv,
  createTestContext,
  makeApiEvent,
  type TestContext,
} from "../test/harness";
import { handler as getForecastHandler } from "../handlers/getForecast";
import { handler as getImpactStatsHandler } from "../handlers/getImpactStats";
import { buildEvent } from "./events";
import {
  computeColdMultiplier,
  computeForecast,
  getForecasts,
  runColdNightCheck,
  type WeatherFetcher,
} from "./forecast";
import { sweepFreshness } from "./freshness";
import { getImpactStats } from "./impact";
import { getLedger } from "./queries";
import { getLocation } from "./reads";

const NOW = 1_700_000_000_000;
const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;
const ITEM_KEY = "blanket#adult";

let ctx: TestContext;

beforeAll(async () => {
  ctx = await createTestContext("forecast");
  configureProcessEnv(ctx);
});

beforeEach(async () => {
  await ctx.clear();
});

afterAll(async () => {
  await ctx.destroy();
});

function dateKey(epochMs: number): string {
  return new Date(epochMs).toISOString().slice(0, 10);
}

async function seedLocation(
  input: Partial<Location> & Pick<Location, "id" | "type" | "name">,
): Promise<Location> {
  const location: Location = {
    id: input.id,
    type: input.type,
    name: input.name,
    lat: input.lat ?? 0,
    lng: input.lng ?? 0,
    address: input.address ?? "Test address",
    coldNight: input.coldNight ?? false,
    simulated: false,
  };
  await ctx.ddb.send(
    new PutCommand({ TableName: ctx.env.TABLE_LOCATIONS, Item: location }),
  );
  return location;
}

async function seedNeed(
  input: Partial<Need> & Pick<Need, "shelterId">,
): Promise<Need> {
  const need: Need = {
    shelterId: input.shelterId,
    itemKey: input.itemKey ?? ITEM_KEY,
    qtyNeeded: input.qtyNeeded ?? 10,
    qtyAllocated: input.qtyAllocated ?? 0,
    qtyDelivered: input.qtyDelivered ?? 0,
    deadline: input.deadline ?? NOW + 24 * HOUR_MS,
    updatedAt: NOW,
    simulated: false,
  };
  await ctx.ddb.send(
    new PutCommand({ TableName: ctx.env.TABLE_NEEDS, Item: need }),
  );
  return need;
}

async function seedBundle(
  input: Partial<Bundle> & Pick<Bundle, "bundleId">,
): Promise<Bundle> {
  const bundle: Bundle = {
    bundleId: input.bundleId,
    pointId: input.pointId ?? "point_1",
    itemType: input.itemType ?? "blanket",
    size: input.size ?? "adult",
    qty: input.qty ?? 10,
    status: input.status ?? "AVAILABLE",
    lastConfirmedAt: input.lastConfirmedAt ?? NOW,
    createdAt: input.createdAt ?? NOW,
    simulated: input.simulated ?? false,
  };
  await ctx.ddb.send(
    new PutCommand({ TableName: ctx.env.TABLE_BUNDLES, Item: bundle }),
  );
  return bundle;
}

async function seedStats(
  shelterId: string,
  options: {
    readonly now?: number;
    readonly occupancy?: (offset: number) => number;
    readonly delivered?: (offset: number) => number;
    readonly simulated?: boolean;
  } = {},
): Promise<ShelterStat[]> {
  const now = options.now ?? NOW;
  const stats: ShelterStat[] = [];
  for (let offset = 0; offset < 14; offset += 1) {
    const stat = ShelterStatSchema.parse({
      shelterId,
      date: dateKey(now - offset * DAY_MS),
      occupancy: options.occupancy?.(offset) ?? 100,
      deliveredByItemKey: {
        [ITEM_KEY]: options.delivered?.(offset) ?? 2,
      },
      simulated: options.simulated ?? true,
    });
    stats.push(stat);
    await ctx.ddb.send(
      new PutCommand({ TableName: ctx.env.TABLE_SHELTER_STATS, Item: stat }),
    );
  }
  return stats;
}

async function seedAllocation(
  input: Partial<Allocation> & Pick<Allocation, "allocationId">,
): Promise<Allocation> {
  const allocation: Allocation = {
    allocationId: input.allocationId,
    bundleId: input.bundleId ?? `bundle-${input.allocationId}`,
    shelterId: input.shelterId ?? "shelter-a",
    itemKey: input.itemKey ?? ITEM_KEY,
    qty: input.qty ?? 1,
    volunteerId: input.volunteerId ?? "vol-1",
    pickupPointId: input.pickupPointId ?? "point_1",
    status: input.status ?? "DELIVERED",
    createdAt: input.createdAt ?? NOW,
    updatedAt: input.updatedAt ?? NOW,
    simulated: input.simulated ?? false,
  };
  await ctx.ddb.send(
    new PutCommand({ TableName: ctx.env.TABLE_ALLOCATIONS, Item: allocation }),
  );
  return allocation;
}

async function seedEvent(
  type: string,
  entityId: string,
): Promise<void> {
  const event = buildEvent({
    entityId,
    type,
    actor: "system",
    now: NOW,
  });
  await ctx.ddb.send(
    new PutCommand({ TableName: ctx.env.TABLE_EVENTS, Item: { ...event } }),
  );
}

function makeStats(
  occupancy: (offset: number) => number,
  delivered: (offset: number) => number,
): ShelterStat[] {
  return Array.from({ length: 14 }, (_, offset) =>
    ShelterStatSchema.parse({
      shelterId: "shelter-a",
      date: dateKey(NOW - offset * DAY_MS),
      occupancy: occupancy(offset),
      deliveredByItemKey: { [ITEM_KEY]: delivered(offset) },
      simulated: true,
    }),
  );
}

describe("forecast math", () => {
  it("computes base, occupancy trend, cold multiplier and predicted quantity", () => {
    const stats = makeStats(
      (offset) => (offset < 3 ? 120 : 100),
      () => 2,
    );
    const result = computeForecast({
      shelterId: "shelter-a",
      itemKey: ITEM_KEY,
      stats,
      minTempC: 9,
      now: NOW,
    });
    const expectedTrend = 120 / ((3 * 120 + 11 * 100) / 14);
    expect(result.factors.base).toBe(2);
    expect(result.factors.occupancyTrend).toBeCloseTo(expectedTrend, 6);
    expect(result.factors.coldMultiplier).toBeCloseTo(1.4, 6);
    expect(result.predictedQty).toBe(Math.round(2 * expectedTrend * 1.4));
    expect(result.confidence).toBe("medium");
    expect(result.simulated).toBe(true);
    expect(result.why).toContain("Base 2.00 blankets/day");
    expect(result.why).toContain("occupancy trend");
    expect(result.why).toContain("cold multiplier 1.40");
    expect(result.why).toContain("Simulated history");
  });

  it("clamps occupancy trend and cold multiplier", () => {
    const high = makeStats(
      (offset) => (offset < 3 ? 1000 : 100),
      () => 2,
    );
    const low = makeStats(
      (offset) => (offset < 3 ? 0 : 100),
      () => 2,
    );
    expect(
      computeForecast({
        shelterId: "shelter-a",
        itemKey: ITEM_KEY,
        stats: high,
        minTempC: -20,
        now: NOW,
      }).factors,
    ).toEqual({ base: 2, occupancyTrend: 1.5, coldMultiplier: 1.6 });
    expect(
      computeForecast({
        shelterId: "shelter-a",
        itemKey: ITEM_KEY,
        stats: low,
        minTempC: 30,
        now: NOW,
      }).factors,
    ).toEqual({ base: 2, occupancyTrend: 0.7, coldMultiplier: 1 });
    expect(computeColdMultiplier(undefined)).toBe(1);
  });

  it("labels missing weather as unavailable and lowers confidence", () => {
    const stats = makeStats(() => 100, () => 2);
    const result = computeForecast({
      shelterId: "shelter-a",
      itemKey: ITEM_KEY,
      stats,
      weatherAvailable: false,
      now: NOW,
    });
    expect(result.factors.coldMultiplier).toBe(1);
    expect(result.why).toContain("weather unavailable");
    expect(result.confidence).toBe("low");
  });
});

describe("forecast weather cache and pre-position", () => {
  it("caches weather for 30 minutes and suggests moving stock from the nearest point", async () => {
    await seedLocation({ id: "shelter-a", type: "SHELTER", name: "Shelter A" });
    await seedLocation({
      id: "point-1",
      type: "POINT",
      name: "Point 1",
      lat: 0,
      lng: 0.01,
    });
    await seedLocation({
      id: "point-2",
      type: "POINT",
      name: "Point 2",
      lat: 0,
      lng: 0.5,
    });
    await seedNeed({ shelterId: "shelter-a" });
    await seedStats("shelter-a");
    await seedBundle({ bundleId: "bundle-1", pointId: "point-1", qty: 10 });
    await seedBundle({ bundleId: "bundle-2", pointId: "point-2", qty: 10 });

    let fetches = 0;
    const weatherFetcher: WeatherFetcher = async () => {
      fetches += 1;
      return [{ timeMs: NOW, tempC: 9 }];
    };

    const first = await getForecasts(
      { shelterId: "shelter-a" },
      { ...ctx.options(NOW), weatherFetcher },
    );
    expect(fetches).toBe(1);
    expect(first).toHaveLength(1);
    expect(first[0]?.factors.coldMultiplier).toBeCloseTo(1.4, 6);
    expect(first[0]?.simulated).toBe(true);
    expect(first[0]?.prePosition).toMatchObject({
      qty: first[0]?.predictedQty,
      fromPointId: "point-1",
      fromPointName: "Point 1",
      toShelterId: "shelter-a",
      toShelterName: "Shelter A",
    });
    expect(first[0]?.prePosition?.text).toContain(
      "Move",
    );
    expect(first[0]?.prePosition?.text).toContain("Point 1");
    expect(first[0]?.prePosition?.text).toContain("Shelter A");

    const cached = await getForecasts(
      { shelterId: "shelter-a" },
      { ...ctx.options(NOW + 10 * 60_000), weatherFetcher },
    );
    expect(fetches).toBe(1);
    expect(cached[0]?.predictedQty).toBe(first[0]?.predictedQty);

    await getForecasts(
      { shelterId: "shelter-a" },
      { ...ctx.options(NOW + 31 * 60_000), weatherFetcher },
    );
    expect(fetches).toBe(2);
  });

  it("uses a cold multiplier of 1 when Open-Meteo fails", async () => {
    await seedLocation({ id: "shelter-a", type: "SHELTER", name: "Shelter A" });
    await seedNeed({ shelterId: "shelter-a" });
    await seedStats("shelter-a");
    const failing: WeatherFetcher = async () => {
      throw new Error("Open-Meteo unavailable");
    };
    const forecasts = await getForecasts(
      { shelterId: "shelter-a" },
      { ...ctx.options(NOW), weatherFetcher: failing },
    );
    expect(forecasts).toHaveLength(1);
    expect(forecasts[0]?.factors.coldMultiplier).toBe(1);
    expect(forecasts[0]?.why).toContain("weather unavailable");
    expect(forecasts[0]?.confidence).toBe("low");
  });
});

describe("cold night check", () => {
  it("toggles coldNight on and off and writes events only on change", async () => {
    await seedLocation({
      id: "shelter-cold",
      type: "SHELTER",
      name: "Cold Shelter",
      lat: 0,
      lng: 0,
    });
    await seedLocation({
      id: "shelter-warm",
      type: "SHELTER",
      name: "Warm Shelter",
      lat: 1,
      lng: 1,
    });
    let coldTemp = 8;
    const weatherFetcher: WeatherFetcher = async (location) => {
      const tempC = location.id === "shelter-cold" ? coldTemp : 18;
      return [
        { timeMs: NOW, tempC },
        { timeMs: NOW + 31 * 60_000, tempC },
      ];
    };

    const first = await runColdNightCheck({
      ...ctx.options(NOW),
      weatherFetcher,
    });
    expect(first).toMatchObject({
      checked: 2,
      changed: 1,
      on: 1,
      off: 0,
      skipped: 0,
      conflicts: 0,
    });
    expect((await getLocation(ctx.ddb, ctx.env, "shelter-cold"))?.coldNight).toBe(
      true,
    );
    expect((await getLocation(ctx.ddb, ctx.env, "shelter-warm"))?.coldNight).toBe(
      false,
    );
    const ledger = await getLedger({ limit: 200 }, ctx.options());
    expect(
      ledger.events.filter((event) => event.type === "COLD_NIGHT_ON"),
    ).toHaveLength(1);
    expect(
      ledger.events.filter((event) => event.type === "COLD_NIGHT_OFF"),
    ).toHaveLength(0);

    coldTemp = 16;
    const second = await runColdNightCheck({
      ...ctx.options(NOW + 31 * 60_000),
      weatherFetcher,
    });
    expect(second).toMatchObject({ changed: 1, on: 0, off: 1 });
    expect((await getLocation(ctx.ddb, ctx.env, "shelter-cold"))?.coldNight).toBe(
      false,
    );
    const after = await getLedger({ limit: 200 }, ctx.options());
    expect(
      after.events.filter((event) => event.type === "COLD_NIGHT_OFF"),
    ).toHaveLength(1);
  });

  it("skips shelters when weather is unavailable", async () => {
    await seedLocation({
      id: "shelter-a",
      type: "SHELTER",
      name: "Shelter A",
    });
    const failing: WeatherFetcher = async () => {
      throw new Error("offline");
    };
    const result = await runColdNightCheck({
      ...ctx.options(NOW),
      weatherFetcher: failing,
    });
    expect(result).toMatchObject({ checked: 1, changed: 0, skipped: 1 });
    expect((await getLocation(ctx.ddb, ctx.env, "shelter-a"))?.coldNight).toBe(
      false,
    );
  });
});

describe("freshness sweep", () => {
  it("requests recounts for bundles unconfirmed for more than 2 hours", async () => {
    await seedBundle({
      bundleId: "bundle-old",
      lastConfirmedAt: NOW - 3 * HOUR_MS,
    });
    await seedBundle({
      bundleId: "bundle-fresh",
      lastConfirmedAt: NOW - HOUR_MS,
    });
    const result = await sweepFreshness(ctx.options(NOW));
    expect(result).toEqual({ scanned: 2, requested: 1 });
    const ledger = await getLedger({ limit: 200 }, ctx.options());
    const recounts = ledger.events.filter(
      (event) => event.type === "RECOUNT_REQUESTED",
    );
    expect(recounts).toHaveLength(1);
    expect(recounts[0]?.entityId).toBe("bundle-old");
  });
});

describe("impact stats", () => {
  it("aggregates delivered items, shelters served, conflicts, reroutes and expired holds", async () => {
    await seedAllocation({
      allocationId: "alloc-1",
      shelterId: "shelter-a",
      qty: 5,
      status: "DELIVERED",
    });
    await seedAllocation({
      allocationId: "alloc-2",
      shelterId: "shelter-b",
      qty: 3,
      status: "DELIVERED",
    });
    await seedAllocation({
      allocationId: "alloc-3",
      shelterId: "shelter-a",
      qty: 10,
      status: "IN_TRANSIT",
    });
    await seedEvent("CONFLICT_PREVENTED", "alloc-1");
    await seedEvent("CONFLICT_PREVENTED", "alloc-2");
    await seedEvent("REROUTE_EXECUTED", "alloc-3");
    await seedEvent("HOLD_EXPIRED", "offer-1");
    await seedEvent("HOLD_EXPIRED", "offer-2");
    await seedEvent("HOLD_EXPIRED", "offer-3");

    const stats = await getImpactStats(ctx.options());
    expect(stats).toEqual({
      itemsDelivered: 8,
      sheltersServed: 2,
      conflictsPrevented: 2,
      reroutesHandled: 1,
      holdsExpired: 3,
      summary: expect.any(String),
      summarySource: "template",
    });
  });
});

describe("A6 handlers", () => {
  it("serves forecast and impact routes with role checks", async () => {
    const forecastResponse = await getForecastHandler(
      makeApiEvent({
        sub: "shelter-1",
        groups: ["shelter"],
        queryStringParameters: { shelterId: "missing-shelter" },
      }),
    );
    expect(forecastResponse.statusCode).toBe(200);
    expect(JSON.parse(forecastResponse.body ?? "[]")).toEqual([]);

    await seedAllocation({
      allocationId: "alloc-1",
      shelterId: "shelter-a",
      qty: 4,
      status: "DELIVERED",
    });
    const impactResponse = await getImpactStatsHandler(
      makeApiEvent({ sub: "admin-1", groups: ["admin"] }),
    );
    expect(impactResponse.statusCode).toBe(200);
    expect(JSON.parse(impactResponse.body ?? "{}")).toMatchObject({
      itemsDelivered: 4,
      sheltersServed: 1,
    });

    const forbiddenResponse = await getImpactStatsHandler(
      makeApiEvent({ sub: "vol-1", groups: ["volunteer"] }),
    );
    expect(forbiddenResponse.statusCode).toBe(403);
  });
});
