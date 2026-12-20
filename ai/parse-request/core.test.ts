import { describe, expect, it } from "vitest";
import type { ConverseCommand, ConverseCommandOutput } from "@aws-sdk/client-bedrock-runtime";
import type { Locale, ParsedRequest } from "../../shared/contract";
import { createBedrockParser } from "./bedrock";
import { parseRequestCore, VOICE_PLACEHOLDER_TEXT, type ParseCoreDeps } from "./core";
import type { ModelResult } from "./interpret";
import type { ParseRecordInput, ParseStore } from "./store";
import { TranscribeFailedError } from "./transcribe";

class MemoryStore implements ParseStore {
  readonly results = new Map<string, unknown>();
  readonly records: ParseRecordInput[] = [];

  async findIdempotent(key: string): Promise<unknown | null> {
    return this.results.get(key) ?? null;
  }

  async record(input: ParseRecordInput) {
    if (this.results.has(input.idempotencyKey)) {
      return { existing: this.results.get(input.idempotencyKey) };
    }
    this.results.set(input.idempotencyKey, input.response);
    this.records.push(input);
    return {};
  }
}

function fakeBedrock(input: unknown): {
  parseWithBedrock: (text: string, locale: Locale) => Promise<ModelResult>;
  calls: Array<{ text: string; locale: Locale }>;
} {
  const calls: Array<{ text: string; locale: Locale }> = [];
  return {
    calls,
    parseWithBedrock: async (text, locale) => {
      calls.push({ text, locale });
      return {
        toolUseFound: true,
        toolInput: input,
        rawText: undefined,
      };
    },
  };
}

function baseDeps(overrides: Partial<ParseCoreDeps> = {}): ParseCoreDeps {
  const store = new MemoryStore();
  const fake = fakeBedrock({
    items: [{ itemType: "blanket", size: "adult", qty: 15, deadlineHours: 12 }],
    confidence: 0.9,
    assumptions: ["I assumed 1 blanket per person."],
  });
  return {
    parserMode: "bedrock",
    parseWithBedrock: fake.parseWithBedrock,
    transcribe: async () => "transcribed text",
    store,
    now: () => 1_735_689_600_000,
    ...overrides,
  };
}

function baseInput(overrides: Partial<Parameters<typeof parseRequestCore>[0]> = {}) {
  return {
    text: "15 adults need blankets by tomorrow",
    locale: "en-IN" as const,
    actor: "user:test-user",
    idempotencyKey: "idem-1",
    ...overrides,
  };
}

describe("parseRequestCore", () => {
  it("returns a parsed request and logs PARSE_REQUEST without raw text or audio", async () => {
    const deps = baseDeps();
    const response = await parseRequestCore(
      baseInput({
        text: "Call Ravi at 9876543210, 15 adults need blankets by tomorrow",
      }),
      deps,
    );

    expect(response.status).toBe("ok");
    expect(response.parsed.items).toHaveLength(1);

    const store = deps.store as MemoryStore;
    expect(store.records).toHaveLength(1);
    const logged = JSON.stringify(store.records[0]);
    expect(logged).not.toContain("9876543210");
    expect(logged).not.toContain("Call Ravi");
    expect(store.records[0]?.parser).toBe("bedrock");
    expect(store.records[0]?.rawModelOutput).toMatchObject({
      confidence: 0.9,
      assumptions: ["I assumed 1 blanket per person."],
    });
  });

  it("returns needs_confirmation for invalid JSON output and never throws", async () => {
    const store = new MemoryStore();
    const badClient = {
      async send(): Promise<ConverseCommandOutput> {
        return {
          $metadata: {},
          output: { message: { role: "assistant", content: [{ text: "{not-valid-json" }] } },
        } as unknown as ConverseCommandOutput;
      },
    };
    const deps = baseDeps({
      parseWithBedrock: createBedrockParser({
        region: "us-east-1",
        modelId: "test-model",
        client: badClient,
      }),
      store,
    });

    const response = await parseRequestCore(baseInput(), deps);
    expect(response.status).toBe("needs_confirmation");
    expect(response.parser).toBeUndefined();
    expect(response.parsed.confidence).toBe(0);
    expect(response.parsed.items[0]).toEqual({
      itemType: "blanket",
      size: "adult",
      qty: 1,
      deadlineHours: 24,
    });
    expect(store.records).toHaveLength(1);
    expect(store.records[0]?.parser).toBe("none");
  });

  it("returns needs_confirmation for low confidence", async () => {
    const deps = baseDeps({
      parseWithBedrock: fakeBedrock({
        items: [{ itemType: "blanket", size: "adult", qty: 10, deadlineHours: 24 }],
        confidence: 0.3,
        assumptions: ["Quantity was vague."],
      }).parseWithBedrock,
    });
    const response = await parseRequestCore(baseInput({ text: "some blankets maybe" }), deps);
    expect(response.status).toBe("needs_confirmation");
    expect(response.assumptions.join(" ")).toMatch(/low confidence/i);
  });

  it("parses Hinglish input through the mocked Bedrock tool response", async () => {
    const deps = baseDeps({
      parseWithBedrock: fakeBedrock({
        items: [{ itemType: "blanket", size: "child", qty: 20, deadlineHours: 6 }],
        confidence: 0.88,
        assumptions: [
          "Bachchon ke liye 1 blanket per bachcha maana.",
          "Aaj raat ke liye 6 ghante deadline maani.",
        ],
      }).parseWithBedrock,
    });
    const response = await parseRequestCore(
      baseInput({
        text: "Aaj raat 20 bachche aa rahe hain, kambal khatam ho gaye hain",
        locale: "hi-IN",
      }),
      deps,
    );
    expect(response.status).toBe("ok");
    expect(response.locale).toBe("hi-IN");
    expect(response.parser).toBe("bedrock");
    expect(response.parsed.items[0]).toEqual({
      itemType: "blanket",
      size: "child",
      qty: 20,
      deadlineHours: 6,
    });
    expect(response.assumptions[0]).toMatch(/Bachchon/);
  });

  it("replays the stored response for a duplicate idempotency key", async () => {
    const store = new MemoryStore();
    const fake = fakeBedrock({
      items: [{ itemType: "jacket", size: "adult", qty: 5, deadlineHours: 12 }],
      confidence: 0.9,
      assumptions: [],
    });
    const deps = baseDeps({ store, parseWithBedrock: fake.parseWithBedrock });
    const first = await parseRequestCore(baseInput(), deps);
    const second = await parseRequestCore(baseInput(), deps);
    expect(second).toEqual(first);
    expect(fake.calls).toHaveLength(1);
  });

  it("returns a confirmation fallback when Bedrock throws", async () => {
    const deps = baseDeps({
      parseWithBedrock: async () => {
        throw new Error("ThrottlingException");
      },
    });
    const response = await parseRequestCore(baseInput(), deps);
    expect(response.status).toBe("needs_confirmation");
    expect(response.parser).toBeUndefined();
    expect(response.parsed.confidence).toBe(0);
    expect(response.assumptions[0]).toMatch(/could not be reached/i);
  });

  it("uses transcription for voice notes", async () => {
    const fake = fakeBedrock({
      items: [{ itemType: "blanket", size: "adult", qty: 12, deadlineHours: 6 }],
      confidence: 0.9,
      assumptions: ["I assumed 1 blanket per person."],
    });
    let transcribedLocale: Locale | undefined;
    const deps = baseDeps({
      parseWithBedrock: fake.parseWithBedrock,
      transcribe: async (_audio, locale) => {
        transcribedLocale = locale;
        return "12 adults need blankets tonight";
      },
    });
    const response = await parseRequestCore(
      baseInput({
        text: VOICE_PLACEHOLDER_TEXT,
        audioBase64: "UklGRg==",
        locale: "en-IN",
      }),
      deps,
    );
    expect(response.status).toBe("ok");
    expect(transcribedLocale).toBe("en-IN");
    expect(fake.calls[0]?.text).toBe("12 adults need blankets tonight");
  });

  it("asks the user to type when voice transcription fails and no typed text exists", async () => {
    const deps = baseDeps({
      transcribe: async () => {
        throw new TranscribeFailedError("timed out");
      },
    });
    await expect(
      parseRequestCore(
        baseInput({ text: VOICE_PLACEHOLDER_TEXT, audioBase64: "UklGRg==" }),
        deps,
      ),
    ).rejects.toBeInstanceOf(TranscribeFailedError);
  });

  it("falls back to typed text when transcription fails alongside real typed text", async () => {
    const fake = fakeBedrock({
      items: [{ itemType: "blanket", size: "adult", qty: 8, deadlineHours: 12 }],
      confidence: 0.9,
      assumptions: [],
    });
    const deps = baseDeps({
      parseWithBedrock: fake.parseWithBedrock,
      transcribe: async () => {
        throw new TranscribeFailedError("timed out");
      },
    });
    const response = await parseRequestCore(
      baseInput({
        text: "8 adults need blankets by morning",
        audioBase64: "UklGRg==",
      }),
      deps,
    );
    expect(response.status).toBe("ok");
    expect(fake.calls[0]?.text).toBe("8 adults need blankets by morning");
  });

  it("still returns parsed output when event logging fails", async () => {
    const failingStore: ParseStore = {
      findIdempotent: async () => null,
      record: async () => {
        throw new Error("DynamoDB unavailable");
      },
    };
    const deps = baseDeps({ store: failingStore });
    const response = await parseRequestCore(baseInput(), deps);
    expect(response.status).toBe("ok");
  });
});

describe("parser modes", () => {
  it("defaults to rules mode and never calls Bedrock", async () => {
    const fake = fakeBedrock({
      items: [{ itemType: "jacket", size: "adult", qty: 99, deadlineHours: 12 }],
      confidence: 0.99,
      assumptions: [],
    });
    const deps = baseDeps({
      parserMode: undefined,
      parseWithBedrock: fake.parseWithBedrock,
    });
    const response = await parseRequestCore(baseInput({ text: "10 blankets" }), deps);

    expect(fake.calls).toHaveLength(0);
    expect(response.parser).toBe("rules");
    expect(response.parsed.items[0]).toMatchObject({
      itemType: "blanket",
      size: "adult",
      qty: 10,
    });
    expect((deps.store as MemoryStore).records[0]?.parser).toBe("rules");
  });

  it("rules mode ignores a configured Bedrock parser", async () => {
    const fake = fakeBedrock({
      items: [{ itemType: "jacket", size: "adult", qty: 99, deadlineHours: 12 }],
      confidence: 0.99,
      assumptions: [],
    });
    const deps = baseDeps({ parserMode: "rules", parseWithBedrock: fake.parseWithBedrock });
    const response = await parseRequestCore(baseInput({ text: "10 blankets" }), deps);

    expect(fake.calls).toHaveLength(0);
    expect(response.parser).toBe("rules");
    expect(response.assumptions[0]).toBe("Parsed with simple rules, please confirm.");
  });

  it("bedrock mode tags successful parses as bedrock", async () => {
    const deps = baseDeps();
    const response = await parseRequestCore(baseInput({ text: "10 blankets" }), deps);

    expect(response.parser).toBe("bedrock");
    expect(response.parsed.items[0]).toMatchObject({ qty: 15 });
    expect((deps.store as MemoryStore).records[0]?.parser).toBe("bedrock");
  });

  it("auto mode uses Bedrock when the model output is valid", async () => {
    const fake = fakeBedrock({
      items: [{ itemType: "jacket", size: "xl", qty: 7, deadlineHours: 5 }],
      confidence: 0.92,
      assumptions: ["Model assumption."],
    });
    const deps = baseDeps({ parserMode: "auto", parseWithBedrock: fake.parseWithBedrock });
    const response = await parseRequestCore(baseInput({ text: "10 blankets" }), deps);

    expect(fake.calls).toHaveLength(1);
    expect(response.parser).toBe("bedrock");
    expect(response.parsed.items[0]).toMatchObject({
      itemType: "jacket",
      size: "xl",
      qty: 7,
      deadlineHours: 5,
    });
  });

  it.each([
    { label: "ValidationException", error: new Error("ValidationException") },
    { label: "AccessDeniedException", error: new Error("AccessDeniedException") },
    { label: "ThrottlingException", error: new Error("ThrottlingException") },
    { label: "timeout", error: new Error("Request timed out") },
  ])("auto mode falls back to rules on $label", async ({ error }) => {
    const deps = baseDeps({
      parserMode: "auto",
      parseWithBedrock: async () => {
        throw error;
      },
    });
    const response = await parseRequestCore(baseInput({ text: "10 blankets" }), deps);

    expect(response.parser).toBe("rules");
    expect(response.status).toBe("ok");
    expect(response.parsed.items[0]).toMatchObject({
      itemType: "blanket",
      size: "adult",
      qty: 10,
    });
    expect((deps.store as MemoryStore).records[0]?.parser).toBe("rules");
    expect((deps.store as MemoryStore).records[0]?.rawModelOutput).toMatchObject({
      fallbackFromBedrock: true,
    });
  });

  it("auto mode falls back to rules when Bedrock returns invalid schema output", async () => {
    const fake = fakeBedrock({ items: [], confidence: 0.9, assumptions: [] });
    const deps = baseDeps({ parserMode: "auto", parseWithBedrock: fake.parseWithBedrock });
    const response = await parseRequestCore(baseInput({ text: "10 blankets" }), deps);

    expect(fake.calls).toHaveLength(1);
    expect(response.parser).toBe("rules");
    expect(response.parsed.items[0]).toMatchObject({ itemType: "blanket", qty: 10 });
  });

  it("auto mode falls back to rules when no Bedrock parser is configured", async () => {
    const deps = baseDeps({ parserMode: "auto", parseWithBedrock: undefined });
    const response = await parseRequestCore(baseInput({ text: "10 blankets" }), deps);

    expect(response.parser).toBe("rules");
    expect(response.parsed.items[0]).toMatchObject({ itemType: "blanket", qty: 10 });
  });

  it("rules mode still parses voice-note transcripts", async () => {
    const fake = fakeBedrock({
      items: [{ itemType: "jacket", size: "adult", qty: 99, deadlineHours: 12 }],
      confidence: 0.99,
      assumptions: [],
    });
    const deps = baseDeps({
      parserMode: "rules",
      parseWithBedrock: fake.parseWithBedrock,
      transcribe: async () => "12 adults need blankets tonight",
    });
    const response = await parseRequestCore(
      baseInput({
        text: VOICE_PLACEHOLDER_TEXT,
        audioBase64: "UklGRg==",
      }),
      deps,
    );

    expect(fake.calls).toHaveLength(0);
    expect(response.parser).toBe("rules");
    expect(response.parsed.items[0]).toMatchObject({
      itemType: "blanket",
      size: "adult",
      qty: 12,
    });
  });

  it("passes the configured timezone to the rules parser", async () => {
    const deps = baseDeps({
      parserMode: "rules",
      now: () => 1_735_732_800_000,
      timeZone: "Asia/Kolkata",
    });
    const response = await parseRequestCore(baseInput({ text: "10 blankets aaj raat" }), deps);
    expect(response.parsed.items[0]?.deadlineHours).toBe(12.5);
  });
});

// Keep unused import check happy for type-only usage above.
export type _ParsedRequest = ParsedRequest;
export type _ConverseCommand = ConverseCommand;
