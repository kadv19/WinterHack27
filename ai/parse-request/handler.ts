import { z } from "zod";
import { API_ROUTES, PARSER_MODES } from "../../shared/contract";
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
  PARSER_MODE: z.enum(PARSER_MODES).default("rules"),
  TIMEZONE: z.string().min(1).default("Asia/Kolkata"),
  BEDROCK_REGION: z.string().min(1).optional(),
  BEDROCK_MODEL_ID: z.string().min(1).optional(),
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
  const needsBedrock = env.PARSER_MODE !== "rules";
  const bedrockRegion = env.BEDROCK_REGION ?? env.AWS_REGION ?? env.AWS_DEFAULT_REGION;
  if (needsBedrock && (bedrockRegion === undefined || env.BEDROCK_MODEL_ID === undefined)) {
    console.error("Bedrock parser selected without BEDROCK_REGION/BEDROCK_MODEL_ID");
    throw new HttpError(500, "parse-request Lambda is not configured", {
      code: "CONFIG_ERROR",
    });
  }

  const transcribeRegion =
    env.TRANSCRIBE_REGION ??
    env.AWS_REGION ??
    env.AWS_DEFAULT_REGION ??
    env.BEDROCK_REGION;

  const transcribe = async (audioBase64: string, lang: typeof locale) => {
    if (!env.TRANSCRIBE_VOICE_BUCKET || transcribeRegion === undefined) {
      throw new TranscribeFailedError("Voice notes are not configured");
    }
    const deps: TranscribeDeps = {
      bucket: env.TRANSCRIBE_VOICE_BUCKET,
      region: transcribeRegion,
    };
    return transcribeAudioBase64(audioBase64, lang, deps);
  };

  const parseWithBedrock =
    needsBedrock && bedrockRegion !== undefined && env.BEDROCK_MODEL_ID !== undefined
      ? createBedrockParser({
          region: bedrockRegion,
          modelId: env.BEDROCK_MODEL_ID,
        })
      : undefined;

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
        ...(parseWithBedrock !== undefined ? { parseWithBedrock } : {}),
        transcribe,
        store: createParseStore({
          eventsTable: env.TABLE_EVENTS,
          idempotencyTable: env.TABLE_IDEMPOTENCY,
          region:
            env.AWS_REGION ??
            env.AWS_DEFAULT_REGION ??
            env.BEDROCK_REGION ??
            env.TRANSCRIBE_REGION,
        }),
        now: Date.now,
        parserMode: env.PARSER_MODE,
        timeZone: env.TIMEZONE,
      },
    );
    return ok(response);
  } catch (error) {
    if (error instanceof TranscribeFailedError) {
      console.error(
        "Voice note transcription failed",
        error.message,
      );
      throw new HttpError(
        400,
        "Could not transcribe the voice note. Please type your request instead.",
        { code: "TRANSCRIBE_FAILED" },
      );
    }
    throw error;
  }
});
