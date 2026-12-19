import {
  ParsedRequestSchema,
  type Locale,
  type ParsedRequest,
} from "../../shared/contract";
import { interpretModelOutput, type ModelResult } from "./interpret";
import type { ParseStore } from "./store";
import { TranscribeFailedError } from "./transcribe";

export const VOICE_PLACEHOLDER_TEXT = "(voice note)";

export interface ParseCoreDeps {
  readonly parseWithBedrock: (
    text: string,
    locale: Locale,
  ) => Promise<ModelResult>;
  readonly transcribe: (audioBase64: string, locale: Locale) => Promise<string>;
  readonly store: ParseStore;
  readonly now?: () => number;
}

export interface ParseCoreInput {
  readonly text: string;
  readonly locale?: Locale;
  readonly audioBase64?: string;
  readonly actor: string;
  readonly idempotencyKey: string;
}

function storedResponse(value: unknown): ParsedRequest | null {
  const parsed = ParsedRequestSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

function usableTypedText(text: string): string | null {
  const trimmed = text.trim();
  if (!trimmed || trimmed.toLowerCase() === VOICE_PLACEHOLDER_TEXT) return null;
  return trimmed;
}

/**
 * Core quick-request flow: idempotency, optional transcription, Bedrock parse,
 * validation/highlighting, ledger event. Never writes stock or needs.
 */
export async function parseRequestCore(
  input: ParseCoreInput,
  deps: ParseCoreDeps,
): Promise<ParsedRequest> {
  const now = deps.now ?? Date.now;
  const locale: Locale = input.locale ?? "en-IN";

  let existing: ParsedRequest | null = null;
  try {
    existing = storedResponse(await deps.store.findIdempotent(input.idempotencyKey));
  } catch (error) {
    console.error(
      "Failed to read idempotency record",
      error instanceof Error ? error.message : "unknown error",
    );
  }
  if (existing) return existing;

  let text = input.text.trim();
  if (input.audioBase64 && input.audioBase64.trim().length > 0) {
    try {
      const transcript = (await deps.transcribe(input.audioBase64, locale)).trim();
      if (transcript) {
        text = transcript;
      } else {
        const fallback = usableTypedText(input.text);
        if (!fallback) throw new TranscribeFailedError("Empty transcript");
        text = fallback;
      }
    } catch (error) {
      const fallback = usableTypedText(input.text);
      if (!fallback) throw error;
      text = fallback;
    }
  }

  if (!text) {
    text = usableTypedText(input.text) ?? "";
  }
  if (!text) {
    // Contract schema already requires text, but keep this defensive.
    const fallback = interpretModelOutput(null, locale, { callFailed: true });
    return fallback.response;
  }

  let modelResult: ModelResult | null = null;
  let callFailed = false;
  try {
    modelResult = await deps.parseWithBedrock(text, locale);
  } catch (error) {
    callFailed = true;
    console.error(
      "Bedrock parse failed",
      error instanceof Error ? error.message : "unknown error",
    );
  }

  const interpreted = interpretModelOutput(modelResult, locale, { callFailed });
  const response = interpreted.response;
  const ts = now();

  try {
    const recorded = await deps.store.record({
      idempotencyKey: input.idempotencyKey,
      actor: input.actor,
      response,
      rawModelOutput: interpreted.rawForLog,
      now: ts,
    });
    const replay = storedResponse(recorded.existing);
    if (replay) return replay;
  } catch (error) {
    // Logging/idempotency failure must not hide a valid parse response from the user.
    console.error(
      "Failed to record PARSE_REQUEST event",
      error instanceof Error ? error.message : "unknown error",
    );
  }

  return response;
}
