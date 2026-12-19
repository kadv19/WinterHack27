import { z } from "zod";
import {
  ITEM_TYPES,
  SIZES,
  itemKey,
  type Locale,
  type ParsedRequest,
  type ParsedRequestItem,
} from "../../shared/contract";

export const PARSED_REQUEST_TOOL_NAME = "emit_parsed_request";
export const LOW_CONFIDENCE_THRESHOLD = 0.6;
export const MAX_QTY = 500;
export const MAX_DEADLINE_HOURS = 720;

/** JSON schema for the Bedrock tool so the model must answer in a structured shape. */
export const PARSED_REQUEST_TOOL_SCHEMA = {
  type: "object",
  properties: {
    items: {
      type: "array",
      minItems: 1,
      maxItems: 20,
      items: {
        type: "object",
        properties: {
          itemType: { type: "string", enum: [...ITEM_TYPES] },
          size: { type: "string", enum: [...SIZES] },
          qty: { type: "integer", minimum: 1, maximum: MAX_QTY },
          deadlineHours: { type: "number", minimum: 1, maximum: MAX_DEADLINE_HOURS },
        },
        required: ["itemType", "size", "qty", "deadlineHours"],
        additionalProperties: false,
      },
    },
    confidence: { type: "number", minimum: 0, maximum: 1 },
    assumptions: {
      type: "array",
      maxItems: 6,
      items: { type: "string", minLength: 1, maxLength: 200 },
    },
  },
  required: ["items", "confidence", "assumptions"],
  additionalProperties: false,
} as const;

const RawItemSchema = z.object({
  itemType: z.enum(ITEM_TYPES),
  size: z.enum(SIZES),
  qty: z.number().finite(),
  deadlineHours: z.number().finite(),
});

const RawModelOutputSchema = z.object({
  items: z.array(RawItemSchema).min(1).max(20),
  confidence: z.number().finite(),
  assumptions: z.array(z.string()).max(10).default([]),
});

export interface ModelResult {
  /** Structured tool-use input, if the model called the required tool. */
  toolInput?: unknown;
  /** Text content returned by the model; only used as a JSON fallback. */
  rawText?: string;
  /** True when the model emitted the required tool call. */
  toolUseFound: boolean;
}

export interface InterpretedRequest {
  readonly response: ParsedRequest;
  /** Structured, PII-free snapshot of the model output suitable for the Events ledger. */
  readonly rawForLog: Record<string, unknown>;
  readonly valid: boolean;
}

function clampInt(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, Math.round(value)));
}

function clampNumber(value: number, min: number, max: number): number {
  const bounded = Math.min(max, Math.max(min, value));
  return Math.round(bounded * 100) / 100;
}

function parseRawJson(modelResult: ModelResult): unknown {
  if (modelResult.toolInput !== undefined) return modelResult.toolInput;
  if (typeof modelResult.rawText === "string" && modelResult.rawText.trim()) {
    const trimmed = modelResult.rawText.trim();
    // Tolerate fenced JSON even though the tool schema asks for JSON only.
    const unfenced = trimmed.startsWith("```")
      ? trimmed.replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "")
      : trimmed;
    try {
      return JSON.parse(unfenced) as unknown;
    } catch {
      return null;
    }
  }
  return null;
}

function sanitizeAssumption(value: string): string {
  return value.replace(/\s+/g, " ").trim().slice(0, 200);
}

function fallbackRequest(
  locale: Locale,
  assumption: string,
  rawForLog: Record<string, unknown>,
): InterpretedRequest {
  return {
    response: {
      status: "needs_confirmation",
      parsed: {
        items: [{ itemType: "blanket", size: "adult", qty: 1, deadlineHours: 24 }],
        confidence: 0,
      },
      assumptions: [assumption],
      locale,
    },
    rawForLog,
    valid: false,
  };
}

/**
 * Validate untrusted model output. Never throws: invalid output or low confidence
 * becomes a `needs_confirmation` response with a safe editable fallback.
 */
export function interpretModelOutput(
  modelResult: ModelResult | null,
  locale: Locale,
  options: { readonly callFailed?: boolean } = {},
): InterpretedRequest {
  if (modelResult === null || options.callFailed) {
    return fallbackRequest(
      locale,
      "The assistant could not be reached. Please check or edit the request below, or type it again.",
      { callFailed: true },
    );
  }

  const raw = parseRawJson(modelResult);
  if (raw === null) {
    return fallbackRequest(
      locale,
      "I could not read that reliably. Please check the item, quantity and deadline below.",
      { validJson: false, toolUseFound: modelResult.toolUseFound },
    );
  }

  const parsed = RawModelOutputSchema.safeParse(raw);
  if (!parsed.success) {
    return fallbackRequest(
      locale,
      "I could not match that to the item catalog reliably. Please check the item, size, quantity and deadline below.",
      {
        validSchema: false,
        toolUseFound: modelResult.toolUseFound,
        issues: parsed.error.issues.map((issue) => ({
          path: issue.path.join("."),
          code: issue.code,
        })),
      },
    );
  }

  const merged = new Map<string, ParsedRequestItem>();
  for (const item of parsed.data.items) {
    const qty = clampInt(item.qty, 1, MAX_QTY);
    const deadlineHours = clampNumber(item.deadlineHours, 1, MAX_DEADLINE_HOURS);
    const key = itemKey(item.itemType, item.size);
    const existing = merged.get(key);
    if (existing) {
      existing.qty = clampInt(existing.qty + qty, 1, MAX_QTY);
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

  const items = [...merged.values()];
  if (items.length === 0) {
    return fallbackRequest(
      locale,
      "I could not understand the items requested. Please check or edit the request below.",
      { validSchema: false, toolUseFound: modelResult.toolUseFound },
    );
  }

  const confidence = clampNumber(parsed.data.confidence, 0, 1);
  const assumptions = parsed.data.assumptions
    .map(sanitizeAssumption)
    .filter((value) => value.length > 0)
    .slice(0, 6);

  const needsConfirmation = confidence < LOW_CONFIDENCE_THRESHOLD;
  if (needsConfirmation) {
    const note = "Low confidence — please confirm the item, size, quantity and deadline.";
    if (!assumptions.includes(note)) assumptions.push(note);
  }

  return {
    response: {
      status: needsConfirmation ? "needs_confirmation" : "ok",
      parsed: { items, confidence },
      assumptions,
      locale,
    },
    rawForLog: {
      toolUseFound: modelResult.toolUseFound,
      items,
      confidence,
      assumptions,
    },
    valid: true,
  };
}
