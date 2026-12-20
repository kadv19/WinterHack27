import {
  API_ROUTES,
  parseItemKey,
  type Role,
  type RerouteDecisionRequest,
} from "@shared/contract";
import { api } from "../api";
import { getAppFixtures, locationName } from "./locations";
import { itemTypeLabel, sizeLabel } from "./bundles";

/**
 * Demo-driver actions are thin wrappers over real API routes from /shared/contract.
 * They never touch mock state directly, so the same buttons work against the
 * deployed backend and against the local mock API.
 */
export type DemoClient = Pick<
  typeof api,
  | "getMeOffers"
  | "generateOffer"
  | "acceptOffer"
  | "pickupAllocation"
  | "deliverAllocation"
  | "listNeeds"
  | "updateNeed"
  | "submitDecision"
>;

export type DemoActionId =
  | "generateOffer"
  | "acceptOffer"
  | "pickup"
  | "deliver"
  | "triggerReroute"
  | "applyRecommendation";

export interface DemoActionDef {
  id: DemoActionId;
  label: string;
  description: string;
  roles: readonly Role[];
  run: (client: DemoClient) => Promise<string>;
}

function itemLabel(itemKey: string): string {
  const parsed = parseItemKey(itemKey);
  if (!parsed) return itemKey;
  return `${sizeLabel(parsed.size).toLowerCase()} ${itemTypeLabel(parsed.itemType).toLowerCase()}s`;
}

async function generateOffer(client: DemoClient): Promise<string> {
  const fixtures = getAppFixtures();
  const offer = await client.generateOffer({ lat: fixtures.meta.centerLat, lng: fixtures.meta.centerLng });
  const shelter = locationName(offer.shelterId, "the matched shelter");
  return `Offer ready: ${offer.qty} ${itemLabel(offer.itemKey)} for ${shelter}.`;
}

async function acceptOffer(client: DemoClient): Promise<string> {
  const me = await client.getMeOffers();
  const pending =
    me.offers.find((o) => o.status === "PENDING" && o.expiresAt > Date.now()) ??
    me.offers.find((o) => o.status === "PENDING");
  if (!pending) {
    throw new Error("No pending offer — run “Find offer” first.");
  }
  await client.acceptOffer(pending.offerId);
  return "Offer accepted. Allocation created and ready for pickup.";
}

async function pickup(client: DemoClient): Promise<string> {
  const me = await client.getMeOffers();
  const claimed = me.allocations.find((a) => a.status === "CLAIMED");
  if (!claimed) {
    throw new Error("No claimed allocation — accept an offer first.");
  }
  await client.pickupAllocation(claimed.allocationId);
  return "Picked up. The allocation is now in transit.";
}

async function deliver(client: DemoClient): Promise<string> {
  const me = await client.getMeOffers();
  const inTransit = me.allocations.find((a) => a.status === "IN_TRANSIT");
  if (!inTransit) {
    throw new Error("No in-transit allocation — pick up a bundle first.");
  }
  await client.deliverAllocation(inTransit.allocationId);
  return "Delivered. Impact counters should update on the admin screen.";
}

async function triggerReroute(client: DemoClient): Promise<string> {
  const [me, { needs }] = await Promise.all([client.getMeOffers(), client.listNeeds({})]);
  const inTransit = me.allocations.find((a) => a.status === "IN_TRANSIT");
  const target =
    (inTransit
      ? needs.find((n) => n.shelterId === inTransit.shelterId && n.itemKey === inTransit.itemKey)
      : undefined) ??
    needs.find((n) => n.qtyAllocated > 0 && n.qtyNeeded >= n.qtyAllocated) ??
    needs.find((n) => n.qtyAllocated > 0);
  if (!target || target.qtyAllocated <= 0) {
    throw new Error("No allocated need yet — accept an offer and pick it up first.");
  }
  const over = Math.min(4, target.qtyAllocated, inTransit?.qty ?? target.qtyAllocated);
  const qtyNeeded = Math.max(0, target.qtyAllocated - over);
  await client.updateNeed(target.shelterId, target.itemKey, { qtyNeeded });
  const shelter = locationName(target.shelterId, "the shelter");
  return `${shelter} need reduced to ${qtyNeeded} (allocated ${target.qtyAllocated}); surplus ${over} — reroute triggered.`;
}

async function applyRecommendation(client: DemoClient): Promise<string> {
  const me = await client.getMeOffers();
  const decision = me.pendingDecisions[0];
  if (!decision) {
    throw new Error("No pending reroute decision right now.");
  }
  const option = decision.options.find((o) => o.id === decision.recommendation);
  const body: RerouteDecisionRequest = {
    decisionId: decision.decisionId,
    option: decision.recommendation,
  };
  await client.submitDecision(decision.allocationId, body);
  const destination =
    option?.kind === "HUB"
      ? option.hubName ?? "hub"
      : option?.kind === "SHELTER"
        ? option.shelterName ?? "shelter"
        : "chosen shelter";
  return `Applied option ${decision.recommendation} → ${destination}.`;
}

export const DEMO_ACTIONS: readonly DemoActionDef[] = [
  {
    id: "generateOffer",
    label: "Find offer",
    description: "POST /offers/generate near the seed center",
    roles: API_ROUTES.generateOffer.allowedRoles,
    run: generateOffer,
  },
  {
    id: "acceptOffer",
    label: "Accept offer",
    description: "POST /offers/{id}/accept for the pending offer",
    roles: API_ROUTES.acceptOffer.allowedRoles,
    run: acceptOffer,
  },
  {
    id: "pickup",
    label: "Pick up",
    description: "POST /allocations/{id}/pickup",
    roles: API_ROUTES.pickupAllocation.allowedRoles,
    run: pickup,
  },
  {
    id: "deliver",
    label: "Deliver",
    description: "POST /allocations/{id}/deliver",
    roles: API_ROUTES.deliverAllocation.allowedRoles,
    run: deliver,
  },
  {
    id: "triggerReroute",
    label: "Reduce need",
    description: "PUT /needs/{shelterId}/{itemKey} below allocated to trigger a reroute",
    roles: API_ROUTES.updateNeed.allowedRoles,
    run: triggerReroute,
  },
  {
    id: "applyRecommendation",
    label: "Apply reroute",
    description: "POST /reroute/{allocationId}/decision with the recommended option",
    roles: API_ROUTES.submitDecision.allowedRoles,
    run: applyRecommendation,
  },
];

export function actionsForRole(role: Role | undefined, isMock: boolean): readonly DemoActionDef[] {
  if (isMock) return DEMO_ACTIONS;
  if (!role) return [];
  return DEMO_ACTIONS.filter((action) => action.roles.includes(role));
}
