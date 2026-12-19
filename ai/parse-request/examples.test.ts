import { describe, expect, it } from "vitest";
import { runExamples } from "./examples";

describe("quick request examples", () => {
  it("produces English, Hinglish and vague example responses with assumptions", async () => {
    const [english, hinglish, vague] = await runExamples();
    expect(english?.response.status).toBe("ok");
    expect(english?.response.parsed.items).toHaveLength(2);
    expect(english?.response.assumptions.length).toBeGreaterThan(0);

    expect(hinglish?.response.status).toBe("ok");
    expect(hinglish?.response.locale).toBe("hi-IN");
    expect(hinglish?.response.parsed.items[0]).toMatchObject({
      itemType: "blanket",
      size: "child",
      qty: 20,
    });
    expect(hinglish?.response.assumptions[0]).toMatch(/Bachchon/);

    expect(vague?.response.status).toBe("needs_confirmation");
    expect(vague?.response.parsed.confidence).toBeLessThan(0.6);
    expect(vague?.response.assumptions.join(" ")).toMatch(/low confidence/i);
  });
});
