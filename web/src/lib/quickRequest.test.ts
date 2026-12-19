import { describe, expect, it } from "vitest";
import {
  clampDeadlineHours,
  clampQty,
  deadlineFromHours,
  mergeItemsForSubmit,
} from "./quickRequest";

describe("quickRequest helpers", () => {
  it("clamps quantities to 1..500 and deadline hours to 1..720", () => {
    expect(clampQty(0)).toBe(1);
    expect(clampQty(-5)).toBe(1);
    expect(clampQty(9999)).toBe(500);
    expect(clampQty(12.6)).toBe(13);
    expect(clampDeadlineHours(0)).toBe(1);
    expect(clampDeadlineHours(9999)).toBe(720);
  });

  it("merges duplicate item keys, sums qty capped at 500 and keeps earliest deadline", () => {
    const merged = mergeItemsForSubmit([
      { itemType: "blanket", size: "child", qty: 400, deadlineHours: 12 },
      { itemType: "blanket", size: "child", qty: 300, deadlineHours: 6 },
      { itemType: "jacket", size: "adult", qty: 2, deadlineHours: 24 },
    ]);
    expect(merged).toEqual([
      { itemType: "blanket", size: "child", qty: 500, deadlineHours: 6 },
      { itemType: "jacket", size: "adult", qty: 2, deadlineHours: 24 },
    ]);
  });

  it("converts deadline hours to epoch ms", () => {
    expect(deadlineFromHours(6, 1_000_000)).toBe(1_000_000 + 6 * 3_600_000);
  });
});
