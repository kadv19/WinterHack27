import type {
  DynamoDBDocumentClient,
  TransactWriteItem,
} from "@aws-sdk/lib-dynamodb";
import { TransactWriteCommand } from "@aws-sdk/lib-dynamodb";
import type { AppEnv } from "../lib/env";
import type { DomainConflictError } from "./errors";
import { readIdempotencyResult } from "./idempotency";

export interface LabeledTransactionItem {
  readonly label: string;
  readonly item: TransactWriteItem;
}

export interface MutationResult<T> {
  readonly result: T;
  readonly replayed: boolean;
}

export class TransactionConflictError extends Error {
  readonly failedLabel: string;
  readonly reasonCode: string | undefined;

  constructor(failedLabel: string, reasonCode?: string) {
    super(
      reasonCode === undefined
        ? `Transaction conflict on ${failedLabel}`
        : `Transaction conflict on ${failedLabel} (${reasonCode})`,
    );
    this.name = "TransactionConflictError";
    this.failedLabel = failedLabel;
    this.reasonCode = reasonCode;
  }
}

interface CancellationReason {
  readonly Code?: string;
}

interface TransactionCanceledShape {
  readonly name?: string;
  readonly CancellationReasons?: readonly CancellationReason[];
}

const MAX_TRANSACTION_ATTEMPTS = 10;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isTransactionCanceled(
  error: unknown,
): error is TransactionCanceledShape {
  if (typeof error !== "object" || error === null) {
    return false;
  }
  const name = (error as { name?: unknown }).name;
  return (
    name === "TransactionCanceledException" ||
    name === "TransactionConflictException"
  );
}

export async function executeTransaction(
  ddb: DynamoDBDocumentClient,
  items: readonly LabeledTransactionItem[],
): Promise<void> {
  for (let attempt = 1; attempt <= MAX_TRANSACTION_ATTEMPTS; attempt += 1) {
    try {
      await ddb.send(
        new TransactWriteCommand({
          TransactItems: items.map((entry) => entry.item),
        }),
      );
      return;
    } catch (error) {
      if (!isTransactionCanceled(error)) {
        throw error;
      }
      const reasons = error.CancellationReasons ?? [];
      const conditionalIndex = reasons.findIndex(
        (reason) => reason.Code === "ConditionalCheckFailed",
      );
      if (conditionalIndex >= 0) {
        throw new TransactionConflictError(
          items[conditionalIndex]?.label ?? "unknown",
          "ConditionalCheckFailed",
        );
      }
      const conflictIndex = reasons.findIndex(
        (reason) => reason.Code === "TransactionConflict",
      );
      if (conflictIndex >= 0 && attempt < MAX_TRANSACTION_ATTEMPTS) {
        await sleep(
          Math.min(100, 5 * attempt) + Math.floor(Math.random() * 5),
        );
        continue;
      }
      const failedIndex =
        conflictIndex >= 0
          ? conflictIndex
          : reasons.findIndex(
              (reason) =>
                reason.Code !== undefined && reason.Code !== "None",
            );
      const failedReason =
        failedIndex >= 0 ? reasons[failedIndex]?.Code : undefined;
      throw new TransactionConflictError(
        failedIndex >= 0 ? (items[failedIndex]?.label ?? "unknown") : "unknown",
        failedReason,
      );
    }
  }
  throw new TransactionConflictError("unknown");
}

export interface IdempotentMutationArgs {
  readonly ddb: DynamoDBDocumentClient;
  readonly env: AppEnv;
  readonly idempotencyKey: string;
  readonly items: readonly LabeledTransactionItem[];
  readonly onConflict: (failedLabel: string) => Promise<DomainConflictError>;
}

export async function replayIfStored<T>(
  ddb: DynamoDBDocumentClient,
  env: AppEnv,
  idempotencyKey: string,
): Promise<MutationResult<T> | undefined> {
  const stored = await readIdempotencyResult<T>(
    ddb,
    env.TABLE_IDEMPOTENCY,
    idempotencyKey,
  );
  return stored.found
    ? { result: stored.result, replayed: true }
    : undefined;
}

export async function executeIdempotentMutation<T>(
  args: IdempotentMutationArgs,
): Promise<MutationResult<T> | undefined> {
  try {
    await executeTransaction(args.ddb, args.items);
    return undefined;
  } catch (error) {
    if (!(error instanceof TransactionConflictError)) {
      throw error;
    }
    const stored = await readIdempotencyResult<T>(
      args.ddb,
      args.env.TABLE_IDEMPOTENCY,
      args.idempotencyKey,
    );
    if (stored.found) {
      return { result: stored.result, replayed: true };
    }
    throw await args.onConflict(error.failedLabel);
  }
}
