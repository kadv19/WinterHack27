import {
  ITEM_TYPES,
  SIZES,
  itemKey,
  type ItemType,
  type ParsedRequestItem,
  type Size,
} from "@shared/contract";

export const MIN_QTY = 1;
export const MAX_QTY = 500;
export const MIN_DEADLINE_HOURS = 1;
export const MAX_DEADLINE_HOURS = 720;
export const VOICE_PLACEHOLDER_TEXT = "(voice note)";

export const ITEM_TYPE_OPTIONS: readonly ItemType[] = ITEM_TYPES;
export const SIZE_OPTIONS: readonly Size[] = SIZES;

export function clampQty(value: number, fallback = 1): number {
  if (!Number.isFinite(value)) return fallback;
  return Math.min(MAX_QTY, Math.max(MIN_QTY, Math.round(value)));
}

export function clampDeadlineHours(value: number, fallback = 12): number {
  if (!Number.isFinite(value)) return fallback;
  return Math.min(MAX_DEADLINE_HOURS, Math.max(MIN_DEADLINE_HOURS, value));
}

export function deadlineFromHours(hours: number, nowMs = Date.now()): number {
  return nowMs + Math.round(clampDeadlineHours(hours) * 3_600_000);
}

/**
 * Merge duplicate item keys before submitting PUT /needs (one call per itemKey).
 * Quantities are summed and capped at 500; the earliest deadline wins.
 */
export function mergeItemsForSubmit(items: readonly ParsedRequestItem[]): ParsedRequestItem[] {
  const merged = new Map<string, ParsedRequestItem>();
  for (const item of items) {
    const qty = clampQty(item.qty);
    const deadlineHours = clampDeadlineHours(item.deadlineHours);
    const key = itemKey(item.itemType, item.size);
    const existing = merged.get(key);
    if (existing) {
      existing.qty = clampQty(existing.qty + qty);
      existing.deadlineHours = Math.min(existing.deadlineHours, deadlineHours);
    } else {
      merged.set(key, {
        itemType: item.itemType,
        size: item.size,
        qty,
        deadlineHours,
      });
    }
  }
  return [...merged.values()];
}

export function itemKeyFor(item: ParsedRequestItem): string {
  return itemKey(item.itemType, item.size);
}

export function formatDeadlineHours(hours: number): string {
  const rounded = Math.round(hours * 10) / 10;
  if (rounded < 24) return `in ${rounded}h`;
  const days = Math.round((rounded / 24) * 10) / 10;
  return `in ${days}d`;
}
