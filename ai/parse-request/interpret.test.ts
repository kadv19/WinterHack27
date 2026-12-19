import { describe, expect, it } from "vitest";
import { interpretModelOutput } from "./interpret";

describe("interpretModelOutput", () => {
  it("accepts a valid structured model result", () => {
    const out = interpretModelOutput(
      {
        toolUseFound: true,
        toolInput: {
          items: [{ itemType: "blanket", size: "child", qty: 30, deadlineHours: 6 }],
          confidence: 0.92,
          assumptions: ["I assumed about 1 blanket per person."],
        },
      },
      "en-IN",
    );
    expect(out.valid).toBe(true);
    expect(out.response.status).toBe("ok");
    expect(out.response.parsed.items).toEqual([
      { itemType: "blanket", size: "child", qty: 30, deadlineHours: 6 },
    ]);
    expect(out.response.parsed.confidence).toBe(0.92);
    expect(out.response.assumptions).toEqual(["I assumed about 1 blanket per person."]);
  });

  it("clamps quantities to 1..500 and deadline hours to 1..720", () => {
    const out = interpretModelOutput(
      {
        toolUseFound: true,
        toolInput: {
          items: [
            { itemType: "blanket", size: "adult", qty: 0, deadlineHours: 0 },
            { itemType: "jacket", size: "xl", qty: 9000, deadlineHours: 9000 },
          ],
          confidence: 1.4,
          assumptions: [],
        },
      },
      "en-IN",
    );
    expect(out.response.parsed.items).toContainEqual({
      itemType: "blanket",
      size: "adult",
      qty: 1,
      deadlineHours: 1,
    });
    expect(out.response.parsed.items).toContainEqual({
      itemType: "jacket",
      size: "xl",
      qty: 500,
      deadlineHours: 720,
    });
    expect(out.response.parsed.confidence).toBe(1);
  });

  it("returns needs_confirmation fallback for invalid JSON text", () => {
    const out = interpretModelOutput(
      { toolUseFound: false, rawText: "sorry, here is not json" },
      "en-IN",
    );
    expect(out.valid).toBe(false);
    expect(out.response.status).toBe("needs_confirmation");
    expect(out.response.parsed.confidence).toBe(0);
    expect(out.response.parsed.items).toEqual([
      { itemType: "blanket", size: "adult", qty: 1, deadlineHours: 24 },
    ]);
    expect(out.response.assumptions.length).toBeGreaterThan(0);
    expect(out.rawForLog.validJson).toBe(false);
  });

  it("never allows an arbitrary item type from the model", () => {
    const out = interpretModelOutput(
      {
        toolUseFound: true,
        toolInput: {
          items: [{ itemType: "tent", size: "adult", qty: 5, deadlineHours: 4 }],
          confidence: 0.99,
          assumptions: [],
        },
      },
      "en-IN",
    );
    expect(out.valid).toBe(false);
    expect(out.response.status).toBe("needs_confirmation");
    expect(JSON.stringify(out.response)).not.toContain("tent");
  });

  it("flags low confidence but preserves parsed items", () => {
    const out = interpretModelOutput(
      {
        toolUseFound: true,
        toolInput: {
          items: [{ itemType: "blanket", size: "adult", qty: 10, deadlineHours: 12 }],
          confidence: 0.4,
          assumptions: ["Size assumed adult."],
        },
      },
      "en-IN",
    );
    expect(out.response.status).toBe("needs_confirmation");
    expect(out.response.parsed.items[0]?.qty).toBe(10);
    expect(out.response.assumptions.join(" ")).toMatch(/low confidence/i);
  });

  it("handles Hinglish assumptions", () => {
    const out = interpretModelOutput(
      {
        toolUseFound: true,
        toolInput: {
          items: [
            { itemType: "blanket", size: "child", qty: 20, deadlineHours: 6 },
            { itemType: "jacket", size: "child", qty: 20, deadlineHours: 6 },
          ],
          confidence: 0.84,
          assumptions: [
            "Bachchon ke liye 1 blanket aur 1 jacket per bachcha maana.",
            "Aaj raat deadline 6 ghante maani.",
          ],
        },
      },
      "hi-IN",
    );
    expect(out.response.status).toBe("ok");
    expect(out.response.locale).toBe("hi-IN");
    expect(out.response.parsed.items).toHaveLength(2);
    expect(out.response.assumptions[0]).toMatch(/Bachchon/);
  });

  it("merges duplicate item keys and keeps the earliest deadline", () => {
    const out = interpretModelOutput(
      {
        toolUseFound: true,
        toolInput: {
          items: [
            { itemType: "blanket", size: "adult", qty: 10, deadlineHours: 12 },
            { itemType: "blanket", size: "adult", qty: 5, deadlineHours: 6 },
          ],
          confidence: 0.9,
          assumptions: [],
        },
      },
      "en-IN",
    );
    expect(out.response.parsed.items).toEqual([
      { itemType: "blanket", size: "adult", qty: 15, deadlineHours: 6 },
    ]);
  });

  it("returns a safe fallback when the model call failed", () => {
    const out = interpretModelOutput(null, "en-IN", { callFailed: true });
    expect(out.response.status).toBe("needs_confirmation");
    expect(out.response.parsed.confidence).toBe(0);
    expect(out.response.assumptions[0]).toMatch(/could not be reached/i);
  });
});
