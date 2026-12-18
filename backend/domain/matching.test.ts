import { PutCommand, ScanCommand } from "@aws-sdk/lib-dynamodb";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  BundleSchema,
  EventSchema,
  LocationSchema,
  NeedSchema,
  OfferSchema,
  ShelterStatSchema,
  type Allocation,
  type Bundle,
  type Decision,
  type Location,
  type Need,
  type Offer,
  type ShelterStat,
} from "../../shared/contract";
import { handler as generateOfferHandler } from "../handlers/generateOffer";
import { handler as getMeOffersHandler } from "../handlers/getMeOffers";
import {
  configureProcessEnv,
  createTestContext,
  makeApiEvent,
  type TestContext,
} from "../test/harness";
import {
  createOfferFromRankedCandidates,
  findBestOffer,
} from "./matching";

const NOW = 1_700_000_000_000;
const HOUR_MS = 3_600_000;

let ctx: TestContext;

beforeAll(async () => {
  ctx = await createTestContext("matching");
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

function makeLocation(input: {
  readonly id: string;
  readonly type: Location["type"];
  readonly name: string;
  readonly lat: number;
  readonly lng: number;
  readonly coldNight?: boolean;
}): Location {
  return LocationSchema.parse({
    id: input.id,
    type: input.type,
    name: input.name,
    lat: input.lat,
    lng: input.lng,
    address: "Test address",
    coldNight: input.coldNight ?? false,
    simulated: true,
  });
}

function makeBundle(input: {
  readonly bundleId: string;
  readonly pointId: string;
  readonly qty: number;
  readonly itemType?: Bundle["itemType"];
  readonly size?: Bundle["size"];
  readonly status?: Bundle["status"];
  readonly holdUntil?: number;
  readonly offerId?: string;
}): Bundle {
  return BundleSchema.parse({
    bundleId: input.bundleId,
    pointId: input.pointId,
    itemType: input.itemType ?? "blanket",
    size: input.size ?? "adult",
    qty: input.qty,
    status: input.status ?? "AVAILABLE",
    ...(input.holdUntil !== undefined ? { holdUntil: input.holdUntil } : {}),
    ...(input.offerId !== undefined ? { offerId: input.offerId } : {}),
    lastConfirmedAt: NOW,
    createdAt: NOW,
    simulated: true,
  });
}

function makeNeed(input: {
  readonly shelterId: string;
  readonly qtyNeeded: number;
  readonly itemKey?: string;
  readonly qtyAllocated?: number;
  readonly deadline?: number;
}): Need {
  return NeedSchema.parse({
    shelterId: input.shelterId,
    itemKey: input.itemKey ?? "blanket#adult",
    qtyNeeded: input.qtyNeeded,
    qtyAllocated: input.qtyAllocated ?? 0,
    qtyDelivered: 0,
    deadline: input.deadline ?? NOW + 5 * HOUR_MS,
    updatedAt: NOW,
    simulated: true,
  });
}

async function put(
  tableName: string,
  item: unknown,
): Promise<void> {
  await ctx.ddb.send(
    new PutCommand({
      TableName: tableName,
      Item: item as Record<string, unknown>,
    }),
  );
}

async function seedGrid(): Promise<void> {
  const locations = [
    makeLocation({ id: "p1", type: "POINT", name: "Point 1", lat: 0, lng: 0 }),
    makeLocation({ id: "p2", type: "POINT", name: "Point 2", lat: 0.02, lng: 0 }),
    makeLocation({ id: "p3", type: "POINT", name: "Point 3", lat: 0.04, lng: 0 }),
    makeLocation({ id: "s1", type: "SHELTER", name: "Shelter A", lat: 0.01, lng: 0 }),
    makeLocation({ id: "s2", type: "SHELTER", name: "Shelter B", lat: 0.03, lng: 0 }),
    makeLocation({ id: "s3", type: "SHELTER", name: "Shelter C", lat: 0.05, lng: 0 }),
  ];
  for (const location of locations) {
    await put(ctx.env.TABLE_LOCATIONS, location);
  }

  const bundles = [
    makeBundle({ bundleId: "b1", pointId: "p1", qty: 20 }),
    makeBundle({ bundleId: "b2", pointId: "p2", qty: 5, size: "child" }),
    makeBundle({
      bundleId: "b3",
      pointId: "p1",
      qty: 10,
      status: "HELD",
      holdUntil: NOW - 1_000,
      offerId: "old-offer",
    }),
  ];
  for (const bundle of bundles) {
    await put(ctx.env.TABLE_BUNDLES, bundle);
  }

  const needs = [
    makeNeed({
      shelterId: "s1",
      qtyNeeded: 20,
      deadline: NOW + 2 * HOUR_MS,
    }),
    makeNeed({
      shelterId: "s2",
      qtyNeeded: 10,
      deadline: NOW + 10 * HOUR_MS,
    }),
    makeNeed({
      shelterId: "s3",
      itemKey: "blanket#child",
      qtyNeeded: 10,
      deadline: NOW + 5 * HOUR_MS,
    }),
  ];
  for (const need of needs) {
    await put(ctx.env.TABLE_NEEDS, need);
  }

  const stats: ShelterStat[] = [
    ShelterStatSchema.parse({
      shelterId: "s1",
      date: dateKey(NOW),
      occupancy: 70,
      deliveredByItemKey: { "blanket#adult": 20 },
      simulated: true,
    }),
    ShelterStatSchema.parse({
      shelterId: "s2",
      date: dateKey(NOW),
      occupancy: 50,
      deliveredByItemKey: {},
      simulated: true,
    }),
    ShelterStatSchema.parse({
      shelterId: "s3",
      date: dateKey(NOW),
      occupancy: 50,
      deliveredByItemKey: {},
      simulated: true,
    }),
  ];
  for (const stat of stats) {
    await put(ctx.env.TABLE_SHELTER_STATS, stat);
  }
}

describe("matching", () => {
  it("ranks feasible candidates on a 3-bundle, 3-shelter grid and includes expired holds", async () => {
    await seedGrid();
    const ranked = await findBestOffer(
      { volunteerLat: 0, volunteerLng: 0 },
      ctx.options(NOW),
    );

    expect(ranked.length).toBeGreaterThan(0);
    expect(ranked[0]?.bundle.bundleId).toBe("b1");
    expect(ranked[0]?.need.shelterId).toBe("s1");
    expect(ranked[0]?.qty).toBe(20);
    expect(ranked[0]?.reason).toContain("Shelter A");
    expect(new Set(ranked.map((candidate) => candidate.bundle.bundleId)).size).toBe(
      3,
    );
    expect(new Set(ranked.map((candidate) => candidate.need.shelterId)).size).toBe(
      3,
    );
    expect(ranked.some((candidate) => candidate.bundle.bundleId === "b3")).toBe(
      true,
    );
    for (let index = 1; index < ranked.length; index += 1) {
      expect(ranked[index - 1]?.score ?? 0).toBeGreaterThanOrEqual(
        ranked[index]?.score ?? 0,
      );
    }
  });

  it("excludes bundles that cannot serve any need", async () => {
    await put(
      ctx.env.TABLE_LOCATIONS,
      makeLocation({ id: "p1", type: "POINT", name: "Point 1", lat: 0, lng: 0 }),
    );
    await put(
      ctx.env.TABLE_LOCATIONS,
      makeLocation({ id: "s1", type: "SHELTER", name: "Shelter A", lat: 0, lng: 0.01 }),
    );
    await put(
      ctx.env.TABLE_BUNDLES,
      makeBundle({ bundleId: "b-jacket", pointId: "p1", qty: 50, itemType: "jacket" }),
    );
    await put(
      ctx.env.TABLE_NEEDS,
      makeNeed({ shelterId: "s1", qtyNeeded: 10 }),
    );

    const ranked = await findBestOffer(
      { volunteerLat: 0, volunteerLng: 0 },
      ctx.options(NOW),
    );
    expect(ranked).toEqual([]);
  });

  it("moves to the next ranked candidate after a conflict", async () => {
    const point = makeLocation({
      id: "p1",
      type: "POINT",
      name: "Point 1",
      lat: 0,
      lng: 0,
    });
    const shelter = makeLocation({
      id: "s1",
      type: "SHELTER",
      name: "Shelter A",
      lat: 0,
      lng: 0.01,
    });
    await put(ctx.env.TABLE_LOCATIONS, point);
    await put(ctx.env.TABLE_LOCATIONS, shelter);
    await put(
      ctx.env.TABLE_BUNDLES,
      makeBundle({ bundleId: "b1", pointId: "p1", qty: 10 }),
    );
    await put(
      ctx.env.TABLE_BUNDLES,
      makeBundle({ bundleId: "b2", pointId: "p1", qty: 10 }),
    );
    await put(
      ctx.env.TABLE_NEEDS,
      makeNeed({ shelterId: "s1", qtyNeeded: 10 }),
    );

    const ranked = await findBestOffer(
      { volunteerLat: 0, volunteerLng: 0 },
      ctx.options(NOW),
    );
    const first = ranked.find(
      (candidate) => candidate.bundle.bundleId === "b1",
    );
    const second = ranked.find(
      (candidate) => candidate.bundle.bundleId === "b2",
    );
    expect(first).toBeDefined();
    expect(second).toBeDefined();
    if (first === undefined || second === undefined) {
      return;
    }
    await put(ctx.env.TABLE_BUNDLES, {
      ...first.bundle,
      status: "HELD",
      holdUntil: NOW + 60_000,
      offerId: "other-offer",
    });

    const result = await createOfferFromRankedCandidates(
      {
        candidates: [first, second],
        volunteerId: "vol-1",
        idempotencyKey: "conflict-fallback-key",
      },
      ctx.options(NOW),
    );
    expect(result.replayed).toBe(false);
    expect(result.result.bundleId).toBe("b2");
  });

  it("moves to the next ranked candidate after a stale candidate", async () => {
    const point = makeLocation({
      id: "p1",
      type: "POINT",
      name: "Point 1",
      lat: 0,
      lng: 0,
    });
    const shelter = makeLocation({
      id: "s1",
      type: "SHELTER",
      name: "Shelter A",
      lat: 0,
      lng: 0.01,
    });
    await put(ctx.env.TABLE_LOCATIONS, point);
    await put(ctx.env.TABLE_LOCATIONS, shelter);
    await put(
      ctx.env.TABLE_BUNDLES,
      makeBundle({ bundleId: "b1", pointId: "p1", qty: 10 }),
    );
    await put(
      ctx.env.TABLE_NEEDS,
      makeNeed({ shelterId: "s1", qtyNeeded: 10 }),
    );

    const ranked = await findBestOffer(
      { volunteerLat: 0, volunteerLng: 0 },
      ctx.options(NOW),
    );
    const valid = ranked[0];
    expect(valid).toBeDefined();
    if (valid === undefined) {
      return;
    }
    const stale = {
      ...valid,
      bundle: { ...valid.bundle, bundleId: "missing-bundle" },
    };
    const result = await createOfferFromRankedCandidates(
      {
        candidates: [stale, valid],
        volunteerId: "vol-1",
        idempotencyKey: "fallback-key",
      },
      ctx.options(NOW),
    );
    expect(result.replayed).toBe(false);
    expect(result.result.bundleId).toBe("b1");
    expect(result.result.shelterId).toBe("s1");
  });
});

describe("generateOffer handler", () => {
  it("creates the top offer and records OFFER_RANKED", async () => {
    const now = Date.now();
    const locations = [
      makeLocation({ id: "p1", type: "POINT", name: "Point 1", lat: 0, lng: 0 }),
      makeLocation({ id: "s1", type: "SHELTER", name: "Shelter A", lat: 0, lng: 0.01 }),
      makeLocation({ id: "s2", type: "SHELTER", name: "Shelter B", lat: 0, lng: 0.02 }),
    ];
    for (const location of locations) {
      await put(ctx.env.TABLE_LOCATIONS, location);
    }
    await put(
      ctx.env.TABLE_BUNDLES,
      BundleSchema.parse({
        bundleId: "b1",
        pointId: "p1",
        itemType: "blanket",
        size: "adult",
        qty: 20,
        status: "AVAILABLE",
        lastConfirmedAt: now,
        createdAt: now,
        simulated: false,
      }),
    );
    for (const shelterId of ["s1", "s2"]) {
      await put(
        ctx.env.TABLE_NEEDS,
        NeedSchema.parse({
          shelterId,
          itemKey: "blanket#adult",
          qtyNeeded: 20,
          qtyAllocated: 0,
          qtyDelivered: 0,
          deadline: now + 5 * HOUR_MS,
          updatedAt: now,
          simulated: false,
        }),
      );
    }

    const response = await generateOfferHandler(
      makeApiEvent({
        sub: "vol-1",
        groups: ["volunteer"],
        headers: { "Idempotency-Key": "gen-1" },
        body: JSON.stringify({ lat: 0, lng: 0 }),
      }),
    );
    expect(response.statusCode).toBe(200);
    const offer = OfferSchema.parse(JSON.parse(response.body ?? "{}"));
    expect(offer.volunteerId).toBe("vol-1");
    expect(offer.bundleId).toBe("b1");
    expect(offer.reason).toContain("Shelter");
    expect(offer.score).toBeGreaterThan(0);
    expect(offer.factors).toEqual({
      urgency: expect.any(Number),
      fit: expect.any(Number),
      proximity: expect.any(Number),
      fairness: expect.any(Number),
    });

    const scan = await ctx.ddb.send(
      new ScanCommand({ TableName: ctx.env.TABLE_EVENTS }),
    );
    const events = (scan.Items ?? []).map((item) => EventSchema.parse(item));
    const ranked = events.find((event) => event.type === "OFFER_RANKED");
    expect(ranked).toBeDefined();
    const after = ranked?.after as { candidates?: unknown[] } | undefined;
    expect(after?.candidates?.length).toBeGreaterThanOrEqual(2);
  });

  it("returns 404 NO_MATCH when nothing is feasible", async () => {
    const response = await generateOfferHandler(
      makeApiEvent({
        sub: "vol-1",
        groups: ["volunteer"],
        headers: { "Idempotency-Key": "gen-none" },
        body: JSON.stringify({ lat: 0, lng: 0 }),
      }),
    );
    expect(response.statusCode).toBe(404);
    const body = JSON.parse(response.body ?? "{}") as { code?: string };
    expect(body.code).toBe("NO_MATCH");
  });
});

describe("getMeOffers handler", () => {
  it("returns only the caller's pending offers, live allocations, and decisions", async () => {
    const now = Date.now();
    const offerBase: Omit<Offer, "offerId" | "volunteerId" | "status"> = {
      bundleId: "b1",
      shelterId: "s1",
      itemKey: "blanket#adult",
      qty: 5,
      score: 0.5,
      reason: "Test",
      expiresAt: now + 60_000,
      createdAt: now,
      simulated: false,
    };
    await put(ctx.env.TABLE_OFFERS, {
      ...offerBase,
      offerId: "offer-pending",
      volunteerId: "vol-1",
      status: "PENDING",
    });
    await put(ctx.env.TABLE_OFFERS, {
      ...offerBase,
      offerId: "offer-accepted",
      volunteerId: "vol-1",
      status: "ACCEPTED",
    });

    const allocationBase: Omit<Allocation, "allocationId" | "volunteerId" | "status"> = {
      bundleId: "b1",
      shelterId: "s1",
      itemKey: "blanket#adult",
      qty: 5,
      pickupPointId: "p1",
      createdAt: now,
      updatedAt: now,
      simulated: false,
    };
    await put(ctx.env.TABLE_ALLOCATIONS, {
      ...allocationBase,
      allocationId: "alloc-claimed",
      volunteerId: "vol-1",
      status: "CLAIMED",
    });
    await put(ctx.env.TABLE_ALLOCATIONS, {
      ...allocationBase,
      allocationId: "alloc-transit",
      volunteerId: "vol-1",
      status: "IN_TRANSIT",
    });
    await put(ctx.env.TABLE_ALLOCATIONS, {
      ...allocationBase,
      allocationId: "alloc-delivered",
      volunteerId: "vol-1",
      status: "DELIVERED",
    });
    await put(ctx.env.TABLE_ALLOCATIONS, {
      ...allocationBase,
      allocationId: "alloc-other",
      volunteerId: "vol-2",
      status: "CLAIMED",
    });

    const decisionBase: Omit<Decision, "decisionId" | "volunteerId" | "status"> = {
      allocationId: "alloc-transit",
      shelterId: "s1",
      itemKey: "blanket#adult",
      surplusQty: 5,
      options: [
        { id: "A", kind: "SHELTER" },
        { id: "B", kind: "HUB" },
        { id: "C", kind: "MANUAL" },
      ],
      recommendation: "A",
      expiresAt: now + 90_000,
      createdAt: now,
    };
    await put(ctx.env.TABLE_DECISIONS, {
      ...decisionBase,
      decisionId: "decision-pending",
      volunteerId: "vol-1",
      status: "PENDING",
      taskToken: "secret-token",
    });
    await put(ctx.env.TABLE_DECISIONS, {
      ...decisionBase,
      decisionId: "decision-decided",
      volunteerId: "vol-1",
      status: "DECIDED",
    });
    await put(ctx.env.TABLE_DECISIONS, {
      ...decisionBase,
      decisionId: "decision-other",
      volunteerId: "vol-2",
      status: "PENDING",
    });

    const response = await getMeOffersHandler(
      makeApiEvent({ sub: "vol-1", groups: ["volunteer"] }),
    );
    expect(response.statusCode).toBe(200);
    const body = JSON.parse(response.body ?? "{}") as {
      offers: Offer[];
      allocations: Allocation[];
      pendingDecisions: Decision[];
    };
    expect(body.offers.map((offer) => offer.offerId)).toEqual(["offer-pending"]);
    expect(body.allocations.map((allocation) => allocation.allocationId).sort()).toEqual([
      "alloc-claimed",
      "alloc-transit",
    ]);
    expect(body.pendingDecisions.map((decision) => decision.decisionId)).toEqual([
      "decision-pending",
    ]);
    expect(response.body ?? "").not.toContain("secret-token");
    expect(response.body ?? "").not.toContain("taskToken");
  });
});
