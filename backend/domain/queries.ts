import { QueryCommand, ScanCommand } from "@aws-sdk/lib-dynamodb";
import {
  BundleSchema,
  EventSchema,
  NeedSchema,
  type Bundle,
  type BundleStatus,
  type Event,
  type Need,
} from "../../shared/contract";
import { resolveContext, type DomainOptions } from "./context";
import { DomainValidationError } from "./errors";

export interface ListBundlesInput {
  readonly pointId?: string;
  readonly status?: BundleStatus;
}

export interface ListNeedsInput {
  readonly shelterId?: string;
}

export interface GetLedgerInput {
  readonly limit?: number;
  readonly cursor?: string;
}

export interface LedgerPage {
  readonly events: Event[];
  readonly nextCursor: string | null;
}

export async function listBundles(
  input: ListBundlesInput = {},
  options?: DomainOptions,
): Promise<Bundle[]> {
  const { ddb, env } = resolveContext(options);
  const bundles: Bundle[] = [];
  let exclusiveStartKey: Record<string, unknown> | undefined;

  do {
    if (input.pointId !== undefined) {
      const names: Record<string, string> = {
        "#pointId": "pointId",
      };
      const values: Record<string, string> = {
        ":pointId": input.pointId,
      };
      let keyCondition = "#pointId = :pointId";
      if (input.status !== undefined) {
        keyCondition += " AND #status = :status";
        names["#status"] = "status";
        values[":status"] = input.status;
      }
      const response = await ddb.send(
        new QueryCommand({
          TableName: env.TABLE_BUNDLES,
          IndexName: "GSI1",
          KeyConditionExpression: keyCondition,
          ExpressionAttributeNames: names,
          ExpressionAttributeValues: values,
          ...(exclusiveStartKey !== undefined
            ? { ExclusiveStartKey: exclusiveStartKey }
            : {}),
        }),
      );
      for (const item of response.Items ?? []) {
        bundles.push(BundleSchema.parse(item));
      }
      exclusiveStartKey = response.LastEvaluatedKey as
        | Record<string, unknown>
        | undefined;
    } else {
      const names: Record<string, string> = { "#status": "status" };
      const values: Record<string, string> = {};
      let filterExpression: string | undefined;
      if (input.status !== undefined) {
        filterExpression = "#status = :status";
        values[":status"] = input.status;
      }
      const response = await ddb.send(
        new ScanCommand({
          TableName: env.TABLE_BUNDLES,
          ...(filterExpression !== undefined
            ? {
                FilterExpression: filterExpression,
                ExpressionAttributeNames: names,
                ExpressionAttributeValues: values,
              }
            : {}),
          ...(exclusiveStartKey !== undefined
            ? { ExclusiveStartKey: exclusiveStartKey }
            : {}),
        }),
      );
      for (const item of response.Items ?? []) {
        bundles.push(BundleSchema.parse(item));
      }
      exclusiveStartKey = response.LastEvaluatedKey as
        | Record<string, unknown>
        | undefined;
    }
  } while (exclusiveStartKey !== undefined);

  bundles.sort((a, b) => a.bundleId.localeCompare(b.bundleId));
  return bundles;
}

export async function listNeeds(
  input: ListNeedsInput = {},
  options?: DomainOptions,
): Promise<Need[]> {
  const { ddb, env } = resolveContext(options);
  const needs: Need[] = [];
  let exclusiveStartKey: Record<string, unknown> | undefined;

  do {
    if (input.shelterId !== undefined) {
      const response = await ddb.send(
        new QueryCommand({
          TableName: env.TABLE_NEEDS,
          KeyConditionExpression: "#shelterId = :shelterId",
          ExpressionAttributeNames: { "#shelterId": "shelterId" },
          ExpressionAttributeValues: { ":shelterId": input.shelterId },
          ...(exclusiveStartKey !== undefined
            ? { ExclusiveStartKey: exclusiveStartKey }
            : {}),
        }),
      );
      for (const item of response.Items ?? []) {
        needs.push(NeedSchema.parse(item));
      }
      exclusiveStartKey = response.LastEvaluatedKey as
        | Record<string, unknown>
        | undefined;
    } else {
      const response = await ddb.send(
        new ScanCommand({
          TableName: env.TABLE_NEEDS,
          ...(exclusiveStartKey !== undefined
            ? { ExclusiveStartKey: exclusiveStartKey }
            : {}),
        }),
      );
      for (const item of response.Items ?? []) {
        needs.push(NeedSchema.parse(item));
      }
      exclusiveStartKey = response.LastEvaluatedKey as
        | Record<string, unknown>
        | undefined;
    }
  } while (exclusiveStartKey !== undefined);

  needs.sort(
    (a, b) =>
      a.shelterId.localeCompare(b.shelterId) ||
      a.itemKey.localeCompare(b.itemKey),
  );
  return needs;
}

function encodeCursor(key: Record<string, unknown>): string {
  return Buffer.from(JSON.stringify(key), "utf8").toString("base64");
}

function decodeCursor(cursor: string): Record<string, unknown> {
  try {
    const raw = Buffer.from(cursor, "base64").toString("utf8");
    const parsed: unknown = JSON.parse(raw);
    if (
      typeof parsed !== "object" ||
      parsed === null ||
      Array.isArray(parsed)
    ) {
      throw new Error("Cursor must be an object");
    }
    return parsed as Record<string, unknown>;
  } catch {
    throw new DomainValidationError("Invalid cursor", "INVALID_CURSOR");
  }
}

export async function getLedger(
  input: GetLedgerInput = {},
  options?: DomainOptions,
): Promise<LedgerPage> {
  const { ddb, env } = resolveContext(options);
  const limit = input.limit ?? 50;
  if (!Number.isInteger(limit) || limit < 1 || limit > 200) {
    throw new DomainValidationError(
      "limit must be an integer between 1 and 200",
      "VALIDATION_ERROR",
    );
  }
  const exclusiveStartKey =
    input.cursor !== undefined ? decodeCursor(input.cursor) : undefined;
  const response = await ddb.send(
    new QueryCommand({
      TableName: env.TABLE_EVENTS,
      IndexName: "ledger",
      KeyConditionExpression: "#ledgerPk = :all",
      ExpressionAttributeNames: { "#ledgerPk": "ledgerPk" },
      ExpressionAttributeValues: { ":all": "ALL" },
      ScanIndexForward: false,
      Limit: limit,
      ...(exclusiveStartKey !== undefined
        ? { ExclusiveStartKey: exclusiveStartKey }
        : {}),
    }),
  );
  const events = (response.Items ?? []).map((item) =>
    EventSchema.parse(item),
  );
  const nextCursor =
    response.LastEvaluatedKey === undefined
      ? null
      : encodeCursor(response.LastEvaluatedKey as Record<string, unknown>);
  return { events, nextCursor };
}
