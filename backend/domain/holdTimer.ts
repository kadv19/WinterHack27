import { PutCommand } from "@aws-sdk/lib-dynamodb";
import type { DynamoDBDocumentClient } from "@aws-sdk/lib-dynamodb";
import { StartExecutionCommand } from "@aws-sdk/client-sfn";
import type { AppEnv } from "../lib/env";
import { getSfnClient, type SfnSender } from "../lib/sfn";
import { resolveContext } from "./context";
import { buildEvent } from "./events";

export type HoldFailureStage = "START_EXECUTION" | "RELEASE_HOLD";

export interface StartOfferHoldTimerInput {
  readonly offerId: string;
  readonly holdSeconds: number;
  readonly ddb?: DynamoDBDocumentClient;
  readonly env?: AppEnv;
  readonly now?: number;
  readonly sfn?: SfnSender;
}

export interface StartOfferHoldTimerResult {
  readonly started: boolean;
  readonly skipped?: boolean;
  readonly error?: string;
}

export interface RecordHoldFailureInput {
  readonly offerId: string;
  readonly error: unknown;
  readonly stage: HoldFailureStage;
  readonly ddb: DynamoDBDocumentClient;
  readonly env: AppEnv;
  readonly now: number;
}

export function errorMessage(error: unknown): string {
  if (error instanceof Error) {
    return error.message;
  }
  if (typeof error === "string") {
    return error;
  }
  try {
    return JSON.stringify(error);
  } catch {
    return "Unknown error";
  }
}

function isExecutionAlreadyExists(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    (error as { readonly name?: unknown }).name === "ExecutionAlreadyExists"
  );
}

export async function recordHoldReleaseFailure(
  input: RecordHoldFailureInput,
): Promise<void> {
  const event = buildEvent({
    entityId: input.offerId,
    type: "HOLD_RELEASE_FAILED",
    actor: "system",
    after: {
      offerId: input.offerId,
      stage: input.stage,
      error: errorMessage(input.error),
    },
    now: input.now,
  });
  try {
    await input.ddb.send(
      new PutCommand({
        TableName: input.env.TABLE_EVENTS,
        Item: event,
      }),
    );
  } catch (error) {
    console.error("Failed to write HOLD_RELEASE_FAILED event", error);
  }
}

export async function startOfferHoldTimer(
  input: StartOfferHoldTimerInput,
): Promise<StartOfferHoldTimerResult> {
  const { ddb, env, now } = resolveContext({
    ddb: input.ddb,
    env: input.env,
    now: input.now,
  });
  const stateMachineArn = env.OFFER_HOLD_STATE_MACHINE_ARN;
  if (stateMachineArn === undefined) {
    console.warn(
      `OFFER_HOLD_STATE_MACHINE_ARN is not set; timer not started for offer ${input.offerId}`,
    );
    return { started: false, skipped: true };
  }

  try {
    await (input.sfn ?? getSfnClient()).send(
      new StartExecutionCommand({
        stateMachineArn,
        name: `offer-hold-${input.offerId}`,
        input: JSON.stringify({
          offerId: input.offerId,
          holdSeconds: input.holdSeconds,
        }),
      }),
    );
    return { started: true };
  } catch (error) {
    if (isExecutionAlreadyExists(error)) {
      return { started: true };
    }
    const message = errorMessage(error);
    console.error(
      `Failed to start hold timer for offer ${input.offerId}: ${message}`,
    );
    await recordHoldReleaseFailure({
      offerId: input.offerId,
      error: message,
      stage: "START_EXECUTION",
      ddb,
      env,
      now,
    });
    return { started: false, error: message };
  }
}
