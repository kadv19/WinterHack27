import { pathToFileURL } from "node:url";
import type { Locale, ParsedRequest } from "../../shared/contract";
import { parseRequestCore, type ParseCoreDeps } from "./core";
import type { ParseRecordInput, ParseStore } from "./store";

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

interface Example {
  readonly key: "english" | "hinglish" | "vague";
  readonly label: string;
  readonly input: string;
  readonly locale: Locale;
  readonly modelToolInput: unknown;
}

/**
 * Deterministic examples using the same validation/clamping pipeline as production,
 * with the Bedrock response mocked. Run with `npx tsx ai/parse-request/examples.ts`.
 */
export const EXAMPLES: readonly Example[] = [
  {
    key: "english",
    label: "English",
    input: "30 people arriving tonight, mostly kids, no blankets left",
    locale: "en-IN",
    modelToolInput: {
      items: [
        { itemType: "blanket", size: "child", qty: 30, deadlineHours: 6 },
        { itemType: "jacket", size: "child", qty: 30, deadlineHours: 6 },
      ],
      confidence: 0.86,
      assumptions: [
        "I assumed about 1 blanket per person.",
        "Included child jackets because children were mentioned.",
        "Assumed deadline tonight (6 hours).",
      ],
    },
  },
  {
    key: "hinglish",
    label: "Hinglish",
    input: "Aaj raat 20 bachche aa rahe hain, kambal aur jacket chahiye, kal subah tak",
    locale: "hi-IN",
    modelToolInput: {
      items: [
        { itemType: "blanket", size: "child", qty: 20, deadlineHours: 12 },
        { itemType: "jacket", size: "child", qty: 20, deadlineHours: 12 },
      ],
      confidence: 0.82,
      assumptions: [
        "Bachchon ke liye 1 blanket aur 1 jacket per bachcha maana.",
        "Kal subah deadline 12 ghante maani.",
      ],
    },
  },
  {
    key: "vague",
    label: "Vague",
    input: "We need some blankets soon, maybe for a few families",
    locale: "en-IN",
    modelToolInput: {
      items: [{ itemType: "blanket", size: "adult", qty: 5, deadlineHours: 24 }],
      confidence: 0.35,
      assumptions: [
        "Quantity and family size were vague; assumed 5 adult blankets.",
        "Assumed a 24-hour deadline.",
      ],
    },
  },
];

export interface ExampleResult {
  readonly key: Example["key"];
  readonly label: string;
  readonly input: string;
  readonly locale: Locale;
  readonly response: ParsedRequest;
}

export async function runExamples(): Promise<ExampleResult[]> {
  const results: ExampleResult[] = [];
  for (const example of EXAMPLES) {
    const deps: ParseCoreDeps = {
      parserMode: "bedrock",
      parseWithBedrock: async () => ({
        toolUseFound: true,
        toolInput: example.modelToolInput,
      }),
      transcribe: async () => {
        throw new Error("not used in examples");
      },
      store: new MemoryStore(),
      now: () => 1_735_689_600_000,
    };
    const response = await parseRequestCore(
      {
        text: example.input,
        locale: example.locale,
        actor: "user:demo",
        idempotencyKey: `example-${example.key}`,
      },
      deps,
    );
    results.push({
      key: example.key,
      label: example.label,
      input: example.input,
      locale: example.locale,
      response,
    });
  }
  return results;
}

const invokedDirectly =
  process.argv[1] !== undefined &&
  import.meta.url === pathToFileURL(process.argv[1]).href;

if (invokedDirectly) {
  runExamples()
    .then((results) => {
      console.log(JSON.stringify(results, null, 2));
    })
    .catch((error) => {
      console.error(error);
      process.exitCode = 1;
    });
}
