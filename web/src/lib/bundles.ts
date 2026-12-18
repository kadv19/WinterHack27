import type { Bundle, BundleStatus, ItemType, Size } from "@shared/contract";
import { FRESHNESS_AMBER_MAX_MS } from "@shared/scoring-constants";

export const BUNDLE_STATUS_ORDER: BundleStatus[] = [
  "HELD",
  "AVAILABLE",
  "CLAIMED",
  "IN_TRANSIT",
  "DELIVERED",
];

export function groupBundlesByStatus(bundles: Bundle[]): Array<{ status: BundleStatus; items: Bundle[] }> {
  const map = new Map<BundleStatus, Bundle[]>();
  for (const b of bundles) {
    const arr = map.get(b.status) ?? [];
    arr.push(b);
    map.set(b.status, arr);
  }
  return BUNDLE_STATUS_ORDER
    .map((status) => ({ status, items: (map.get(status) ?? []).sort((a, b) => a.lastConfirmedAt - b.lastConfirmedAt) }))
    .filter((g) => g.items.length > 0);
}

export function isStaleBundle(bundle: Bundle, nowMs = Date.now()): boolean {
  return Math.max(0, nowMs - bundle.lastConfirmedAt) > FRESHNESS_AMBER_MAX_MS;
}

export function itemTypeIcon(itemType: ItemType): string {
  return itemType === "blanket" ? "🛏️" : "🧥";
}

export function itemTypeLabel(itemType: ItemType): string {
  return itemType === "blanket" ? "Blanket" : "Jacket";
}

export function sizeLabel(size: Size): string {
  switch (size) {
    case "child":
      return "Child";
    case "adult":
      return "Adult";
    case "xl":
      return "XL";
    case "one-size":
      return "One size";
  }
}
