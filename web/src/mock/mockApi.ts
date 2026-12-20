import { z } from "zod";
import {
  API_ROUTES,
  type Allocation,
  type Bundle,
  type Decision,
  type Event,
  type ForecastItem,
  type Need,
  type Offer,
  type RouteName,
} from "@shared/contract";
import { buildFixtures, type Fixtures } from "@shared/fixtures";
import { ApiHttpError, ConflictError, type MockOptions } from "../api/types";
import { estimateEtaMinutes, haversineKm } from "../lib/geo";

type AnyRoute = (typeof API_ROUTES)[RouteName];

const MOCK_VOLUNTEER_ID = "volunteer:Ravi";
const MOCK_STORAGE_KEY = "blanket_run_mock_state_v2";
const MOCK_REROUTE_HISTORY_KEY = "blanket_run_reroute_history_v1";
const MOCK_LOCAL_IMPACT_KEY = "blanket_run_impact_v1";

interface MockState {
  rev?: number;
  fixtures: Fixtures;
  bundles: Bundle[];
  needs: Need[];
  offers: Offer[];
  allocations: Allocation[];
  decisions: Decision[];
  decisionResults: Record<string, Decision>;
  events: Event[];
}

function hasBrowserStorage(): boolean {
  return typeof window !== "undefined" && typeof window.localStorage !== "undefined";
}

function isMockState(value: unknown): value is MockState {
  if (!value || typeof value !== "object") return false;
  const v = value as Partial<MockState>;
  return (
    !!v.fixtures &&
    Array.isArray(v.fixtures.locations) &&
    Array.isArray(v.bundles) &&
    Array.isArray(v.needs) &&
    Array.isArray(v.offers) &&
    Array.isArray(v.allocations) &&
    Array.isArray(v.decisions) &&
    Array.isArray(v.events) &&
    !!v.decisionResults &&
    typeof v.decisionResults === "object"
  );
}

function readStoredState(): MockState | null {
  if (!hasBrowserStorage()) return null;
  try {
    const raw = window.localStorage.getItem(MOCK_STORAGE_KEY);
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
    return isMockState(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function persistState(state: MockState, notify = true): void {
  state.rev = (state.rev ?? 0) + 1;
  if (hasBrowserStorage()) {
    try {
      window.localStorage.setItem(MOCK_STORAGE_KEY, JSON.stringify(state));
    } catch {
      // Storage may be full or blocked; the in-memory state still works.
    }
  }
  if (notify && typeof window !== "undefined") {
    window.dispatchEvent(new Event("blanket-run:refresh"));
  }
}

/** Mock-only presenter helper: clear the shared mock store so the demo can run again. */
export function resetMockState(): void {
  const g = globalThis as unknown as { __blanketRunMock?: MockState };
  g.__blanketRunMock = undefined;
  if (hasBrowserStorage()) {
    try {
      window.localStorage.removeItem(MOCK_STORAGE_KEY);
    } catch {
      // ignore
    }
  }
  if (typeof window !== "undefined") {
    try {
      window.sessionStorage.removeItem(MOCK_REROUTE_HISTORY_KEY);
      window.sessionStorage.removeItem(MOCK_LOCAL_IMPACT_KEY);
    } catch {
      // ignore
    }
    window.dispatchEvent(new Event("blanket-run:refresh"));
  }
}

if (typeof window !== "undefined") {
  window.addEventListener("storage", (event) => {
    if (event.key !== MOCK_STORAGE_KEY) return;
    const g = globalThis as unknown as { __blanketRunMock?: MockState };
    if (event.newValue === null) {
      // Another tab reset the demo.
      g.__blanketRunMock = undefined;
      try {
        window.sessionStorage.removeItem(MOCK_REROUTE_HISTORY_KEY);
        window.sessionStorage.removeItem(MOCK_LOCAL_IMPACT_KEY);
      } catch {
        // ignore
      }
      window.dispatchEvent(new Event("blanket-run:refresh"));
      return;
    }
    try {
      const next: unknown = JSON.parse(event.newValue);
      if (isMockState(next)) {
        g.__blanketRunMock = next;
        window.dispatchEvent(new Event("blanket-run:refresh"));
      }
    } catch {
      // ignore malformed storage updates
    }
  });
}

function now() {
  return Date.now();
}

function delay(ms: number) {
  return new Promise((r) => setTimeout(r, ms));
}

function uid(prefix: string): string {
  return `${prefix}_${Math.random().toString(36).slice(2, 10)}${Date.now().toString(36).slice(-4)}`;
}

function deepClone<T>(v: T): T {
  return structuredClone(v);
}

function getState(): MockState {
  const g = globalThis as unknown as { __blanketRunMock?: MockState };
  // Keep multiple tabs (volunteer phone view + admin desktop view) in sync.
  const stored = readStoredState();
  if (stored && (!g.__blanketRunMock || (stored.rev ?? 0) > (g.__blanketRunMock.rev ?? 0))) {
    g.__blanketRunMock = stored;
  }
  if (!g.__blanketRunMock) {
    const fixtures = buildFixtures({
      centerLat: Number(import.meta.env.VITE_SEED_CENTER_LAT || 12.9716),
      centerLng: Number(import.meta.env.VITE_SEED_CENTER_LNG || 77.5946),
      now: now(),
    });
    const bundle = fixtures.bundles[0];
    const need = fixtures.needs[0];
    const shelter = fixtures.locations.find((l) => l.type === "SHELTER");
    const shelterB = fixtures.locations.find((l) => l.type === "SHELTER" && l.id !== shelter?.id) ?? shelter;
    const point = fixtures.locations.find((l) => l.type === "POINT");
    const hub = fixtures.locations.find((l) => l.type === "HUB");
    const volunteerId = "volunteer:Ravi";
    const offer: Offer | null =
      bundle && need && shelter
        ? {
            offerId: uid("offer"),
            volunteerId,
            bundleId: bundle.bundleId,
            shelterId: need.shelterId,
            itemKey: need.itemKey,
            qty: Math.min(bundle.qty, 10),
            score: 0.82,
            reason: `${shelter.name}: urgent need and closest pickup point, good size fit.`,
            factors: { urgency: 0.8, fit: 1, proximity: 0.7, fairness: 1.1 },
            status: "PENDING",
            expiresAt: now() + 110_000,
            createdAt: now() - 10_000,
            simulated: true,
          }
        : null;
    const alloc: Allocation | null =
      bundle && need && point
        ? {
            allocationId: uid("alloc"),
            bundleId: fixtures.bundles[1]?.bundleId ?? bundle.bundleId,
            offerId: uid("offer"),
            shelterId: need.shelterId,
            itemKey: need.itemKey,
            qty: 10,
            volunteerId,
            pickupPointId: point.id,
            status: "DELIVERED",
            createdAt: now() - 30 * 60_000,
            updatedAt: now() - 10 * 60_000,
            simulated: true,
          }
        : null;
    const incomingAlloc: Allocation | null =
      bundle && need && point
        ? {
            allocationId: uid("alloc"),
            bundleId: fixtures.bundles[2]?.bundleId ?? bundle.bundleId,
            shelterId: need.shelterId,
            itemKey: need.itemKey,
            qty: 8,
            volunteerId: "volunteer:Meera",
            pickupPointId: point.id,
            status: "IN_TRANSIT",
            createdAt: now() - 45 * 60_000,
            updatedAt: now() - 12 * 60_000,
            simulated: true,
          }
        : null;
    const bundles = deepClone(fixtures.bundles);
    // Make one bundle visibly HELD with countdown for lead screen demo.
    if (bundles[0]) {
      bundles[0] = {
        ...bundles[0],
        status: "HELD",
        holdUntil: now() + 95_000,
        heldBy: "volunteer:mock",
        offerId: offer?.offerId ?? uid("offer"),
      };
    }
    // Make one bundle stale (needs recount) and one aging.
    if (bundles[2]) {
      bundles[2] = { ...bundles[2], lastConfirmedAt: now() - 26 * 60 * 60_000 };
    }
    if (bundles[3]) {
      bundles[3] = { ...bundles[3], lastConfirmedAt: now() - 5 * 60 * 60_000 };
    }
    // Make a delivered/in-transit examples for inventory variety.
    if (bundles[4]) bundles[4] = { ...bundles[4], status: "IN_TRANSIT", allocationId: alloc?.allocationId };
    if (bundles[5]) bundles[5] = { ...bundles[5], status: "DELIVERED" };

    const events: Event[] = [
      {
        id: uid("evt"),
        entityId: bundles[1]?.bundleId ?? uid("bundle"),
        ts: now() - 2 * 60_000,
        type: "BUNDLE_CREATED",
        actor: "lead:Priya",
        after: {
          bundleId: bundles[1]?.bundleId,
          pointId: point?.id,
          pointName: point?.name ?? "Point 1",
          itemType: "blanket",
          size: "adult",
          qty: 25,
          status: "AVAILABLE",
        },
        ledgerPk: "ALL",
      },
      {
        id: uid("evt"),
        entityId: bundles[0]?.bundleId ?? uid("bundle"),
        ts: now() - 5 * 60_000,
        type: "BUNDLE_CONFIRMED",
        actor: "lead:Priya",
        before: { bundleId: bundles[0]?.bundleId, qty: 20, itemType: "blanket", size: "adult" },
        after: { bundleId: bundles[0]?.bundleId, qty: 25, itemType: "blanket", size: "adult", lastConfirmedAt: now() - 5 * 60_000 },
        ledgerPk: "ALL",
      },
      {
        id: uid("evt"),
        entityId: offer?.offerId ?? uid("offer"),
        ts: now() - 8 * 60_000,
        type: "OFFER_CREATED",
        actor: "system",
        after: { offerId: offer?.offerId, qty: offer?.qty ?? 10, itemKey: offer?.itemKey ?? "blanket#adult", shelterName: shelter?.name ?? "Shelter A" },
        ledgerPk: "ALL",
      },
      {
        id: uid("evt"),
        entityId: offer?.offerId ?? uid("offer-exp"),
        ts: now() - 20 * 60_000,
        type: "OFFER_EXPIRED",
        actor: "system",
        before: { status: "PENDING", qty: 10, itemKey: "blanket#adult" },
        after: { status: "EXPIRED", qty: 10, itemKey: "blanket#adult", shelterName: shelterB?.name ?? "Shelter B" },
        ledgerPk: "ALL",
      },
      {
        id: uid("evt"),
        entityId: bundles[0]?.bundleId ?? uid("bundle"),
        ts: now() - 22 * 60_000,
        type: "HOLD_EXPIRED",
        actor: "system",
        before: { status: "HELD", qty: 10, itemKey: "blanket#adult" },
        after: { status: "AVAILABLE", qty: 10, itemKey: "blanket#adult" },
        ledgerPk: "ALL",
      },
      {
        id: uid("evt"),
        entityId: alloc?.allocationId ?? uid("alloc"),
        ts: now() - 12 * 60_000,
        type: "ALLOCATION_CREATED",
        actor: "volunteer:Ravi",
        after: { allocationId: alloc?.allocationId, qty: alloc?.qty ?? 10, itemKey: alloc?.itemKey ?? "blanket#adult", shelterName: shelter?.name ?? "Shelter A" },
        ledgerPk: "ALL",
      },
      {
        id: uid("evt"),
        entityId: `${need?.shelterId ?? "shelter"}#${need?.itemKey ?? "blanket#adult"}`,
        ts: now() - 35 * 60_000,
        type: "NEED_UPDATED",
        actor: `shelter:${shelter?.name ?? "Shelter A"}`,
        before: { shelterName: shelter?.name ?? "Shelter A", itemKey: need?.itemKey ?? "blanket#adult", qtyNeeded: 40 },
        after: { shelterName: shelter?.name ?? "Shelter A", itemKey: need?.itemKey ?? "blanket#adult", qtyNeeded: 60 },
        ledgerPk: "ALL",
      },
      {
        id: uid("evt"),
        entityId: bundles[2]?.bundleId ?? uid("bundle"),
        ts: now() - 50 * 60_000,
        type: "CONFLICT_PREVENTED",
        actor: "system",
        before: { bundleId: bundles[2]?.bundleId, status: "HELD", heldBy: "volunteer:A" },
        after: { bundleId: bundles[2]?.bundleId, status: "HELD", heldBy: "volunteer:A", attemptedBy: "volunteer:B" },
        ledgerPk: "ALL",
      },
      {
        id: uid("evt"),
        entityId: alloc?.allocationId ?? uid("alloc"),
        ts: now() - 90 * 60_000,
        type: "ALLOCATION_DELIVERED",
        actor: "volunteer:Ravi",
        before: { status: "IN_TRANSIT", qty: 10, itemKey: "blanket#adult" },
        after: { status: "DELIVERED", qty: 10, itemKey: "blanket#adult", shelterName: shelter?.name ?? "Shelter A" },
        ledgerPk: "ALL",
      },
      {
        id: uid("evt"),
        entityId: uid("decision"),
        ts: now() - 3 * 60 * 60_000,
        type: "REROUTE_DECISION_DECIDED",
        actor: "volunteer:Ravi",
        before: { status: "PENDING", surplusQty: 4, itemKey: "blanket#adult" },
        after: { status: "DECIDED", chosenOption: "A", surplusQty: 4, itemKey: "blanket#adult", shelterName: shelterB?.name ?? "Shelter B" },
        ledgerPk: "ALL",
      },
      {
        id: uid("evt"),
        entityId: hub?.id ?? uid("hub"),
        ts: now() - 26 * 60 * 60_000,
        type: "HOLD_EXPIRED",
        actor: "system",
        before: { status: "HELD", qty: 6, itemKey: "jacket#child" },
        after: { status: "AVAILABLE", qty: 6, itemKey: "jacket#child" },
        ledgerPk: "ALL",
      },
      {
        id: uid("evt"),
        entityId: point?.id ?? uid("point"),
        ts: now() - 2 * 24 * 60 * 60_000,
        type: "CONFLICT_PREVENTED",
        actor: "system",
        before: { action: "confirmBundle", qty: 12 },
        after: { action: "confirmBundle", qty: 12, outcome: "stale_write_rejected" },
        ledgerPk: "ALL",
      },
    ];

    g.__blanketRunMock = {
      fixtures,
      bundles,
      needs: deepClone(fixtures.needs),
      offers: [],
      allocations: [alloc, incomingAlloc].filter((a): a is Allocation => a !== null),
      decisions: [],
      decisionResults: {},
      events,
    };
    if (hasBrowserStorage()) persistState(g.__blanketRunMock, false);
  }
  return g.__blanketRunMock;
}

function createNextOffer(state: MockState, current: Offer): Offer | null {
  const bundle =
    state.bundles.find(
      (b) => b.bundleId !== current.bundleId && (b.status === "AVAILABLE" || b.status === "HELD"),
    ) ?? state.bundles.find((b) => b.bundleId !== current.bundleId);
  const shelter =
    state.fixtures.locations.find((l) => l.type === "SHELTER" && l.id !== current.shelterId) ??
    state.fixtures.locations.find((l) => l.type === "SHELTER");
  if (!bundle || !shelter) return null;
  return {
    offerId: uid("offer"),
    volunteerId: MOCK_VOLUNTEER_ID,
    bundleId: bundle.bundleId,
    shelterId: shelter.id,
    itemKey: `${bundle.itemType}#${bundle.size}`,
    qty: Math.min(bundle.qty, 10),
    score: 0.77,
    reason: `${shelter.name}: still urgent, close pickup, and a good size fit.`,
    factors: { urgency: 0.72, fit: 1, proximity: 0.66, fairness: 1.02 },
    status: "PENDING",
    expiresAt: now() + 120_000,
    createdAt: now(),
    simulated: true,
  };
}

export function getMockShelterDeliveries(shelterId: string): Allocation[] {
  const state = getState();
  return state.allocations
    .filter((a) => a.shelterId === shelterId && a.status === "IN_TRANSIT")
    .sort((a, b) => b.createdAt - a.createdAt);
}

function maybeConflict(name: RouteName, state: MockState, mock?: MockOptions) {
  if (!mock?.simulateConflict) return;
  // Return a realistic fresh/suggestion payload per route.
  if (name === "acceptOffer") {
    const offer =
      state.offers.find((o) => o.status === "PENDING" && o.volunteerId === MOCK_VOLUNTEER_ID) ??
      state.offers.find((o) => o.status === "PENDING");
    if (offer) {
      offer.status = "EXPIRED";
      const next = createNextOffer(state, offer);
      if (next) state.offers.unshift(next);
      persistState(state);
      throw new ConflictError({
        error: "Just claimed by someone else.",
        code: "OFFER_ALREADY_CLAIMED",
        fresh: offer,
        suggestion: next ? "Here is your next best match." : "We'll look for another match near you.",
      });
    }
    throw new ConflictError({
      error: "This offer was just taken by another volunteer.",
      code: "OFFER_ALREADY_CLAIMED",
      fresh: { status: "EXPIRED" },
      suggestion: "Request a new offer near you.",
    });
  }
  if (name === "confirmBundle") {
    const bundle = state.bundles[0];
    throw new ConflictError({
      error: "Bundle count changed on another device.",
      code: "BUNDLE_CONFLICT",
      fresh: bundle ?? null,
      suggestion: "Review the latest count and confirm again.",
    });
  }
  if (name === "updateNeed") {
    const need = state.needs[0];
    throw new ConflictError({
      error: "Need was updated by someone else.",
      code: "NEED_CONFLICT",
      fresh: need ?? null,
      suggestion: "Reload the latest need before saving.",
    });
  }
  if (name === "submitDecision") {
    // Handled inside the submitDecision case so the recommended default is applied.
    return;
  }
  throw new ConflictError({
    error: "Conflict: the resource changed.",
    code: "CONFLICT",
    fresh: null,
    suggestion: "Refresh and try again.",
  });
}

function roundKmValue(km: number): number {
  return Math.max(0.1, Math.round(km * 10) / 10);
}

type DecisionOption = Decision["options"][number];

function destinationForOption(
  state: MockState,
  option: DecisionOption,
  chosenShelterId?: string,
): string | undefined {
  if (option.kind === "HUB") {
    return option.hubId ?? state.fixtures.locations.find((l) => l.type === "HUB")?.id;
  }
  if (option.kind === "SHELTER") return chosenShelterId ?? option.shelterId;
  return chosenShelterId;
}

function applyDecisionToAllocation(
  state: MockState,
  decision: Decision,
  option: DecisionOption,
  chosenShelterId?: string,
): void {
  const alloc =
    state.allocations.find((a) => a.allocationId === decision.allocationId) ??
    state.allocations.find(
      (a) => a.volunteerId === MOCK_VOLUNTEER_ID && a.status !== "DELIVERED",
    );
  if (!alloc) return;
  const destId = destinationForOption(state, option, chosenShelterId);
  if (destId) alloc.shelterId = destId;
  if (alloc.status === "CLAIMED") alloc.status = "IN_TRANSIT";
  alloc.updatedAt = now();
}

function applyNeedSplit(
  state: MockState,
  decision: Decision,
  qty: number,
  chosenShelterId?: string,
): void {
  const originalNeed = state.needs.find(
    (n) => n.shelterId === decision.shelterId && n.itemKey === decision.itemKey,
  );
  if (originalNeed) {
    originalNeed.qtyAllocated = Math.max(0, originalNeed.qtyAllocated - qty);
    originalNeed.updatedAt = now();
  }
  if (chosenShelterId && chosenShelterId !== decision.shelterId) {
    const dest = state.needs.find(
      (n) => n.shelterId === chosenShelterId && n.itemKey === decision.itemKey,
    );
    if (dest) {
      dest.qtyAllocated = Math.min(dest.qtyNeeded, dest.qtyAllocated + qty);
      dest.updatedAt = now();
    }
  }
}

function createRerouteDecisionFor(
  state: MockState,
  allocation: Allocation,
  itemKey: string,
  surplusQty: number,
): Decision | null {
  const locations = state.fixtures.locations;
  const shelters = locations.filter((l) => l.type === "SHELTER");
  const original = shelters.find((s) => s.id === allocation.shelterId) ?? shelters[0];
  if (!original) return null;
  const hub = locations.find((l) => l.type === "HUB");
  const otherNeed = state.needs
    .filter(
      (n) =>
        n.shelterId !== original.id &&
        n.itemKey === itemKey &&
        n.qtyNeeded - n.qtyAllocated > 0,
    )
    .sort((a, b) => b.qtyNeeded - b.qtyAllocated - (a.qtyNeeded - a.qtyAllocated))[0];
  const other =
    shelters.find((s) => s.id === otherNeed?.shelterId) ??
    shelters.find((s) => s.id !== original.id) ??
    original;
  const kmA = roundKmValue(haversineKm(original, other));
  const kmB = hub ? roundKmValue(haversineKm(original, hub)) : 2.4;
  const decision: Decision = {
    decisionId: uid("decision"),
    allocationId: allocation.allocationId,
    volunteerId: allocation.volunteerId,
    shelterId: original.id,
    itemKey,
    surplusQty,
    options: [
      {
        id: "A",
        kind: "SHELTER",
        qty: surplusQty,
        shelterId: other.id,
        shelterName: other.name,
        distanceKm: kmA,
        etaMinutes: Math.max(1, estimateEtaMinutes(kmA)),
        reason: "Closest shelter with unmet need for the same item.",
      },
      {
        id: "B",
        kind: "HUB",
        qty: surplusQty,
        hubId: hub?.id,
        hubName: hub?.name ?? "Central Hub",
        distanceKm: kmB,
        etaMinutes: Math.max(1, estimateEtaMinutes(kmB)),
        reason: "Return surplus to hub for later dispatch.",
      },
      {
        id: "C",
        kind: "MANUAL",
        qty: surplusQty,
        reason: "Choose a different shelter manually.",
        requiresInput: ["shelterId", "qty"],
      },
    ],
    recommendation: "A",
    status: "PENDING",
    expiresAt: now() + 90_000,
    createdAt: now(),
  };
  state.decisions = [
    decision,
    ...state.decisions.filter((d) => d.status !== "PENDING"),
  ];
  state.events.unshift({
    id: uid("evt"),
    entityId: decision.decisionId,
    ts: now(),
    type: "REROUTE_DECISION_CREATED",
    actor: "system",
    after: deepClone(decision),
    ledgerPk: "ALL",
  });
  return decision;
}

function applyTimeoutDecision(state: MockState, decision: Decision): Decision {
  if (decision.status !== "PENDING") return decision;
  const before = deepClone(decision);
  const recommended =
    decision.options.find((o) => o.id === decision.recommendation) ?? decision.options[0];
  decision.status = "TIMED_OUT";
  decision.chosenOption = decision.recommendation;
  decision.chosenQty = recommended?.qty ?? decision.surplusQty;
  if (recommended && recommended.kind !== "HUB") {
    decision.chosenShelterId = recommended.shelterId;
  } else {
    delete decision.chosenShelterId;
  }
  decision.decidedAt = now();
  if (recommended) {
    applyDecisionToAllocation(state, decision, recommended, recommended.shelterId);
  }
  applyNeedSplit(state, decision, decision.chosenQty ?? decision.surplusQty, decision.chosenShelterId);
  state.events.unshift({
    id: uid("evt"),
    entityId: decision.decisionId,
    ts: now(),
    type: "DECISION_TIMEOUT_DEFAULT",
    actor: "system",
    before: {
      decisionId: before.decisionId,
      status: before.status,
      surplusQty: before.surplusQty,
      itemKey: before.itemKey,
    },
    after: deepClone(decision),
    ledgerPk: "ALL",
  });
  return decision;
}

/** Mock-only dev helper: inject an active in-transit allocation and a 90s pending decision. */
export function injectMockReroute(): Decision {
  const state = getState();
  const locations = state.fixtures.locations;
  const targetNeed =
    state.needs.find((n) => n.itemKey.startsWith("jacket#")) ?? state.needs[0];
  const shelters = locations.filter((l) => l.type === "SHELTER");
  const original =
    shelters.find((s) => s.id === targetNeed?.shelterId) ?? shelters[0];
  if (!original) throw new Error("No shelter fixture available for mock reroute");
  const other = shelters.find((s) => s.id !== original.id) ?? original;
  const hub = locations.find((l) => l.type === "HUB");
  const point = locations.find((l) => l.type === "POINT");
  const itemKey = targetNeed?.itemKey ?? "jacket#adult";
  const surplusQty = 4;

  let allocation = state.allocations.find(
    (a) => a.volunteerId === MOCK_VOLUNTEER_ID && a.status === "IN_TRANSIT",
  );
  if (!allocation) {
    const bundle =
      state.bundles.find((b) => b.status === "AVAILABLE") ?? state.bundles[0];
    allocation = {
      allocationId: uid("alloc"),
      bundleId: bundle?.bundleId ?? uid("bundle"),
      offerId: uid("offer"),
      shelterId: original.id,
      itemKey,
      qty: Math.max(10, surplusQty),
      volunteerId: MOCK_VOLUNTEER_ID,
      pickupPointId: point?.id ?? "point",
      status: "IN_TRANSIT",
      createdAt: now() - 20 * 60_000,
      updatedAt: now() - 2 * 60_000,
      simulated: true,
    };
    state.allocations.unshift(allocation);
  } else {
    allocation.shelterId = original.id;
    allocation.itemKey = itemKey;
    allocation.qty = Math.max(allocation.qty, surplusQty);
    allocation.status = "IN_TRANSIT";
    allocation.pickupPointId = allocation.pickupPointId || point?.id || "point";
    allocation.updatedAt = now();
  }

  const kmA = roundKmValue(haversineKm(original, other));
  const kmB = hub ? roundKmValue(haversineKm(original, hub)) : 2.4;
  const decision: Decision = {
    decisionId: uid("decision"),
    allocationId: allocation.allocationId,
    volunteerId: MOCK_VOLUNTEER_ID,
    shelterId: original.id,
    itemKey,
    surplusQty,
    options: [
      {
        id: "A",
        kind: "SHELTER",
        qty: surplusQty,
        shelterId: other.id,
        shelterName: other.name,
        distanceKm: kmA,
        etaMinutes: Math.max(1, estimateEtaMinutes(kmA)),
        reason: "Closest shelter with unmet need for the same item.",
      },
      {
        id: "B",
        kind: "HUB",
        qty: surplusQty,
        hubId: hub?.id,
        hubName: hub?.name ?? "Central Hub",
        distanceKm: kmB,
        etaMinutes: Math.max(1, estimateEtaMinutes(kmB)),
        reason: "Return surplus to hub for later dispatch.",
      },
      {
        id: "C",
        kind: "MANUAL",
        qty: surplusQty,
        reason: "Choose a different shelter manually.",
        requiresInput: ["shelterId", "qty"],
      },
    ],
    recommendation: "A",
    status: "PENDING",
    expiresAt: now() + 90_000,
    createdAt: now(),
  };
  state.decisions = [
    decision,
    ...state.decisions.filter((d) => d.status !== "PENDING"),
  ];
  state.events.unshift({
    id: uid("evt"),
    entityId: decision.decisionId,
    ts: now(),
    type: "REROUTE_DECISION_CREATED",
    actor: "system",
    after: deepClone(decision),
    ledgerPk: "ALL",
  });
  persistState(state);
  return deepClone(decision);
}

/** Mock-only dev helper: force a pending decision's expiry into the past. */
export function expireMockDecision(decisionId?: string): Decision | null {
  const state = getState();
  const decision =
    (decisionId
      ? state.decisions.find((d) => d.decisionId === decisionId)
      : state.decisions.find((d) => d.status === "PENDING")) ?? null;
  if (!decision) return null;
  if (decision.status === "PENDING") {
    decision.expiresAt = now() - 1_000;
    persistState(state);
  }
  return deepClone(decision);
}

export async function mockRequest<N extends RouteName>(
  name: N,
  opts: {
    pathParams?: Record<string, string | number>;
    query?: unknown;
    body?: unknown;
    mock?: MockOptions;
    idempotencyKey?: string;
  },
): Promise<unknown> {
  const route = API_ROUTES[name] as AnyRoute;
  void route;
  const latency = opts.mock?.latencyMs ?? 200;
  await delay(latency);
  if (opts.mock?.simulateNetworkError) {
    throw new TypeError("Failed to fetch");
  }
  const state = getState();
  maybeConflict(name, state, opts.mock);

  const body = opts.body as any;
  const query = opts.query as any;
  const params = opts.pathParams ?? {};

  switch (name) {
    case "listBundles": {
      let bundles = [...state.bundles];
      if (query?.pointId) bundles = bundles.filter((b) => b.pointId === query.pointId);
      if (query?.status) bundles = bundles.filter((b) => b.status === query.status);
      return { bundles };
    }
    case "createBundle": {
      const created: Bundle = {
        bundleId: uid("bundle"),
        pointId: body.pointId,
        itemType: body.itemType,
        size: body.size,
        qty: body.qty,
        status: "AVAILABLE",
        lastConfirmedAt: now(),
        createdAt: now(),
        simulated: true,
      };
      state.bundles.unshift(created);
      state.events.unshift({
        id: uid("evt"),
        entityId: created.bundleId,
        ts: now(),
        type: "BUNDLE_CREATED",
        actor: "lead:mock",
        after: {
          ...created,
          pointName: state.fixtures.locations.find((l) => l.id === created.pointId)?.name,
        },
        ledgerPk: "ALL",
      });
      persistState(state);
      return created;
    }
    case "confirmBundle": {
      const id = String(params.id);
      const b = state.bundles.find((x) => x.bundleId === id);
      if (!b) throw new Error("Bundle not found");
      const before = deepClone(b);
      b.qty = body.qty;
      b.lastConfirmedAt = now();
      state.events.unshift({
        id: uid("evt"),
        entityId: b.bundleId,
        ts: now(),
        type: "BUNDLE_CONFIRMED",
        actor: "lead:mock",
        before,
        after: deepClone(b),
        ledgerPk: "ALL",
      });
      persistState(state);
      return b;
    }
    case "listNeeds": {
      let needs = [...state.needs];
      if (query?.shelterId) needs = needs.filter((n) => n.shelterId === query.shelterId);
      return { needs };
    }
    case "updateNeed": {
      const shelterId = String(params.shelterId);
      const itemKey = decodeURIComponent(String(params.itemKey));
      const n = state.needs.find((x) => x.shelterId === shelterId && x.itemKey === itemKey);
      if (!n) throw new Error("Need not found");
      const before = deepClone(n);
      n.qtyNeeded = body.qtyNeeded;
      if (body.deadline !== undefined) n.deadline = body.deadline;
      n.updatedAt = now();
      state.events.unshift({
        id: uid("evt"),
        entityId: `${shelterId}#${itemKey}`,
        ts: now(),
        type: "NEED_UPDATED",
        actor: "shelter:mock",
        before,
        after: deepClone(n),
        ledgerPk: "ALL",
      });
      // Mirror the backend Needs stream: reducing below allocated triggers a reroute.
      if (n.qtyNeeded < n.qtyAllocated) {
        const active = state.allocations.find(
          (a) =>
            a.volunteerId === MOCK_VOLUNTEER_ID &&
            a.shelterId === n.shelterId &&
            a.itemKey === itemKey &&
            a.status === "IN_TRANSIT",
        );
        const alreadyPending =
          active &&
          state.decisions.some(
            (d) => d.allocationId === active.allocationId && d.status === "PENDING",
          );
        if (active && !alreadyPending) {
          const over = Math.min(active.qty, n.qtyAllocated - n.qtyNeeded);
          if (over > 0) createRerouteDecisionFor(state, active, itemKey, over);
        }
      }
      persistState(state);
      return n;
    }
    case "parseRequest": {
      const rawText = String(body.text || "").trim();
      const normalized = rawText.toLowerCase();
      const qtyMatch = normalized.match(/(\d{1,3})/);
      const hasQty = qtyMatch !== null && !/some|few|maybe|kuch|thoda/.test(normalized);
      const qty = hasQty && qtyMatch ? Math.min(500, Math.max(1, Number(qtyMatch[1]))) : 5;
      const mentionsJacket = /jacket|jaiket|jackit/.test(normalized);
      const mentionsBlanket = /blanket|kambal|kamal|rajai/.test(normalized);
      const mentionsChild = /kid|child|children|bachch|bacch|bacche|baby|infant/.test(normalized);
      const mentionsXl = /\bxl\b|extra large/.test(normalized);
      const mentionsOneSize = /one[\s-]?size|free size/.test(normalized);
      const size = mentionsChild
        ? "child"
        : mentionsXl
          ? "xl"
          : mentionsOneSize
            ? "one-size"
            : "adult";
      let deadlineHours = 24;
      let deadlineLabel = "24-hour deadline";
      if (/now|abhi|right away|urgent|turant/.test(normalized)) {
        deadlineHours = 2;
        deadlineLabel = "2-hour deadline";
      } else if (/tonight|aaj raat|aaaj raat/.test(normalized)) {
        deadlineHours = 6;
        deadlineLabel = "tonight (6 hours)";
      } else if (/morning|kal subah|subah/.test(normalized)) {
        deadlineHours = 12;
        deadlineLabel = "by morning (12 hours)";
      } else if (/tomorrow|kal\b/.test(normalized)) {
        deadlineHours = 24;
        deadlineLabel = "tomorrow (24 hours)";
      }

      const items: Array<{
        itemType: "blanket" | "jacket";
        size: "child" | "adult" | "xl" | "one-size";
        qty: number;
        deadlineHours: number;
      }> = [];
      if (mentionsBlanket || !mentionsJacket) {
        items.push({ itemType: "blanket", size, qty, deadlineHours });
      }
      if (mentionsJacket || mentionsChild) {
        items.push({ itemType: "jacket", size, qty, deadlineHours });
      }

      const confidence = hasQty ? 0.86 : 0.42;
      const status = confidence < 0.6 ? "needs_confirmation" : "ok";
      const hindi = body.locale === "hi-IN";
      const assumptions: string[] = [];
      if (items.some((item) => item.itemType === "blanket")) {
        assumptions.push(
          hindi
            ? mentionsChild
              ? "Bachchon ke liye 1 blanket per bachcha maana."
              : "1 blanket per vyakti maana."
            : mentionsChild
              ? "I assumed 1 blanket per child."
              : "I assumed 1 blanket per person.",
        );
      }
      if (items.some((item) => item.itemType === "jacket")) {
        assumptions.push(
          mentionsJacket
            ? "Included jackets because you mentioned them."
            : hindi
              ? "Bachche hain isliye jacket bhi shaamil ki."
              : "Included child jackets because children were mentioned.",
        );
      }
      assumptions.push(
        hindi ? `Deadline ${deadlineLabel} maani.` : `Assumed a ${deadlineLabel}.`,
      );
      if (!hasQty) {
        assumptions.push(
          hindi
            ? "Quantity saaf nahi thi; 5 maana — kripya jaanch lein."
            : "Quantity was unclear; assumed 5 — please confirm.",
        );
        assumptions.push("Low confidence — please confirm the item, size, quantity and deadline.");
      }
      return {
        status,
        parsed: { items, confidence },
        assumptions,
        locale: body.locale ?? "en-IN",
        parser: "rules",
      };
    }
    case "generateOffer": {
      const pending = state.offers.find(
        (o) => o.status === "PENDING" && o.volunteerId === MOCK_VOLUNTEER_ID && o.expiresAt > now(),
      );
      if (pending) return pending;
      for (const o of state.offers) {
        if (o.status === "PENDING" && o.expiresAt <= now()) o.status = "EXPIRED";
      }
      const bundle =
        state.bundles.find((b) => b.status === "AVAILABLE") ??
        state.bundles.find((b) => b.status === "HELD") ??
        state.bundles[0];
      const need = state.needs[0];
      const offer: Offer = {
        offerId: uid("offer"),
        volunteerId: MOCK_VOLUNTEER_ID,
        bundleId: bundle?.bundleId ?? uid("bundle"),
        shelterId: need?.shelterId ?? "shelter",
        itemKey: bundle ? `${bundle.itemType}#${bundle.size}` : (need?.itemKey ?? "blanket#adult"),
        qty: Math.min(bundle?.qty ?? 10, 10),
        score: 0.79,
        reason: "Closest available bundle for the most urgent unmet need.",
        factors: { urgency: 0.75, fit: 1, proximity: 0.72, fairness: 1.05 },
        status: "PENDING",
        expiresAt: now() + 120_000,
        createdAt: now(),
        simulated: true,
      };
      if (bundle) {
        bundle.status = "HELD";
        bundle.holdUntil = offer.expiresAt;
        bundle.heldBy = MOCK_VOLUNTEER_ID;
        bundle.offerId = offer.offerId;
      }
      state.offers.unshift(offer);
      state.events.unshift({
        id: uid("evt"),
        entityId: offer.offerId,
        ts: now(),
        type: "OFFER_CREATED",
        actor: "system",
        after: offer,
        ledgerPk: "ALL",
      });
      persistState(state);
      return offer;
    }
    case "acceptOffer": {
      const id = String(params.id);
      const offer =
        state.offers.find((o) => o.offerId === id) ??
        state.offers.find((o) => o.status === "PENDING" && o.volunteerId === MOCK_VOLUNTEER_ID);
      if (!offer) throw new Error("Offer not found");
      if (offer.status !== "PENDING" || offer.expiresAt <= now()) {
        throw new ConflictError({
          error: "This offer expired before it could be accepted.",
          code: "OFFER_EXPIRED",
          fresh: offer,
          suggestion: "Find another pickup near you.",
        });
      }
      offer.status = "ACCEPTED";
      const bundle = state.bundles.find((b) => b.bundleId === offer.bundleId);
      if (bundle) {
        bundle.status = "CLAIMED";
        bundle.offerId = offer.offerId;
        bundle.heldBy = offer.volunteerId;
        bundle.holdUntil = undefined;
      }
      const alloc: Allocation = {
        allocationId: uid("alloc"),
        bundleId: offer.bundleId,
        offerId: offer.offerId,
        shelterId: offer.shelterId,
        itemKey: offer.itemKey,
        qty: offer.qty,
        volunteerId: offer.volunteerId,
        pickupPointId: bundle?.pointId ?? state.fixtures.locations.find((l) => l.type === "POINT")?.id ?? "point",
        status: "CLAIMED",
        createdAt: now(),
        updatedAt: now(),
        simulated: true,
      };
      state.allocations.unshift(alloc);
      const need = state.needs.find(
        (n) => n.shelterId === offer.shelterId && n.itemKey === offer.itemKey,
      );
      if (need) {
        need.qtyAllocated = Math.min(
          need.qtyNeeded,
          need.qtyAllocated + offer.qty,
        );
        need.updatedAt = now();
      }
      state.events.unshift({ id: uid("evt"), entityId: alloc.allocationId, ts: now(), type: "ALLOCATION_CREATED", actor: offer.volunteerId, after: alloc, ledgerPk: "ALL" });
      persistState(state);
      return alloc;
    }
    case "declineOffer": {
      const id = String(params.id);
      const offer =
        state.offers.find((o) => o.offerId === id) ??
        state.offers.find((o) => o.status === "PENDING" && o.volunteerId === MOCK_VOLUNTEER_ID);
      if (!offer) throw new Error("Offer not found");
      offer.status = "DECLINED";
      const bundle = state.bundles.find((b) => b.bundleId === offer.bundleId);
      if (bundle && bundle.status === "HELD") {
        bundle.status = "AVAILABLE";
        bundle.heldBy = undefined;
        bundle.holdUntil = undefined;
        bundle.offerId = undefined;
      }
      state.events.unshift({ id: uid("evt"), entityId: offer.offerId, ts: now(), type: "OFFER_DECLINED", actor: offer.volunteerId, after: offer, ledgerPk: "ALL" });
      persistState(state);
      return offer;
    }
    case "pickupAllocation": {
      const id = String(params.id);
      const alloc = state.allocations.find((a) => a.allocationId === id) ?? state.allocations[0];
      if (!alloc) throw new Error("Allocation not found");
      alloc.status = "IN_TRANSIT";
      alloc.updatedAt = now();
      const bundle = state.bundles.find((b) => b.bundleId === alloc.bundleId);
      if (bundle) bundle.status = "IN_TRANSIT";
      state.events.unshift({ id: uid("evt"), entityId: alloc.allocationId, ts: now(), type: "ALLOCATION_PICKED_UP", actor: "volunteer:mock", after: alloc, ledgerPk: "ALL" });
      persistState(state);
      return alloc;
    }
    case "deliverAllocation": {
      const id = String(params.id);
      const alloc = state.allocations.find((a) => a.allocationId === id) ?? state.allocations[0];
      if (!alloc) throw new Error("Allocation not found");
      alloc.status = "DELIVERED";
      alloc.updatedAt = now();
      const bundle = state.bundles.find((b) => b.bundleId === alloc.bundleId);
      if (bundle) bundle.status = "DELIVERED";
      const need = state.needs.find(
        (n) => n.shelterId === alloc.shelterId && n.itemKey === alloc.itemKey,
      );
      if (need) {
        need.qtyDelivered += alloc.qty;
        need.updatedAt = now();
      }
      state.events.unshift({ id: uid("evt"), entityId: alloc.allocationId, ts: now(), type: "ALLOCATION_DELIVERED", actor: "volunteer:mock", after: alloc, ledgerPk: "ALL" });
      persistState(state);
      return alloc;
    }
    case "getMeOffers": {
      const offers = state.offers
        .filter(
          (o) =>
            o.volunteerId === MOCK_VOLUNTEER_ID &&
            (o.status === "PENDING" || o.status === "ACCEPTED"),
        )
        .slice(0, 5);
      if (opts.mock?.expireOffers) {
        let changed = false;
        for (const o of offers) {
          if (o.status === "PENDING" && o.expiresAt > now()) {
            o.expiresAt = now() - 1_000;
            changed = true;
          }
        }
        if (changed) persistState(state);
      }
      return {
        offers,
        allocations: state.allocations
          .filter((a) => a.volunteerId === MOCK_VOLUNTEER_ID && a.status !== "DELIVERED")
          .slice(0, 5),
        pendingDecisions: state.decisions.filter((d) => d.status === "PENDING"),
      };
    }
    case "submitDecision": {
      const allocationId = String(params.allocationId);
      if (opts.idempotencyKey && state.decisionResults[opts.idempotencyKey]) {
        return deepClone(state.decisionResults[opts.idempotencyKey]);
      }
      const decision =
        state.decisions.find(
          (x) => x.allocationId === allocationId && x.status === "PENDING",
        ) ??
        state.decisions.find((x) => x.allocationId === allocationId) ??
        state.decisions.find((x) => x.status === "PENDING") ??
        state.decisions[0];
      if (!decision) {
        throw new ApiHttpError(404, "DECISION_NOT_FOUND", "Decision not found", null);
      }

      if (
        decision.status !== "PENDING" ||
        decision.expiresAt <= now() ||
        opts.mock?.simulateConflict
      ) {
        applyTimeoutDecision(state, decision);
        persistState(state);
        throw new ConflictError({
          error: "Time ran out. The recommended option was applied",
          code: "DECISION_TIMEOUT",
          fresh: deepClone(decision),
          suggestion: "The recommended option was applied automatically.",
        });
      }

      const option = decision.options.find((o) => o.id === body?.option);
      if (!option) {
        throw new ApiHttpError(400, "VALIDATION_ERROR", "Unknown decision option", null);
      }

      if (body.option === "C") {
        const shelterId =
          typeof body.shelterId === "string" && body.shelterId.trim()
            ? body.shelterId
            : undefined;
        const qty = typeof body.qty === "number" ? body.qty : NaN;
        if (
          !shelterId ||
          !Number.isInteger(qty) ||
          qty <= 0 ||
          qty > decision.surplusQty
        ) {
          throw new ApiHttpError(
            400,
            "VALIDATION_ERROR",
            "Option C requires shelterId and qty between 1 and the surplus quantity",
            null,
          );
        }
      }

      const before = deepClone(decision);
      const chosenShelterId =
        body.option === "C"
          ? String(body.shelterId)
          : option.kind === "SHELTER"
            ? option.shelterId
            : undefined;
      const qty =
        body.option === "C"
          ? Number(body.qty)
          : (option.qty ?? decision.surplusQty);
      decision.status = "DECIDED";
      decision.chosenOption = body.option;
      decision.chosenQty = qty;
      if (chosenShelterId) decision.chosenShelterId = chosenShelterId;
      else delete decision.chosenShelterId;
      decision.decidedAt = now();
      applyDecisionToAllocation(state, decision, option, chosenShelterId);
      applyNeedSplit(state, decision, qty, chosenShelterId);
      state.events.unshift({
        id: uid("evt"),
        entityId: decision.decisionId,
        ts: now(),
        type: "REROUTE_DECISION_DECIDED",
        actor: MOCK_VOLUNTEER_ID,
        before,
        after: deepClone(decision),
        idempotencyKey: opts.idempotencyKey,
        ledgerPk: "ALL",
      });
      if (opts.idempotencyKey) {
        state.decisionResults[opts.idempotencyKey] = deepClone(decision);
      }
      persistState(state);
      return decision;
    }
    case "getForecast": {
      const shelterId = query?.shelterId;
      const shelters = state.fixtures.locations.filter((l) => l.type === "SHELTER");
      const points = state.fixtures.locations.filter((l) => l.type === "POINT");
      const scopedNeeds = shelterId
        ? state.needs.filter((n) => n.shelterId === shelterId)
        : state.needs;
      const items: ForecastItem[] = scopedNeeds.slice(0, 6).map((n, i) => {
        const shelter = shelters.find((s) => s.id === n.shelterId) ?? shelters[0];
        const point = points[i % Math.max(points.length, 1)];
        return {
          shelterId: n.shelterId,
          itemKey: n.itemKey,
          predictedQty: Math.max(10, Math.round(n.qtyNeeded * 0.6)),
          factors: { base: 12, occupancyTrend: 1.1, coldMultiplier: 1.2 },
          why: "Occupancy rising and colder night expected; recent deliveries below need.",
          confidence: i % 2 === 0 ? "medium" : "low",
          simulated: true,
          prePosition:
            shelter && point
              ? {
                  qty: 10,
                  fromPointId: point.id,
                  fromPointName: point.name,
                  toShelterId: shelter.id,
                  toShelterName: shelter.name,
                  before: "18:00",
                  text: `Move 10 ${n.itemKey.replace("#", " ")} from ${point.name} to ${shelter.name} before 18:00.`,
                }
              : null,
        };
      });
      return items;
    }
    case "getLedger": {
      const limit = Math.min(Math.max(1, Number(query?.limit ?? 50)), 200);
      const offset = Math.max(0, Number(query?.cursor ?? 0) || 0);
      const sorted = [...state.events].sort((a, b) => b.ts - a.ts || b.id.localeCompare(a.id));
      const slice = sorted.slice(offset, offset + limit);
      const nextOffset = offset + limit;
      return { events: slice, nextCursor: nextOffset < sorted.length ? String(nextOffset) : null };
    }
    case "getImpactStats": {
      // Derived from the same append-only Events ledger the admin screen shows.
      const deliveredEvents = state.events.filter((e) => e.type === "ALLOCATION_DELIVERED");
      let itemsDelivered = 0;
      const servedShelters = new Set<string>();
      for (const e of deliveredEvents) {
        const after = e.after as
          | { qty?: number; shelterId?: string; shelterName?: string }
          | undefined;
        itemsDelivered += Number(after?.qty ?? 0) || 0;
        servedShelters.add(String(after?.shelterId ?? after?.shelterName ?? e.entityId));
      }
      const conflictsPrevented = state.events.filter((e) => e.type === "CONFLICT_PREVENTED").length;
      const reroutesHandled = state.events.filter((e) => e.type === "REROUTE_DECISION_DECIDED" || e.type === "REROUTE_EXECUTED").length;
      const holdsExpired = state.events.filter((e) => e.type === "HOLD_EXPIRED" || e.type === "OFFER_EXPIRED").length;
      return {
        itemsDelivered,
        sheltersServed: servedShelters.size,
        conflictsPrevented,
        reroutesHandled,
        holdsExpired,
        summary: "Blanket Run has successfully delivered items across shelters. During operations, stock conflicts were safely prevented and mid-route reroutes were executed. Additionally, expired holds were automatically released to maintain inventory accuracy.",
        summarySource: "template",
      };
    }
    default: {
      // Exhaustiveness guard; should not happen.
      return z.any().parse(null);
    }
  }
}
