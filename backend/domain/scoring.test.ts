import { describe, expect, it } from "vitest";
import type {
  Bundle,
  Location,
  Need,
  ScoreFactors,
} from "../../shared/contract";
import {
  fairness,
  fit,
  haversineKm,
  proximity,
  score,
  scoreCandidate,
  urgency,
  type ScoreCandidateContext,
} from "./scoring";

const NOW = 1_700_000_000_000;
const HOUR_MS = 3_600_000;

function makeLocation(input: {
  readonly id: string;
  readonly type: Location["type"];
  readonly name: string;
  readonly lat: number;
  readonly lng: number;
  readonly coldNight?: boolean;
}): Location {
  return {
    id: input.id,
    type: input.type,
    name: input.name,
    lat: input.lat,
    lng: input.lng,
    address: "Test address",
    coldNight: input.coldNight ?? false,
    simulated: true,
  };
}

function makeBundle(overrides: Partial<Bundle> = {}): Bundle {
  return {
    bundleId: "bundle-1",
    pointId: "point-1",
    itemType: "blanket",
    size: "adult",
    qty: 20,
    status: "AVAILABLE",
    lastConfirmedAt: NOW,
    createdAt: NOW,
    simulated: true,
    ...overrides,
  };
}

function makeNeed(overrides: Partial<Need> = {}): Need {
  return {
    shelterId: "shelter-1",
    itemKey: "blanket#adult",
    qtyNeeded: 20,
    qtyAllocated: 0,
    qtyDelivered: 0,
    deadline: NOW + 5 * HOUR_MS,
    updatedAt: NOW,
    simulated: true,
    ...overrides,
  };
}

function makeContext(
  overrides: Partial<ScoreCandidateContext> = {},
): ScoreCandidateContext {
  const point =
    overrides.point ??
    makeLocation({
      id: "point-1",
      type: "POINT",
      name: "Point 1",
      lat: 0,
      lng: 0,
    });
  const shelter =
    overrides.shelter ??
    makeLocation({
      id: "shelter-1",
      type: "SHELTER",
      name: "Shelter A",
      lat: 0,
      lng: 0.01,
    });
  return {
    bundle: overrides.bundle ?? makeBundle(),
    need: overrides.need ?? makeNeed(),
    shelter,
    point,
    volunteer: overrides.volunteer ?? { lat: 0, lng: -0.01 },
    delivered7d: overrides.delivered7d ?? 0,
    avgDelivered7d: overrides.avgDelivered7d ?? 10,
    now: overrides.now ?? NOW,
  };
}

describe("scoring", () => {
  it("computes haversine distance", () => {
    expect(haversineKm({ lat: 0, lng: 0 }, { lat: 0, lng: 0 })).toBe(0);
    expect(haversineKm({ lat: 0, lng: 0 }, { lat: 1, lng: 0 })).toBeCloseTo(
      111.19,
      1,
    );
  });

  it("computes urgency with cold-night boost", () => {
    expect(
      urgency({
        unmet: 10,
        deadline: NOW + 5 * HOUR_MS,
        now: NOW,
      }),
    ).toBeCloseTo(0.4, 5);
    expect(
      urgency({
        unmet: 10,
        deadline: NOW + 5 * HOUR_MS,
        now: NOW,
        coldNight: true,
      }),
    ).toBeCloseTo(0.6, 5);
    expect(
      urgency({
        unmet: 100,
        deadline: NOW + 2 * HOUR_MS,
        now: NOW,
      }),
    ).toBe(1);
    expect(
      urgency({
        unmet: 100,
        deadline: NOW + 2 * HOUR_MS,
        now: NOW,
        coldNight: true,
      }),
    ).toBe(1.5);
  });

  it("computes fit for exact and different-size matches", () => {
    expect(
      fit({
        bundleItemKey: "blanket#adult",
        needItemKey: "blanket#adult",
        bundleQty: 20,
        unmet: 10,
      }),
    ).toBe(0.5);
    expect(
      fit({
        bundleItemKey: "blanket#child",
        needItemKey: "blanket#adult",
        bundleQty: 20,
        unmet: 10,
      }),
    ).toBe(0.25);
    expect(
      fit({
        bundleItemKey: "jacket#adult",
        needItemKey: "blanket#adult",
        bundleQty: 20,
        unmet: 10,
      }),
    ).toBe(0);
  });

  it("computes proximity", () => {
    expect(
      proximity({ pointToShelterKm: 0, volunteerToPointKm: 0 }),
    ).toBe(1);
    expect(
      proximity({ pointToShelterKm: 5, volunteerToPointKm: 10 }),
    ).toBeCloseTo(0.25, 5);
  });

  it("computes fairness", () => {
    expect(fairness({ delivered7d: 0, avgDelivered7d: 10 })).toBe(1.5);
    expect(fairness({ delivered7d: 10, avgDelivered7d: 10 })).toBe(1);
    expect(fairness({ delivered7d: 20, avgDelivered7d: 10 })).toBe(1);
    expect(fairness({ delivered7d: 0, avgDelivered7d: 0 })).toBe(1.5);
  });

  it("multiplies the four factors", () => {
    const factors: ScoreFactors = {
      urgency: 0.5,
      fit: 0.5,
      proximity: 0.25,
      fairness: 1.5,
    };
    expect(score(factors)).toBeCloseTo(0.09375, 5);
  });

  it("scores a candidate with expected factors and reason", () => {
    const result = scoreCandidate(makeContext());
    expect(result.factors.urgency).toBeCloseTo(0.8, 5);
    expect(result.factors.fit).toBeCloseTo(1, 5);
    expect(result.factors.proximity).toBeCloseTo(0.736, 2);
    expect(result.factors.fairness).toBeCloseTo(1.5, 5);
    expect(result.score).toBeCloseTo(0.883, 2);
    expect(result.reason).toContain("Shelter A");
    expect(result.reason).toContain("high urgency");
    expect(result.reason).toContain("exact item and size match");
  });

  it("prefers a more urgent shelter over a nearer shelter", () => {
    const point = makeLocation({
      id: "point-1",
      type: "POINT",
      name: "Point 1",
      lat: 0,
      lng: 0,
    });
    const nearShelter = makeLocation({
      id: "near",
      type: "SHELTER",
      name: "Near Shelter",
      lat: 0,
      lng: 0.01,
    });
    const farShelter = makeLocation({
      id: "far",
      type: "SHELTER",
      name: "Far Shelter",
      lat: 0,
      lng: 0.05,
    });
    const near = scoreCandidate(
      makeContext({
        point,
        shelter: nearShelter,
        need: makeNeed({
          shelterId: "near",
          qtyNeeded: 20,
          deadline: NOW + 50 * HOUR_MS,
        }),
        delivered7d: 10,
        avgDelivered7d: 10,
        volunteer: { lat: 0, lng: 0 },
      }),
    );
    const far = scoreCandidate(
      makeContext({
        point,
        shelter: farShelter,
        need: makeNeed({
          shelterId: "far",
          qtyNeeded: 20,
          deadline: NOW + 2 * HOUR_MS,
        }),
        delivered7d: 10,
        avgDelivered7d: 10,
        volunteer: { lat: 0, lng: 0 },
      }),
    );
    expect(far.score).toBeGreaterThan(near.score);
  });

  it("lets fairness change the winner", () => {
    const point = makeLocation({
      id: "point-1",
      type: "POINT",
      name: "Point 1",
      lat: 0,
      lng: 0,
    });
    const served = scoreCandidate(
      makeContext({
        point,
        shelter: makeLocation({
          id: "served",
          type: "SHELTER",
          name: "Served Shelter",
          lat: 0,
          lng: 0.01,
        }),
        need: makeNeed({
          shelterId: "served",
          qtyNeeded: 20,
          deadline: NOW + 4 * HOUR_MS,
        }),
        delivered7d: 10,
        avgDelivered7d: 10,
        volunteer: { lat: 0, lng: 0 },
      }),
    );
    const underServed = scoreCandidate(
      makeContext({
        point,
        shelter: makeLocation({
          id: "under",
          type: "SHELTER",
          name: "Under-served Shelter",
          lat: 0,
          lng: 0.02,
        }),
        need: makeNeed({
          shelterId: "under",
          qtyNeeded: 20,
          deadline: NOW + 5 * HOUR_MS,
        }),
        delivered7d: 0,
        avgDelivered7d: 10,
        volunteer: { lat: 0, lng: 0 },
      }),
    );
    expect(served.factors.fairness).toBe(1);
    expect(underServed.factors.fairness).toBe(1.5);
    expect(underServed.score).toBeGreaterThan(served.score);
  });

  it("adds cold-night urgency and reason", () => {
    const warm = scoreCandidate(makeContext());
    const cold = scoreCandidate(
      makeContext({
        shelter: makeLocation({
          id: "shelter-1",
          type: "SHELTER",
          name: "Shelter A",
          lat: 0,
          lng: 0.01,
          coldNight: true,
        }),
      }),
    );
    expect(cold.factors.urgency).toBeCloseTo(1.2, 5);
    expect(cold.score).toBeGreaterThan(warm.score);
    expect(cold.reason).toContain("cold-night boost");
  });
});
