import { beforeEach, describe, expect, it } from "vitest";
import { AllocationSchema, DecisionSchema, ImpactStatsSchema, OfferSchema } from "@shared/contract";
import { mockRequest, resetMockState } from "./mockApi";

const opts = { mock: { latencyMs: 0 } };

describe("mock demo flow (shared state + reroute trigger)", () => {
  beforeEach(() => {
    resetMockState();
  });

  it("runs offer → accept → pickup → need reduction → decision → apply", async () => {
    const beforeStats = ImpactStatsSchema.parse(await mockRequest("getImpactStats", opts));
    const offer = OfferSchema.parse(
      await mockRequest("generateOffer", {
        body: { lat: 12.9716, lng: 77.5946 },
        idempotencyKey: "flow-offer",
        ...opts,
      }),
    );
    const alloc = AllocationSchema.parse(
      await mockRequest("acceptOffer", {
        pathParams: { id: offer.offerId },
        body: {},
        idempotencyKey: "flow-accept",
        ...opts,
      }),
    );
    expect(alloc.status).toBe("CLAIMED");

    const picked = AllocationSchema.parse(
      await mockRequest("pickupAllocation", {
        pathParams: { id: alloc.allocationId },
        body: {},
        idempotencyKey: "flow-pickup",
        ...opts,
      }),
    );
    expect(picked.status).toBe("IN_TRANSIT");

    const { needs } = (await mockRequest("listNeeds", { query: {}, ...opts })) as {
      needs: Array<{ shelterId: string; itemKey: string; qtyNeeded: number; qtyAllocated: number }>;
    };
    const target = needs.find(
      (n) => n.shelterId === offer.shelterId && n.itemKey === offer.itemKey,
    );
    expect(target).toBeTruthy();
    expect(target!.qtyAllocated).toBeGreaterThan(0);

    const reducedTo = Math.max(0, target!.qtyAllocated - 4);
    await mockRequest("updateNeed", {
      pathParams: { shelterId: target!.shelterId, itemKey: target!.itemKey },
      body: { qtyNeeded: reducedTo },
      idempotencyKey: "flow-need",
      ...opts,
    });

    const me = (await mockRequest("getMeOffers", opts)) as {
      offers: unknown[];
      allocations: Array<{ allocationId: string; status: string }>;
      pendingDecisions: unknown[];
    };
    expect(me.pendingDecisions.length).toBe(1);
    const decision = DecisionSchema.parse(me.pendingDecisions[0]);
    expect(decision.surplusQty).toBeGreaterThan(0);
    expect(decision.status).toBe("PENDING");

    const resolved = DecisionSchema.parse(
      await mockRequest("submitDecision", {
        pathParams: { allocationId: decision.allocationId },
        body: { decisionId: decision.decisionId, option: decision.recommendation },
        idempotencyKey: "flow-decision",
        ...opts,
      }),
    );
    expect(resolved.status).toBe("DECIDED");

    const after = (await mockRequest("getMeOffers", opts)) as {
      pendingDecisions: unknown[];
    };
    expect(after.pendingDecisions.length).toBe(0);

    const stats = ImpactStatsSchema.parse(await mockRequest("getImpactStats", opts));
    expect(stats.reroutesHandled).toBeGreaterThan(beforeStats.reroutesHandled);

    const ledger = (await mockRequest("getLedger", { query: { limit: 50 }, ...opts })) as {
      events: Array<{ type: string }>;
    };
    expect(ledger.events.some((e) => e.type === "REROUTE_DECISION_CREATED")).toBe(true);
    expect(ledger.events.some((e) => e.type === "REROUTE_DECISION_DECIDED")).toBe(true);
  });

  it("increments delivered impact after a delivery", async () => {
    const before = ImpactStatsSchema.parse(await mockRequest("getImpactStats", opts));
    const offer = OfferSchema.parse(
      await mockRequest("generateOffer", {
        body: { lat: 12.9716, lng: 77.5946 },
        idempotencyKey: "deliver-offer",
        ...opts,
      }),
    );
    const alloc = AllocationSchema.parse(
      await mockRequest("acceptOffer", {
        pathParams: { id: offer.offerId },
        body: {},
        idempotencyKey: "deliver-accept",
        ...opts,
      }),
    );
    await mockRequest("pickupAllocation", {
      pathParams: { id: alloc.allocationId },
      body: {},
      idempotencyKey: "deliver-pickup",
      ...opts,
    });
    await mockRequest("deliverAllocation", {
      pathParams: { id: alloc.allocationId },
      body: {},
      idempotencyKey: "deliver-done",
      ...opts,
    });
    const after = ImpactStatsSchema.parse(await mockRequest("getImpactStats", opts));
    expect(after.itemsDelivered).toBeGreaterThan(before.itemsDelivered);
  });

  it("resetMockState clears shared mock data between runs", async () => {
    await mockRequest("generateOffer", {
      body: { lat: 12.9716, lng: 77.5946 },
      idempotencyKey: "reset-offer",
      ...opts,
    });
    const before = (await mockRequest("getMeOffers", opts)) as { offers: unknown[] };
    expect(before.offers.length).toBe(1);
    resetMockState();
    const after = (await mockRequest("getMeOffers", opts)) as { offers: unknown[] };
    expect(after.offers.length).toBe(0);
  });
});
