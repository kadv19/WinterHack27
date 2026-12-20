import { describe, expect, it } from "vitest";
import {
  DeleteObjectCommand,
  GetObjectCommand,
  PutObjectCommand,
} from "@aws-sdk/client-s3";
import {
  GetTranscriptionJobCommand,
  StartTranscriptionJobCommand,
} from "@aws-sdk/client-transcribe";
import {
  TRANSCRIBE_TIMEOUT_MS,
  TranscribeFailedError,
  transcribeAudioBase64,
  type S3Sender,
  type TranscribeSender,
} from "./transcribe";

function fakeS3() {
  const commands: Array<PutObjectCommand | DeleteObjectCommand | GetObjectCommand> = [];
  const s3: S3Sender = {
    async send(command) {
      commands.push(command);
      if (command instanceof GetObjectCommand) {
        return {
          Body: {
            transformToString: async () =>
              JSON.stringify({
                results: { transcripts: [{ transcript: "12 adults need blankets tonight" }] },
              }),
          },
        };
      }
      return {};
    },
  };
  return { s3, commands };
}

function fakeTranscribe(statuses: string[]) {
  const commands: Array<StartTranscriptionJobCommand | GetTranscriptionJobCommand> = [];
  let index = 0;
  const transcribe: TranscribeSender = {
    async send(command) {
      commands.push(command);
      if (command instanceof GetTranscriptionJobCommand) {
        const status = statuses[Math.min(index, statuses.length - 1)];
        index += 1;
        return {
          TranscriptionJob: {
            TranscriptionJobStatus: status,
            ...(status === "FAILED" ? { FailureReason: "Bad audio" } : {}),
          },
        };
      }
      return {};
    },
  };
  return { transcribe, commands };
}

describe("transcribeAudioBase64", () => {
  it("runs a short-lived job with the locale and cleans up S3 objects", async () => {
    const { s3, commands: s3Commands } = fakeS3();
    const { transcribe, commands } = fakeTranscribe(["IN_PROGRESS", "COMPLETED"]);
    const transcript = await transcribeAudioBase64(
      Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 0, 0, 0, 0]).toString("base64"),
      "hi-IN",
      {
        bucket: "voice-bucket",
        region: "us-east-1",
        s3,
        transcribe,
        jobName: () => "job-1",
        timeoutMs: TRANSCRIBE_TIMEOUT_MS,
        sleep: async () => undefined,
      },
    );
    expect(transcript).toBe("12 adults need blankets tonight");
    expect(commands[0]).toBeInstanceOf(StartTranscriptionJobCommand);
    expect(commands[0]?.input).toMatchObject({
      TranscriptionJobName: "job-1",
      LanguageCode: "hi-IN",
      MediaFormat: "webm",
      Media: { MediaFileUri: "s3://voice-bucket/voice/job-1" },
      OutputBucketName: "voice-bucket",
      OutputKey: "transcripts/job-1.json",
    });
    const puts = s3Commands.filter((c) => c instanceof PutObjectCommand);
    const deletes = s3Commands.filter((c) => c instanceof DeleteObjectCommand);
    expect(puts).toHaveLength(1);
    expect(deletes.map((c) => c.input.Key)).toEqual([
      "voice/job-1",
      "transcripts/job-1.json",
    ]);
  });

  it("throws TranscribeFailedError on FAILED and still deletes the input", async () => {
    const { s3, commands: s3Commands } = fakeS3();
    const { transcribe } = fakeTranscribe(["FAILED"]);
    await expect(
      transcribeAudioBase64("UklGRg==", "en-IN", {
        bucket: "voice-bucket",
        region: "us-east-1",
        s3,
        transcribe,
        jobName: () => "job-fail",
      }),
    ).rejects.toBeInstanceOf(TranscribeFailedError);
    expect(s3Commands.some((c) => c instanceof DeleteObjectCommand)).toBe(true);
  });

  it("times out after the configured deadline", async () => {
    const { s3 } = fakeS3();
    const { transcribe } = fakeTranscribe(["IN_PROGRESS"]);
    let clock = 0;
    await expect(
      transcribeAudioBase64("UklGRg==", "en-IN", {
        bucket: "voice-bucket",
        region: "us-east-1",
        s3,
        transcribe,
        jobName: () => "job-slow",
        timeoutMs: 15,
        pollIntervalMs: 5,
        now: () => clock,
        sleep: async (ms) => {
          clock += ms;
        },
      }),
    ).rejects.toBeInstanceOf(TranscribeFailedError);
    expect(clock).toBeLessThanOrEqual(15);
  });

  it("rejects empty audio", async () => {
    const { s3 } = fakeS3();
    const { transcribe } = fakeTranscribe(["COMPLETED"]);
    await expect(
      transcribeAudioBase64("   ", "en-IN", {
        bucket: "voice-bucket",
        region: "us-east-1",
        s3,
        transcribe,
      }),
    ).rejects.toBeInstanceOf(TranscribeFailedError);
  });
});
