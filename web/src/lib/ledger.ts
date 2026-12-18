import type { Event } from "@shared/contract";

function asRecord(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

function str(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value : null;
}

function num(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function itemLabelFromKey(itemKey: unknown): string | null {
  const k = str(itemKey);
  if (!k) return null;
  const [itemType, size] = k.split("#");
  if (!itemType || !size) return k;
  const type = itemType === "blanket" ? "blankets" : itemType === "jacket" ? "jackets" : `${itemType}s`;
  const sizeLabel = size === "one-size" ? "one-size" : size;
  return `${sizeLabel} ${type}`;
}

function qtyFrom(...sources: Array<Record<string, unknown> | null>): number | null {
  for (const s of sources) {
    if (!s) continue;
    const q = num(s.qty) ?? num(s.quantity) ?? num(s.count);
    if (q !== null) return q;
  }
  return null;
}

function actorLabel(actor: string): string {
  const a = actor.trim();
  if (!a) return "Someone";
  if (a.toLowerCase() === "system") return "System";
  const [role, name] = a.split(":");
  if (name) {
    const niceName = name.replace(/[-_]/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
    if (role === "volunteer") return niceName;
    if (role === "lead") return `${niceName} (lead)`;
    if (role === "shelter") return `${niceName} (shelter)`;
    if (role === "admin") return `${niceName} (admin)`;
    return niceName;
  }
  return a;
}

function locationNameFrom(value: unknown): string | null {
  const r = asRecord(value);
  return str(r?.shelterName) ?? str(r?.pointName) ?? str(r?.hubName) ?? str(r?.name) ?? str(r?.locationName);
}

export function eventSentence(event: Event): string {
  const before = asRecord(event.before);
  const after = asRecord(event.after);
  const actor = actorLabel(event.actor);
  const qty = qtyFrom(after, before);
  const item = itemLabelFromKey(after?.itemKey ?? before?.itemKey) ??
    (() => {
      const itemType = str(after?.itemType ?? before?.itemType);
      const size = str(after?.size ?? before?.size);
      if (!itemType) return null;
      const type = itemType === "blanket" ? "blankets" : itemType === "jacket" ? "jackets" : `${itemType}s`;
      return size ? `${size === "one-size" ? "one-size" : size} ${type}` : type;
    })();
  const shelter = str(after?.shelterName ?? before?.shelterName) ?? locationNameFrom(after) ?? str(after?.shelterId ?? before?.shelterId);
  const point = str(after?.pointName ?? before?.pointName) ?? str(after?.pointId ?? before?.pointId);
  const bundleId = str(after?.bundleId ?? before?.bundleId) ?? event.entityId;
  const shortBundle = bundleId.length > 10 ? `${bundleId.slice(0, 8)}…` : bundleId;

  switch (event.type) {
    case "BUNDLE_CREATED":
      return `${actor} logged ${qty ?? "new"} ${item ?? "items"} at ${point ?? "a collection point"}.`;
    case "BUNDLE_CONFIRMED": {
      const bq = num(before?.qty);
      const aq = num(after?.qty);
      if (bq !== null && aq !== null && bq !== aq) return `${actor} confirmed bundle ${shortBundle} count: ${bq} → ${aq}.`;
      return `${actor} confirmed ${aq ?? qty ?? "the"} ${item ?? "item"} count${point ? ` at ${point}` : ""}.`;
    }
    case "NEED_UPDATED": {
      const bq = num(before?.qtyNeeded);
      const aq = num(after?.qtyNeeded);
      if (aq !== null) return `${shelter ? `${shelter}` : "A shelter"} need updated to ${aq} ${item ?? "items"}${bq !== null ? ` (was ${bq})` : ""}.`;
      return `${shelter ? `${shelter}` : "A shelter"} updated a need${item ? ` for ${item}` : ""}.`;
    }
    case "OFFER_CREATED":
      return `System offered ${qty ?? "a"} ${item ?? "item"} bundle${shelter ? ` for ${shelter}` : ""}.`;
    case "OFFER_ACCEPTED":
      return `${actor} accepted an offer${qty ? ` for ${qty}` : ""} ${item ?? "items"}${shelter ? ` for ${shelter}` : ""}.`;
    case "OFFER_DECLINED":
      return `${actor} declined an offer${item ? ` for ${item}` : ""}.`;
    case "OFFER_EXPIRED":
      return `Offer expired${qty ? `, ${qty}` : ""} ${item ?? "items"} released back to available stock.`;
    case "HOLD_EXPIRED":
      return `Hold expired${qty ? `, ${qty}` : ""} ${item ?? "items"} released back to available stock.`;
    case "HOLD_RELEASE_FAILED":
      return `System could not release a hold automatically${item ? ` for ${item}` : ""}; manual review needed.`;
    case "ALLOCATION_CREATED":
      return `${actor} claimed ${qty ?? "a"} ${item ?? "item"} bundle${shelter ? ` for ${shelter}` : ""}.`;
    case "ALLOCATION_PICKED_UP":
      return `${actor} picked up ${qty ?? "a"} ${item ?? "item"} bundle${point ? ` from ${point}` : ""}.`;
    case "ALLOCATION_DELIVERED":
      return `${actor} delivered ${qty ?? "a"} ${item ?? "item"} bundle${shelter ? ` to ${shelter}` : ""}.`;
    case "ALLOCATION_REROUTED":
      return `Allocation rerouted${qty ? ` (${qty} ${item ?? "items"})` : ""}${shelter ? ` toward ${shelter}` : ""}.`;
    case "ALLOCATION_RETURNED":
      return `${actor} returned ${qty ?? "surplus"} ${item ?? "items"} to the hub.`;
    case "REROUTE_DECISION_CREATED":
      return `Reroute needed${qty ? ` for ${qty} surplus ${item ?? "items"}` : ""}. Driver was asked to choose.`;
    case "REROUTE_DECISION_DECIDED":
      return `${actor} chose a reroute option${qty ? ` for ${qty} ${item ?? "items"}` : ""}.`;
    case "REROUTE_EXECUTED":
      return `Reroute executed${qty ? ` for ${qty} ${item ?? "items"}` : ""}.`;
    case "DECISION_TIMEOUT_DEFAULT":
      return `Reroute decision timed out; the recommended default was applied.`;
    case "MANUAL_REROUTE":
      return `${actor} recorded a manual reroute${qty ? ` for ${qty} ${item ?? "items"}` : ""}.`;
    case "CONFLICT_PREVENTED":
      return `Conflict prevented: two actions hit the same stock at once. The ledger kept counts safe.`;
    case "COLD_NIGHT_ON":
      return `Cold-night mode turned on${shelter ? ` for ${shelter}` : ""}.`;
    case "COLD_NIGHT_OFF":
      return `Cold-night mode turned off${shelter ? ` for ${shelter}` : ""}.`;
    case "RECOUNT_REQUESTED":
      return `Recount requested${point ? ` at ${point}` : ""}${item ? ` for ${item}` : ""}.`;
    case "AUTO_RELEASED":
      return `System released ${qty ?? "reserved"} ${item ?? "items"} back to available stock.`;
    case "OFFER_RANKED":
      return `System ranked offers${shelter ? ` for ${shelter}` : ""}.`;
    case "PARSE_REQUEST":
      return `Shelter request was parsed into structured needs.`;
    default:
      return `${event.type.replace(/_/g, " ").toLowerCase()} (${actor}).`;
  }
}

export function isEventToday(ts: number, now = Date.now()): boolean {
  const d = new Date(ts);
  const n = new Date(now);
  return d.getFullYear() === n.getFullYear() && d.getMonth() === n.getMonth() && d.getDate() === n.getDate();
}

export function shortId(value: string): string {
  if (value.length <= 14) return value;
  return `${value.slice(0, 8)}…${value.slice(-4)}`;
}
