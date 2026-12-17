import { describe, expect, it } from "vitest";
import {
  ALLOCATION_STATUSES,
  API_ROUTES,
  ApiErrorSchema,
  BUNDLE_STATUSES,
  BundleSchema,
  DECISION_OPTION_IDS,
  DECISION_STATUSES,
  DecisionSchema,
  EventSchema,
  ForecastItemSchema,
  ITEM_TYPES,
  ItemKeySchema,
  KNOWN_EVENT_TYPES,
  LocationSchema,
  LOCATION_TYPES,
  NeedSchema,
  OFFER_STATUSES,
  OfferSchema,
  ParsedRequestSchema,
  ROLES,
  RerouteDecisionRequestSchema,
  SIZES,
  ShelterStatSchema,
  itemKey,
  parseItemKey,
} from "./contract";
import {
  BROWSER_FALLBACK_CENTER,
  DEFAULT_FIXTURE_SEED,
  buildFixtures,
  dateKey,
  fixtures,
  loadFixtures,
} from "./fixtures";
import {
  COLD_NIGHT_BOOST,
  DECISION_TIMEOUT_SECONDS,
  FAIRNESS_WEIGHT,
  HOLD_SECONDS,
  PROXIMITY_POINT_TO_SHELTER_KM,
  PROXIMITY_VOLUNTEER_TO_POINT_KM,
  URGENCY_SCALE,
} from "./scoring-constants";

const HOUR_MS = 3_600_000;
const DAY_MS = 86_400_000;

describe("itemKey helper", () => {
  it("formats itemType#size", () => {
    expect(itemKey("blanket", "adult")).toBe("blanket#adult");
    expect(itemKey("jacket", "one-size")).toBe("jacket#one-size");
  });

  it("round-trips every valid combination", () => {
    for (const itemType of ITEM_TYPES) {
      for (const size of SIZES) {
        const key = itemKey(itemType, size);
        expect(ItemKeySchema.parse(key)).toBe(key);
        expect(parseItemKey(key)).toEqual({ itemType, size });
      }
    }
  });

  it("rejects unknown item keys", () => {
    for (const bad of [
      "",
      "blanket",
      "blanket#huge",
      "scarf#adult",
      "blanket#adult#extra",
    ]) {
      expect(parseItemKey(bad)).toBeNull();
      expect(ItemKeySchema.safeParse(bad).success).toBe(false);
    }
  });
});

describe("fixtures", () => {
  const now = 1_760_000_000_000;
  const built = buildFixtures({
    centerLat: BROWSER_FALLBACK_CENTER.lat,
    centerLng: BROWSER_FALLBACK_CENTER.lng,
    now,
  });

  it("parses every fixture through its schema", () => {
    for (const location of fixtures.locations) {
      expect(LocationSchema.parse(location)).toEqual(location);
    }
    for (const bundle of fixtures.bundles) {
      expect(BundleSchema.parse(bundle)).toEqual(bundle);
    }
    for (const need of fixtures.needs) {
      expect(NeedSchema.parse(need)).toEqual(need);
    }
    for (const stat of fixtures.shelterStats) {
      expect(ShelterStatSchema.parse(stat)).toEqual(stat);
    }
  });

  it("has the required counts and composition", () => {
    const byType = (type: string) =>
      built.locations.filter((location) => location.type === type);

    expect(byType("POINT")).toHaveLength(3);
    expect(byType("HUB")).toHaveLength(1);
    expect(byType("SHELTER")).toHaveLength(4);
    expect(built.bundles).toHaveLength(20);
    expect(built.locations).toHaveLength(8);

    const itemTypes = new Set(built.bundles.map((bundle) => bundle.itemType));
    expect(itemTypes).toEqual(new Set(["blanket", "jacket"]));
    const sizes = new Set(built.bundles.map((bundle) => bundle.size));
    expect(sizes.size).toBeGreaterThanOrEqual(3);

    for (const shelter of byType("SHELTER")) {
      const needs = built.needs.filter((need) => need.shelterId === shelter.id);
      expect(needs.length).toBeGreaterThan(0);
      const stats = built.shelterStats.filter(
        (stat) => stat.shelterId === shelter.id,
      );
      expect(stats).toHaveLength(56);
      expect(new Set(stats.map((stat) => stat.date)).size).toBe(56);
    }
  });

  it("places everything 1 to 6 km from the center", () => {
    const kmPerDegLat = 110.574;
    const kmPerDegLng =
      111.32 * Math.cos((built.meta.centerLat * Math.PI) / 180);
    for (const location of built.locations) {
      const dLat = (location.lat - built.meta.centerLat) * kmPerDegLat;
      const dLng = (location.lng - built.meta.centerLng) * kmPerDegLng;
      const distanceKm = Math.sqrt(dLat * dLat + dLng * dLng);
      expect(distanceKm).toBeGreaterThanOrEqual(0.95);
      expect(distanceKm).toBeLessThanOrEqual(6.05);
    }
  });

  it("keeps needs deadlines 3 to 30 hours ahead", () => {
    for (const need of built.needs) {
      expect(need.deadline).toBeGreaterThanOrEqual(now + 3 * HOUR_MS);
      expect(need.deadline).toBeLessThanOrEqual(now + 30 * HOUR_MS);
      expect(need.qtyAllocated).toBe(0);
      expect(need.qtyDelivered).toBe(0);
    }
  });

  it("marks all simulated data and keeps references consistent", () => {
    const points = new Set(
      built.locations
        .filter((location) => location.type === "POINT")
        .map((location) => location.id),
    );
    const shelters = new Set(
      built.locations
        .filter((location) => location.type === "SHELTER")
        .map((location) => location.id),
    );
    const needKeys = new Set(built.needs.map((need) => need.itemKey));

    for (const bundle of built.bundles) {
      expect(bundle.simulated).toBe(true);
      expect(bundle.status).toBe("AVAILABLE");
      expect(bundle.qty).toBeGreaterThan(0);
      expect(points.has(bundle.pointId)).toBe(true);
      expect(needKeys.has(itemKey(bundle.itemType, bundle.size))).toBe(true);
    }
    for (const need of built.needs) {
      expect(need.simulated).toBe(true);
      expect(shelters.has(need.shelterId)).toBe(true);
      expect(parseItemKey(need.itemKey)).not.toBeNull();
    }
    for (const location of built.locations) {
      expect(location.simulated).toBe(true);
    }
    for (const stat of built.shelterStats) {
      expect(stat.simulated).toBe(true);
      expect(shelters.has(stat.shelterId)).toBe(true);
      const needed = built.needs
        .filter((need) => need.shelterId === stat.shelterId)
        .map((need) => need.itemKey);
      for (const key of Object.keys(stat.deliveredByItemKey)) {
        expect(ItemKeySchema.parse(key)).toBe(key);
        expect(needed).toContain(key);
      }
    }
  });

  it("builds 8 weeks of stats with an upward trend and a cold-snap spike", () => {
    const shelters = built.locations.filter((l) => l.type === "SHELTER");
    for (const shelter of shelters) {
      const stats = built.shelterStats
        .filter((stat) => stat.shelterId === shelter.id)
        .sort((a, b) => a.date.localeCompare(b.date));
      const avg = (slice: typeof stats) =>
        slice.reduce((sum, stat) => sum + stat.occupancy, 0) / slice.length;
      const firstTen = stats.slice(0, 10);
      const lastTen = stats.slice(-10);
      expect(avg(lastTen)).toBeGreaterThan(avg(firstTen));
      expect(stats[stats.length - 1]?.date).toBe(dateKey(now));
      expect(stats[0]?.date).toBe(dateKey(now - 55 * DAY_MS));
    }
  });

  it("is deterministic for the same seed, center and now", () => {
    const again = buildFixtures({
      centerLat: BROWSER_FALLBACK_CENTER.lat,
      centerLng: BROWSER_FALLBACK_CENTER.lng,
      now,
    });
    expect(again).toEqual(built);
    expect(built.meta.seed).toBe(DEFAULT_FIXTURE_SEED);

    const differentSeed = buildFixtures({
      centerLat: BROWSER_FALLBACK_CENTER.lat,
      centerLng: BROWSER_FALLBACK_CENTER.lng,
      now,
      seed: DEFAULT_FIXTURE_SEED + 1,
    });
    expect(differentSeed.bundles).not.toEqual(built.bundles);
    expect(differentSeed.locations).not.toEqual(built.locations);
  });

  it("loadFixtures reads SEED_CENTER_LAT and SEED_CENTER_LNG", () => {
    const loaded = loadFixtures(now);
    expect(loaded).toEqual(built);
  });

  it("loadFixtures throws a clear error when env vars are missing", () => {
    const savedLat = process.env.SEED_CENTER_LAT;
    const savedLng = process.env.SEED_CENTER_LNG;
    try {
      delete process.env.SEED_CENTER_LAT;
      delete process.env.SEED_CENTER_LNG;
      expect(() => loadFixtures(now)).toThrow(/SEED_CENTER_LAT/);
      process.env.SEED_CENTER_LAT = "not-a-number";
      process.env.SEED_CENTER_LNG = "77.59";
      expect(() => loadFixtures(now)).toThrow(/finite numbers/);
    } finally {
      if (savedLat === undefined) delete process.env.SEED_CENTER_LAT;
      else process.env.SEED_CENTER_LAT = savedLat;
      if (savedLng === undefined) delete process.env.SEED_CENTER_LNG;
      else process.env.SEED_CENTER_LNG = savedLng;
    }
  });
});

describe("contract schemas", () => {
  it("exports all enum arrays", () => {
    expect(ITEM_TYPES).toEqual(["blanket", "jacket"]);
    expect(SIZES).toEqual(["child", "adult", "xl", "one-size"]);
    expect(BUNDLE_STATUSES).toEqual([
      "AVAILABLE",
      "HELD",
      "CLAIMED",
      "IN_TRANSIT",
      "DELIVERED",
    ]);
    expect(OFFER_STATUSES).toEqual([
      "PENDING",
      "ACCEPTED",
      "DECLINED",
      "EXPIRED",
    ]);
    expect(ALLOCATION_STATUSES).toEqual([
      "CLAIMED",
      "IN_TRANSIT",
      "DELIVERED",
      "REROUTED",
      "RETURNED",
    ]);
    expect(DECISION_STATUSES).toEqual(["PENDING", "DECIDED", "TIMED_OUT"]);
    expect(ROLES).toEqual(["shelter", "volunteer", "lead", "admin"]);
    expect(LOCATION_TYPES).toEqual(["POINT", "SHELTER", "HUB"]);
    expect(DECISION_OPTION_IDS).toEqual(["A", "B", "C"]);
    expect(KNOWN_EVENT_TYPES.length).toBeGreaterThan(10);
  });

  it("parses the error body shape", () => {
    const parsed = ApiErrorSchema.parse({
      error: "Bundle was just claimed",
      code: "CONFLICT",
      fresh: { bundleId: "b1", status: "HELD" },
      suggestion: { bundleId: "b2" },
    });
    expect(parsed.fresh).toBeDefined();
    expect(parsed.suggestion).toBeDefined();
    expect(ApiErrorSchema.parse({ error: "no", code: "X" }).fresh).toBeUndefined();
  });

  it("parses an offer, a decision and an event", () => {
    const offer = OfferSchema.parse({
      offerId: "o1",
      volunteerId: "v1",
      bundleId: "b1",
      shelterId: "s1",
      itemKey: "blanket#adult",
      qty: 20,
      score: 0.42,
      reason: "Shelter B is 3x more urgent and 1.1 km closer.",
      status: "PENDING",
      expiresAt: 2_000,
      createdAt: 1_000,
    });
    expect(offer.simulated).toBe(false);

    const decision = DecisionSchema.parse({
      decisionId: "d1",
      allocationId: "a1",
      volunteerId: "v1",
      shelterId: "s1",
      itemKey: "jacket#adult",
      surplusQty: 10,
      options: [
        { id: "A", kind: "SHELTER", qty: 10, shelterId: "s2", shelterName: "Shelter B" },
        { id: "B", kind: "HUB", qty: 10, hubId: "h1", hubName: "Central Hub" },
        { id: "C", kind: "MANUAL", requiresInput: ["shelterId", "qty"] },
      ],
      recommendation: "A",
      status: "PENDING",
      expiresAt: 2_000,
      createdAt: 1_000,
    });
    expect(decision.options).toHaveLength(3);
    expect(JSON.stringify(decision)).not.toContain("taskToken");

    const event = EventSchema.parse({
      id: "e1",
      entityId: "b1",
      ts: 1_000,
      type: "OFFER_CREATED",
      actor: "system",
    });
    expect(event.ledgerPk).toBe("ALL");
  });

  it("parses forecast items and parsed requests", () => {
    const forecast = ForecastItemSchema.parse({
      shelterId: "s1",
      itemKey: "blanket#adult",
      predictedQty: 25,
      factors: { base: 20, occupancyTrend: 1.1, coldMultiplier: 1.16 },
      why: "Base 20 per day, occupancy up 10%, cold adds 16%.",
      confidence: "medium",
      simulated: true,
      prePosition: {
        qty: 25,
        fromPointId: "p2",
        fromPointName: "Point 2",
        toShelterId: "s1",
        toShelterName: "Shelter A",
        before: "Friday",
        text: "Move 25 blankets from Point 2 to Shelter A before Friday",
      },
    });
    expect(forecast.confidence).not.toBe("high");
    expect(
      ForecastItemSchema.safeParse({ ...forecast, confidence: "high" }).success,
    ).toBe(false);

    const parsed = ParsedRequestSchema.parse({
      status: "ok",
      parsed: {
        items: [
          { itemType: "blanket", size: "child", qty: 30, deadlineHours: 8 },
        ],
        confidence: 0.9,
      },
      assumptions: ["I assumed 1 blanket per person."],
      locale: "en-IN",
    });
    expect(parsed.parsed.items[0]?.qty).toBe(30);
    expect(
      ParsedRequestSchema.safeParse({
        ...parsed,
        parsed: { ...parsed.parsed, items: [{ itemType: "scarf", size: "adult", qty: 1, deadlineHours: 1 }] },
      }).success,
    ).toBe(false);
  });

  it("parses a reroute decision request for option C", () => {
    const req = RerouteDecisionRequestSchema.parse({
      decisionId: "d1",
      option: "C",
      shelterId: "s3",
      qty: 5,
    });
    expect(req.option).toBe("C");
  });
});

describe("API route table", () => {
  const routes = Object.values(API_ROUTES);

  it("has all 16 routes with unique name, method and path", () => {
    expect(routes).toHaveLength(16);
    expect(new Set(routes.map((route) => route.name)).size).toBe(16);
    expect(new Set(routes.map((route) => route.method)).size).toBeGreaterThan(1);
    expect(
      new Set(routes.map((route) => `${route.method} ${route.path}`)).size,
    ).toBe(16);
  });

  it("declares roles, schemas and error statuses for every route", () => {
    for (const route of routes) {
      expect(route.name.length).toBeGreaterThan(0);
      expect(route.path.startsWith("/")).toBe(true);
      expect(route.allowedRoles.length).toBeGreaterThan(0);
      for (const role of route.allowedRoles) {
        expect(ROLES).toContain(role);
      }
      expect(route.response).toBeDefined();
      expect(route.errors.length).toBeGreaterThan(0);
      for (const status of route.errors) {
        expect(status).toBeGreaterThanOrEqual(400);
        expect(status).toBeLessThan(600);
      }
      if (route.method === "GET") {
        expect(route.idempotent).toBe(false);
      } else {
        expect(route.idempotent).toBe(true);
      }
    }
  });

  it("contains every required route and role mapping", () => {
    const byName = API_ROUTES;
    expect(byName.createBundle.path).toBe("/bundles");
    expect(byName.createBundle.allowedRoles).toEqual(["lead", "admin"]);
    expect(byName.confirmBundle.path).toBe("/bundles/{id}/confirm");
    expect(byName.listBundles.allowedRoles).toHaveLength(4);
    expect(byName.listNeeds.allowedRoles).toHaveLength(4);
    expect(byName.updateNeed.allowedRoles).toEqual(["shelter", "admin"]);
    expect(byName.parseRequest.allowedRoles).toEqual(["shelter", "admin"]);
    expect(byName.generateOffer.allowedRoles).toEqual(["volunteer"]);
    expect(byName.acceptOffer.allowedRoles).toEqual(["volunteer"]);
    expect(byName.declineOffer.allowedRoles).toEqual(["volunteer"]);
    expect(byName.pickupAllocation.allowedRoles).toEqual(["volunteer"]);
    expect(byName.deliverAllocation.allowedRoles).toEqual(["volunteer"]);
    expect(byName.getMeOffers.path).toBe("/me/offers");
    expect(byName.submitDecision.path).toBe("/reroute/{allocationId}/decision");
    expect(byName.getForecast.path).toBe("/forecast");
    expect(byName.getLedger.allowedRoles).toEqual(["admin"]);
    expect(byName.getImpactStats.path).toBe("/stats/impact");
  });

  it("all mutation routes declare 409 or a documented reason", () => {
    for (const route of routes) {
      if (route.method !== "GET" && route.name !== "parseRequest") {
        expect(route.errors).toContain(409);
      }
    }
  });
});

describe("scoring constants", () => {
  it("matches AGENTS.md section 8", () => {
    expect(URGENCY_SCALE).toBe(5);
    expect(COLD_NIGHT_BOOST).toBe(1.5);
    expect(PROXIMITY_POINT_TO_SHELTER_KM).toBe(5);
    expect(PROXIMITY_VOLUNTEER_TO_POINT_KM).toBe(10);
    expect(FAIRNESS_WEIGHT).toBe(0.5);
    expect(HOLD_SECONDS).toBe(120);
    expect(DECISION_TIMEOUT_SECONDS).toBe(90);
  });
});
