import { z } from "zod";
import { API_ROUTES } from "../../shared/contract";
import {
  HttpError,
  getUser,
  ok,
  parseBody,
  requireIdempotencyKey,
  withHttp,
} from "../../backend/lib/http";
import { requireRole } from "../../backend/lib/roles";
import { createBedrockParser } from "./bedrock";
import { parseRequestCore } from "./core";
import { createParseStore } from "./store";
import {
  TranscribeFailedError,
  transcribeAudioBase64,
  type TranscribeDeps,
} from "./transcribe";

const route = API_ROUTES.parseRequest;

const envSchema = z.object({
  TABLE_EVENTS: z.string().min(1),
  TABLE_IDEMPOTENCY: z.string().min(1),
  BEDROCK_REGION: z.string().min(1),
  BEDROCK_MODEL_ID: z.string().min(1),
  TRANSCRIBE_REGION: z.string().min(1).optional(),
  TRANSCRIBE_VOICE_BUCKET: z.string().min(1).optional(),
  AWS_REGION: z.string().min(1).optional(),
  AWS_DEFAULT_REGION: z.string().min(1).optional(),
});

export const handler = withHttp(async (event) => {
  const user = getUser(event);
  requireRole(user, route.allowedRoles);
  const body = parseBody(event, route.request);
  const idempotencyKey = requireIdempotencyKey(event);

  const parsedEnv = envSchema.safeParse(process.env);
  if (!parsedEnv.success) {
    console.error("Invalid parse-request environment", parsedEnv.error.issues);
    throw new HttpError(500, "parse-request Lambda is not configured", {
      code: "CONFIG_ERROR",
    });
  }
  const env = parsedEnv.data;
  const locale = body.locale ?? "en-IN";

  const transcribeRegion =
    env.TRANSCRIBE_REGION ??
    env.AWS_REGION ??
    env.AWS_DEFAULT_REGION ??
    env.BEDROCK_REGION;

  const transcribe = async (audioBase64: string, lang: typeof locale) => {
    if (!env.TRANSCRIBE_VOICE_BUCKET) {
      throw new TranscribeFailedError("Voice notes are not configured");
    }
    const deps: TranscribeDeps = {
      bucket: env.TRANSCRIBE_VOICE_BUCKET,
      region: transcribeRegion,
    };
    return transcribeAudioBase64(audioBase64, lang, deps);
  };

  try {
    const response = await parseRequestCore(
      {
        text: body.text,
        locale,
        ...(body.audioBase64 !== undefined ? { audioBase64: body.audioBase64 } : {}),
        actor: `user:${user.userId}`,
        idempotencyKey,
      },
      {
        parseWithBedrock: createBedrockParser({
          region: env.BEDROCK_REGION,
          modelId: env.BEDROCK_MODEL_ID,
        }),
        transcribe,
        store: createParseStore({
          eventsTable: env.TABLE_EVENTS,
          idempotencyTable: env.TABLE_IDEMPOTENCY,
          region: env.AWS_REGION ?? env.AWS_DEFAULT_REGION ?? env.BEDROCK_REGION,
        }),
        now: Date.now,
      },
    );
    return ok(response);
  } catch (error) {
    if (error instanceof TranscribeFailedError) {
      throw new HttpError(
        400,
        "Could not transcribe the voice note. Please type your request instead.",
        { code: "TRANSCRIBE_FAILED" },
      );
    }
    throw error;
  }
});
