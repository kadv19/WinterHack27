import {
  DeleteObjectCommand,
  GetObjectCommand,
  PutObjectCommand,
  S3Client,
} from "@aws-sdk/client-s3";
import {
  GetTranscriptionJobCommand,
  StartTranscriptionJobCommand,
  TranscribeClient,
} from "@aws-sdk/client-transcribe";
import type { Locale } from "../../shared/contract";

export const TRANSCRIBE_TIMEOUT_MS = 15_000;

export class TranscribeFailedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "TranscribeFailedError";
  }
}

export interface S3Sender {
  send(command: PutObjectCommand | DeleteObjectCommand | GetObjectCommand): Promise<unknown>;
}

export interface TranscribeSender {
  send(
    command: StartTranscriptionJobCommand | GetTranscriptionJobCommand,
  ): Promise<unknown>;
}

export interface TranscribeDeps {
  readonly bucket: string;
  readonly region: string;
  readonly s3?: S3Sender;
  readonly transcribe?: TranscribeSender;
  readonly timeoutMs?: number;
  readonly pollIntervalMs?: number;
  readonly sleep?: (ms: number) => Promise<void>;
  readonly now?: () => number;
  readonly jobName?: () => string;
}

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function stripDataUrl(value: string): string {
  const comma = value.indexOf(",");
  if (value.startsWith("data:") && comma >= 0) return value.slice(comma + 1);
  return value;
}

function detectMediaFormat(bytes: Buffer): string | undefined {
  if (bytes.length >= 4) {
    if (
      bytes[0] === 0x1a &&
      bytes[1] === 0x45 &&
      bytes[2] === 0xdf &&
      bytes[3] === 0xa3
    ) {
      return "webm";
    }
    if (bytes[0] === 0x4f && bytes[1] === 0x67 && bytes[2] === 0x67 && bytes[3] === 0x53) {
      return "ogg";
    }
    if (bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46) {
      return "wav";
    }
    if (bytes[0] === 0x49 && bytes[1] === 0x44 && bytes[2] === 0x33) return "mp3";
    if (bytes[0] === 0xff && (bytes[1] === 0xfb || bytes[1] === 0xf3 || bytes[1] === 0xf2)) {
      return "mp3";
    }
    if (bytes[0] === 0x66 && bytes[1] === 0x4c && bytes[2] === 0x61 && bytes[3] === 0x43) {
      return "flac";
    }
    if (
      bytes.length >= 8 &&
      bytes[4] === 0x66 &&
      bytes[5] === 0x74 &&
      bytes[6] === 0x79 &&
      bytes[7] === 0x70
    ) {
      return "mp4";
    }
  }
  return undefined;
}

function makeJobName(): string {
  const rand = Math.random().toString(36).slice(2, 8);
  return `blanketrun-${Date.now()}-${rand}`;
}

function readTranscript(jsonText: string): string {
  try {
    const parsed = JSON.parse(jsonText) as {
      results?: { transcripts?: Array<{ transcript?: unknown }> };
    };
    const transcript = parsed.results?.transcripts?.[0]?.transcript;
    return typeof transcript === "string" ? transcript.trim() : "";
  } catch {
    return "";
  }
}

/**
 * Transcribe a short voice note with a short-lived Amazon Transcribe batch job.
 * Always removes the temporary S3 objects. Throws TranscribeFailedError on failure
 * or timeout so the handler can ask the user to type instead.
 */
export async function transcribeAudioBase64(
  audioBase64: string,
  locale: Locale,
  deps: TranscribeDeps,
): Promise<string> {
  const cleaned = stripDataUrl(audioBase64).replace(/\s+/g, "");
  if (!cleaned) throw new TranscribeFailedError("Audio note is empty");
  let bytes: Buffer;
  try {
    bytes = Buffer.from(cleaned, "base64");
  } catch {
    throw new TranscribeFailedError("Audio note is not valid base64");
  }
  if (bytes.length === 0) throw new TranscribeFailedError("Audio note is empty");
  if (bytes.length > 10 * 1024 * 1024) {
    throw new TranscribeFailedError("Audio note is too long");
  }

  const now = deps.now ?? Date.now;
  const timeoutMs = deps.timeoutMs ?? TRANSCRIBE_TIMEOUT_MS;
  const pollIntervalMs = deps.pollIntervalMs ?? 400;
  const sleep = deps.sleep ?? defaultSleep;
  const s3 =
    deps.s3 ??
    new S3Client({
      region: deps.region,
    });
  const transcribe =
    deps.transcribe ??
    new TranscribeClient({
      region: deps.region,
    });

  const jobName = (deps.jobName ?? makeJobName)().replace(/[^0-9a-zA-Z._-]/g, "-");
  const inputKey = `voice/${jobName}`;
  const outputPrefix = "transcripts";
  const outputKey = `${outputPrefix}/${jobName}.json`;
  const mediaFormat = detectMediaFormat(bytes);
  const deadline = now() + timeoutMs;

  let started = false;
  try {
    await s3.send(
      new PutObjectCommand({
        Bucket: deps.bucket,
        Key: inputKey,
        Body: bytes,
        ContentType: mediaFormat ? `audio/${mediaFormat}` : "application/octet-stream",
      }),
    );

    await transcribe.send(
      new StartTranscriptionJobCommand({
        TranscriptionJobName: jobName,
        LanguageCode: locale,
        MediaFormat: mediaFormat as never,
        Media: { MediaFileUri: `s3://${deps.bucket}/${inputKey}` },
        OutputBucketName: deps.bucket,
        OutputKey: outputPrefix,
      }),
    );
    started = true;

    let completed = false;
    while (now() < deadline) {
      const result = (await transcribe.send(
        new GetTranscriptionJobCommand({ TranscriptionJobName: jobName }),
      )) as {
        TranscriptionJob?: {
          TranscriptionJobStatus?: string;
          FailureReason?: string;
        };
      };
      const status = result.TranscriptionJob?.TranscriptionJobStatus;
      if (status === "COMPLETED") {
        completed = true;
        break;
      }
      if (status === "FAILED") {
        throw new TranscribeFailedError(
          result.TranscriptionJob?.FailureReason ?? "Transcription failed",
        );
      }
      const remaining = deadline - now();
      if (remaining <= 0) break;
      await sleep(Math.min(pollIntervalMs, remaining));
    }

    if (!completed) {
      throw new TranscribeFailedError("Transcription timed out");
    }

    const output = (await s3.send(
      new GetObjectCommand({ Bucket: deps.bucket, Key: outputKey }),
    )) as { Body?: { transformToString?: () => Promise<string> } };
    const body = output.Body;
    if (!body || typeof body.transformToString !== "function") {
      throw new TranscribeFailedError("Transcription result was empty");
    }
    const transcript = readTranscript(await body.transformToString());
    if (!transcript) {
      throw new TranscribeFailedError("Transcription was empty");
    }
    return transcript;
  } catch (error) {
    if (error instanceof TranscribeFailedError) throw error;
    throw new TranscribeFailedError(
      error instanceof Error ? error.message : "Transcription failed",
    );
  } finally {
    const cleanups: Array<Promise<unknown>> = [
      s3
        .send(new DeleteObjectCommand({ Bucket: deps.bucket, Key: inputKey }))
        .catch(() => undefined),
    ];
    if (started) {
      cleanups.push(
        s3
          .send(new DeleteObjectCommand({ Bucket: deps.bucket, Key: outputKey }))
          .catch(() => undefined),
      );
    }
    await Promise.all(cleanups);
  }
}
