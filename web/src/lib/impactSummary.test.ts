import { describe, expect, it } from "vitest";
import { impactHasActivity, impactSummary } from "./impactSummary";

describe("impact summary helpers", () => {
  it("prefers the provided summary from the API", () => {
    expect(
      impactSummary({
        itemsDelivered: 40,
        sheltersServed: 3,
        conflictsPrevented: 2,
        reroutesHandled: 1,
        holdsExpired: 4,
        summary: "Fewer wasted trips, faster cold-night coverage.",
        summarySource: "bedrock",
      }),
    ).toBe("Fewer wasted trips, faster cold-night coverage.");
  });

  it("builds a plain-language summary without a provided one", () => {
    const text = impactSummary({
      itemsDelivered: 40,
      sheltersServed: 1,
      conflictsPrevented: 2,
      reroutesHandled: 1,
      holdsExpired: 0,
      summary: "",
      summarySource: "template",
    });
    expect(text).toContain("40 items delivered to 1 shelter.");
    expect(text).toContain("2 double-claims prevented");
    expect(text).toContain("1 reroute handled");
  });

  it("explains the zero state and detects activity", () => {
    const empty = {
      itemsDelivered: 0,
      sheltersServed: 0,
      conflictsPrevented: 0,
      reroutesHandled: 0,
      holdsExpired: 0,
      summary: "",
      summarySource: "template" as const,
    };
    expect(impactSummary(empty)).toMatch(/no deliveries recorded yet/i);
    expect(impactHasActivity(empty)).toBe(false);
    expect(impactHasActivity({ ...empty, reroutesHandled: 1 })).toBe(true);
  });
});
