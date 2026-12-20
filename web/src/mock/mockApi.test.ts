import { describe, expect, it } from "vitest";
import {
  ForecastResponseSchema,
  ParsedRequestSchema,
} from "@shared/contract";
import { mockRequest } from "./mockApi";

describe("mock mode quick request + forecast", () => {
  it("parses English requests and returns schema-valid output", async () => {
    const raw = await mockRequest("parseRequest", {
      body: { text: "30 people arriving tonight, mostly kids, no blankets left", locale: "en-IN" },
      idempotencyKey: "mock-parse-1",
      mock: { latencyMs: 0 },
    });
    const parsed = ParsedRequestSchema.parse(raw);
    expect(parsed.parser).toBe("rules");
    expect(parsed.status).toBe("ok");
    expect(parsed.parsed.items[0]).toMatchObject({
      itemType: "blanket",
      size: "child",
      qty: 30,
      deadlineHours: 6,
    });
    expect(parsed.parsed.items.some((item) => item.itemType === "jacket")).toBe(true);
    expect(parsed.assumptions.join(" ")).toMatch(/1 blanket per child/i);
  });

  it("handles Hinglish and vague mock input", async () => {
    const hinglish = ParsedRequestSchema.parse(
      await mockRequest("parseRequest", {
        body: {
          text: "Aaj raat 20 bachche aa rahe hain, kambal chahiye",
          locale: "hi-IN",
        },
        idempotencyKey: "mock-parse-2",
        mock: { latencyMs: 0 },
      }),
    );
    expect(hinglish.status).toBe("ok");
    expect(hinglish.locale).toBe("hi-IN");
    expect(hinglish.parsed.items[0]).toMatchObject({
      itemType: "blanket",
      size: "child",
      qty: 20,
      deadlineHours: 6,
    });

    const vague = ParsedRequestSchema.parse(
      await mockRequest("parseRequest", {
        body: { text: "We need some blankets soon, maybe for a few families", locale: "en-IN" },
        idempotencyKey: "mock-parse-3",
        mock: { latencyMs: 0 },
      }),
    );
    expect(vague.status).toBe("needs_confirmation");
    expect(vague.parsed.confidence).toBeLessThan(0.6);
  });

  it("returns schema-valid forecast items for the forecast panel", async () => {
    const raw = await mockRequest("getForecast", {
      query: {},
      mock: { latencyMs: 0 },
    });
    const forecast = ForecastResponseSchema.parse(raw);
    expect(forecast.length).toBeGreaterThan(0);
    expect(forecast[0]?.why).toBeTruthy();
    expect(forecast[0]?.simulated).toBe(true);
  });
});
