import { describe, expect, it } from "vitest";
import {
  ParsedRequestSchema,
  type Locale,
  type ParsedRequestItem,
  type ParseStatus,
} from "../../shared/contract";
import {
  DEFAULT_TIMEZONE,
  parseRules,
  RULES_FIRST_ASSUMPTION,
} from "./rules";

const NOW = Date.UTC(2025, 0, 1, 12, 0, 0);

function item(
  itemType: ParsedRequestItem["itemType"],
  size: ParsedRequestItem["size"],
  qty: number,
  deadlineHours = 24,
): ParsedRequestItem {
  return { itemType, size, qty, deadlineHours };
}

const itemCases: ReadonlyArray<{
  readonly name: string;
  readonly text: string;
  readonly locale?: Locale;
  readonly expected: readonly ParsedRequestItem[];
}> = [
  {
    name: "English adult blankets with explicit quantity",
    text: "30 adult blankets",
    expected: [item("blanket", "adult", 30)],
  },
  {
    name: "English jackets default to adult size",
    text: "15 jackets",
    expected: [item("jacket", "adult", 15)],
  },
  {
    name: "XL size",
    text: "10 XL jackets",
    expected: [item("jacket", "xl", 10)],
  },
  {
    name: "one-size phrase",
    text: "5 one size blankets",
    expected: [item("blanket", "one-size", 5)],
  },
  {
    name: "free-size phrase",
    text: "20 free size blankets",
    expected: [item("blanket", "one-size", 20)],
  },
  {
    name: "child blankets imply child jackets",
    text: "20 child blankets",
    expected: [item("blanket", "child", 20), item("jacket", "child", 10)],
  },
  {
    name: "two child items with explicit quantities do not conflict",
    text: "30 child blankets and 15 child jackets",
    expected: [item("blanket", "child", 30), item("jacket", "child", 15)],
  },
  {
    name: "two adult items with explicit quantities do not conflict",
    text: "40 adult blankets and 15 adult jackets",
    expected: [item("blanket", "adult", 40), item("jacket", "adult", 15)],
  },
  {
    name: "people count derives blanket quantity",
    text: "blankets for 25 people",
    expected: [item("blanket", "adult", 25)],
  },
  {
    name: "required English example with shortage and children",
    text: "30 people arriving tonight, mostly kids, no blankets left",
    expected: [
      item("blanket", "child", 30, 12.5),
      item("jacket", "child", 15, 12.5),
    ],
  },
  {
    name: "adults need blankets tonight",
    text: "12 adults need blankets tonight",
    expected: [item("blanket", "adult", 12, 12.5)],
  },
  {
    name: "required Hinglish example with two items",
    text: "40 kambal aur 15 jacket chahiye aaj raat",
    locale: "hi-IN",
    expected: [
      item("blanket", "adult", 40, 12.5),
      item("jacket", "adult", 15, 12.5),
    ],
  },
  {
    name: "Hinglish children with shortage",
    text: "20 bachche aa rahe hain, kambal khatam ho gaye hain",
    locale: "hi-IN",
    expected: [item("blanket", "child", 20), item("jacket", "child", 10)],
  },
  {
    name: "Hinglish hours deadline",
    text: "10 kambal chahiye 2 ghante mein",
    locale: "hi-IN",
    expected: [item("blanket", "adult", 10, 2)],
  },
  {
    name: "dozen number word",
    text: "dozen blankets",
    expected: [item("blanket", "adult", 12)],
  },
  {
    name: "Hinglish number word",
    text: "paanch jacket",
    locale: "hi-IN",
    expected: [item("jacket", "adult", 5)],
  },
  {
    name: "required Devanagari people count",
    text: "20 लोग आ रहे हैं",
    locale: "hi-IN",
    expected: [item("blanket", "adult", 20)],
  },
  {
    name: "Devanagari people and blanket",
    text: "20 लोगों को कंबल चाहिए",
    locale: "hi-IN",
    expected: [item("blanket", "adult", 20)],
  },
  {
    name: "Devanagari digits",
    text: "१५ कंबल चाहिए",
    locale: "hi-IN",
    expected: [item("blanket", "adult", 15)],
  },
  {
    name: "Devanagari children imply child jackets",
    text: "10 बच्चों के लिए 10 कंबल",
    locale: "hi-IN",
    expected: [item("blanket", "child", 10), item("jacket", "child", 5)],
  },
  {
    name: "Devanagari jacket",
    text: "5 जैकेट चाहिए",
    locale: "hi-IN",
    expected: [item("jacket", "adult", 5)],
  },
  {
    name: "children noun implies child size and jackets",
    text: "20 kids need blankets",
    expected: [item("blanket", "child", 20), item("jacket", "child", 10)],
  },
  {
    name: "explicit blanket quantity with children",
    text: "20 children need 10 blankets",
    expected: [item("blanket", "child", 10), item("jacket", "child", 10)],
  },
  {
    name: "adult people count derives blankets",
    text: "15 adults need blankets",
    expected: [item("blanket", "adult", 15)],
  },
  {
    name: "people count without item defaults to blankets",
    text: "30 people need blankets",
    expected: [item("blanket", "adult", 30)],
  },
];

describe("rules parser: catalog, sizes and quantities", () => {
  it.each(itemCases)("$name", ({ text, locale, expected }) => {
    const response = parseRules(text, locale ?? "en-IN", NOW);
    expect(response.status).toBe("ok");
    expect(response.parser).toBe("rules");
    expect(response.parsed.items).toEqual(expected);
  });
});

const deadlineCases: ReadonlyArray<{
  readonly name: string;
  readonly text: string;
  readonly locale?: Locale;
  readonly deadlineHours: number;
}> = [
  { name: "hours phrase", text: "blankets needed in 6 hours", deadlineHours: 6 },
  { name: "for hours phrase", text: "blankets needed for 48 hours", deadlineHours: 48 },
  { name: "urgent", text: "urgent blankets", deadlineHours: 3 },
  { name: "right away", text: "blankets right away", deadlineHours: 3 },
  { name: "tomorrow", text: "blankets tomorrow", deadlineHours: 24 },
  { name: "today", text: "blankets today", deadlineHours: 12 },
  { name: "morning", text: "8 adults need blankets by morning", deadlineHours: 13.5 },
  { name: "tonight", text: "10 blankets tonight", deadlineHours: 12.5 },
  { name: "Hinglish tonight", text: "10 kambal aaj raat", locale: "hi-IN", deadlineHours: 12.5 },
  { name: "clamp high deadline", text: "blankets in 9999 hours", deadlineHours: 720 },
  { name: "clamp low deadline", text: "blankets in 0 hours", deadlineHours: 1 },
];

describe("rules parser: deadlines", () => {
  it.each(deadlineCases)("$name", ({ text, locale, deadlineHours }) => {
    const response = parseRules(text, locale ?? "en-IN", NOW);
    expect(response.parsed.items[0]?.deadlineHours).toBe(deadlineHours);
  });
});

const negationCases: ReadonlyArray<{
  readonly name: string;
  readonly text: string;
  readonly locale?: Locale;
  readonly expectedStatus: ParseStatus;
  readonly expected: readonly ParsedRequestItem[];
  readonly assumption?: RegExp;
}> = [
  {
    name: "Hindi post-negation excludes jackets",
    text: "5 jackets nahi chahiye",
    locale: "hi-IN",
    expectedStatus: "needs_confirmation",
    expected: [item("blanket", "adult", 1)],
    assumption: /placeholder/i,
  },
  {
    name: "Hindi post-negation excludes blankets",
    text: "kambal nahi chahiye",
    locale: "hi-IN",
    expectedStatus: "needs_confirmation",
    expected: [item("blanket", "adult", 1)],
    assumption: /placeholder/i,
  },
  {
    name: "English no-needed excludes blankets",
    text: "no blankets needed",
    expectedStatus: "needs_confirmation",
    expected: [item("blanket", "adult", 1)],
    assumption: /placeholder/i,
  },
  {
    name: "English don't-need excludes jackets",
    text: "we don't need jackets, 10 blankets",
    expectedStatus: "ok",
    expected: [item("blanket", "adult", 10)],
  },
  {
    name: "English do-not-need excludes jackets",
    text: "do not need jackets, 10 blankets",
    expectedStatus: "ok",
    expected: [item("blanket", "adult", 10)],
  },
  {
    name: "Hindi ki-zaroorat-nahi excludes jackets",
    text: "jackets ki zaroorat nahi, 10 blankets",
    locale: "hi-IN",
    expectedStatus: "ok",
    expected: [item("blanket", "adult", 10)],
  },
  {
    name: "only + no excludes jackets",
    text: "only 10 blankets, no jackets",
    expectedStatus: "ok",
    expected: [item("blanket", "adult", 10)],
  },
  {
    name: "bare no excludes jackets",
    text: "no jackets, 10 blankets",
    expectedStatus: "ok",
    expected: [item("blanket", "adult", 10)],
  },
];

describe("rules parser: negations", () => {
  it.each(negationCases)("$name", ({ text, locale, expectedStatus, expected, assumption }) => {
    const response = parseRules(text, locale ?? "en-IN", NOW);
    expect(response.status).toBe(expectedStatus);
    expect(response.parsed.items).toEqual(expected);
    if (assumption !== undefined) {
      expect(response.assumptions.join(" ")).toMatch(assumption);
    }
  });
});

const vagueCases: ReadonlyArray<{
  readonly name: string;
  readonly text: string;
  readonly expectedStatus: ParseStatus;
  readonly expected: readonly ParsedRequestItem[];
  readonly confidence?: number;
  readonly maxConfidence?: number;
  readonly assumption?: RegExp;
}> = [
  {
    name: "vague stuff is a placeholder",
    text: "we need stuff",
    expectedStatus: "needs_confirmation",
    expected: [item("blanket", "adult", 1)],
    confidence: 0.2,
    assumption: /placeholder/i,
  },
  {
    name: "ambiguous wording lowers confidence",
    text: "we need some blankets soon, maybe for a few families",
    expectedStatus: "needs_confirmation",
    expected: [item("blanket", "adult", 1)],
    maxConfidence: 0.6,
    assumption: /ambiguous/i,
  },
  {
    name: "required urgent example asks to confirm missing quantity",
    text: "need urgent blankets",
    expectedStatus: "needs_confirmation",
    expected: [item("blanket", "adult", 1, 3)],
    confidence: 0.5,
    assumption: /No quantity/i,
  },
  {
    name: "bare item asks to confirm missing quantity",
    text: "blankets",
    expectedStatus: "needs_confirmation",
    expected: [item("blanket", "adult", 1)],
    confidence: 0.5,
    assumption: /No quantity/i,
  },
  {
    name: "shortage without quantity asks to confirm",
    text: "no blankets left",
    expectedStatus: "needs_confirmation",
    expected: [item("blanket", "adult", 1)],
    confidence: 0.5,
    assumption: /No quantity/i,
  },
  {
    name: "conflicting quantities with and",
    text: "10 blankets and 20 blankets",
    expectedStatus: "needs_confirmation",
    expected: [item("blanket", "adult", 30)],
    maxConfidence: 0.4,
    assumption: /Conflicting quantities/i,
  },
  {
    name: "conflicting quantities with or",
    text: "10 blankets or 20 blankets",
    expectedStatus: "needs_confirmation",
    expected: [item("blanket", "adult", 30)],
    maxConfidence: 0.4,
    assumption: /Conflicting quantities/i,
  },
  {
    name: "clamps high quantity",
    text: "9999 blankets",
    expectedStatus: "ok",
    expected: [item("blanket", "adult", 500)],
  },
  {
    name: "clamps low quantity",
    text: "0 blankets",
    expectedStatus: "ok",
    expected: [item("blanket", "adult", 1)],
  },
  {
    name: "don't have is treated as shortage",
    text: "we don't have blankets",
    expectedStatus: "needs_confirmation",
    expected: [item("blanket", "adult", 1)],
    confidence: 0.5,
    assumption: /No quantity/i,
  },
];

describe("rules parser: vague, conflicts and clamping", () => {
  it.each(vagueCases)(
    "$name",
    ({ text, expectedStatus, expected, confidence, maxConfidence, assumption }) => {
      const response = parseRules(text, "en-IN", NOW);
      expect(response.status).toBe(expectedStatus);
      expect(response.parsed.items).toEqual(expected);
      if (confidence !== undefined) {
        expect(response.parsed.confidence).toBe(confidence);
      }
      if (maxConfidence !== undefined) {
        expect(response.parsed.confidence).toBeLessThanOrEqual(maxConfidence);
      }
      if (assumption !== undefined) {
        expect(response.assumptions.join(" ")).toMatch(assumption);
      }
    },
  );
});

describe("rules parser: determinism and safety", () => {
  it("returns identical output for identical inputs", () => {
    const first = parseRules("30 people arriving tonight, mostly kids", "en-IN", NOW);
    const second = parseRules("30 people arriving tonight, mostly kids", "en-IN", NOW);
    expect(second).toEqual(first);
  });

  it("uses Asia/Kolkata as the default timezone", () => {
    const withDefault = parseRules("10 kambal aaj raat", "hi-IN", NOW);
    const explicit = parseRules("10 kambal aaj raat", "hi-IN", NOW, DEFAULT_TIMEZONE);
    expect(withDefault).toEqual(explicit);
  });

  it("applies the configured timezone to relative deadlines", () => {
    const ist = parseRules("10 blankets aaj raat", "hi-IN", NOW, "Asia/Kolkata");
    const utc = parseRules("10 blankets aaj raat", "hi-IN", NOW, "UTC");
    expect(ist.parsed.items[0]?.deadlineHours).toBe(12.5);
    expect(utc.parsed.items[0]?.deadlineHours).toBe(18);
  });

  it("always starts assumptions with the rules-first confirmation", () => {
    for (const text of [
      "10 blankets",
      "we need stuff",
      "40 kambal aur 15 jacket chahiye",
    ]) {
      expect(parseRules(text, "en-IN", NOW).assumptions[0]).toBe(
        RULES_FIRST_ASSUMPTION,
      );
    }
  });

  it("always tags parser rules and echoes the locale", () => {
    for (const locale of ["en-IN", "hi-IN"] as const) {
      const response = parseRules("10 blankets", locale, NOW);
      expect(response.parser).toBe("rules");
      expect(response.locale).toBe(locale);
      expect(ParsedRequestSchema.parse(response)).toEqual(response);
    }
  });

  it.each([
    { name: "empty string", text: "" },
    { name: "whitespace", text: "   " },
    { name: "punctuation only", text: "!!! ??? ..." },
    { name: "emoji only", text: "🧣🧥" },
    { name: "very long text", text: "blankets ".repeat(500) },
  ])("never throws for $name", ({ text }) => {
    const response = parseRules(text, "en-IN", NOW);
    expect(response.parser).toBe("rules");
    expect(response.status).toBe("needs_confirmation");
    expect(response.assumptions[0]).toBe(RULES_FIRST_ASSUMPTION);
    expect(ParsedRequestSchema.parse(response)).toEqual(response);
  });

  it("never throws when text is not a string at runtime", () => {
    const response = parseRules(undefined as unknown as string, "en-IN", NOW);
    expect(response.parser).toBe("rules");
    expect(response.status).toBe("needs_confirmation");
    expect(response.assumptions[0]).toBe(RULES_FIRST_ASSUMPTION);
  });

  it.each([
    {
      label: "English",
      text: "30 people arriving tonight, mostly kids, no blankets left",
      locale: "en-IN" as const,
    },
    {
      label: "Hinglish",
      text: "40 kambal aur 15 jacket chahiye aaj raat",
      locale: "hi-IN" as const,
    },
    {
      label: "Devanagari",
      text: "20 लोग आ रहे हैं",
      locale: "hi-IN" as const,
    },
    {
      label: "urgent",
      text: "need urgent blankets",
      locale: "en-IN" as const,
    },
  ])("required example: $label validates against ParsedRequestSchema", ({ text, locale }) => {
    const response = parseRules(text, locale, NOW);
    expect(ParsedRequestSchema.parse(response)).toEqual(response);
    expect(response.parser).toBe("rules");
    expect(response.assumptions[0]).toBe(RULES_FIRST_ASSUMPTION);
  });
});
