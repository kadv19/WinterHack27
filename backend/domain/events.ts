import type { TransactWriteItem } from "@aws-sdk/lib-dynamodb";
import { ulid } from "../lib/ids";

export interface EventRecord {
  id: string;
  entityId: string;
  ts: number;
  sk: string;
  type: string;
  actor: string;
  before?: unknown;
  after?: unknown;
  idempotencyKey?: string;
  ledgerPk: "ALL";
}

export interface BuildEventInput {
  entityId: string;
  type: string;
  actor: string;
  before?: unknown;
  after?: unknown;
  idempotencyKey?: string;
  now: number;
}

export function buildEvent(input: BuildEventInput): EventRecord {
  const id = ulid(input.now);
  const ts = input.now;
  return {
    id,
    entityId: input.entityId,
    ts,
    sk: `${ts}#${id}`,
    type: input.type,
    actor: input.actor,
    ...(input.before !== undefined ? { before: input.before } : {}),
    ...(input.after !== undefined ? { after: input.after } : {}),
    ...(input.idempotencyKey !== undefined
      ? { idempotencyKey: input.idempotencyKey }
      : {}),
    ledgerPk: "ALL",
  };
}

export function eventPut(
  tableName: string,
  event: EventRecord,
): TransactWriteItem {
  return {
    Put: {
      TableName: tableName,
      Item: { ...event },
    },
  };
}
