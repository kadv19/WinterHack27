import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import {
  DynamoDBDocumentClient,
  GetCommand,
  TransactWriteCommand,
} from "@aws-sdk/lib-dynamodb";
import type { ParserKind } from "../../shared/contract";
import { ulid } from "./ids";

const IDEMPOTENCY_TTL_SECONDS = 24 * 60 * 60;

export interface ParseRecordInput {
  readonly idempotencyKey: string;
  readonly actor: string;
  readonly response: unknown;
  readonly rawModelOutput: Record<string, unknown>;
  readonly parser: ParserKind | "none";
  readonly now: number;
}

export interface ParseStore {
  findIdempotent(key: string): Promise<unknown | null>;
  /** Writes the PARSE_REQUEST event and idempotency record atomically. Returns a stored replay if a race lost. */
  record(input: ParseRecordInput): Promise<{ readonly existing?: unknown }>;
}

export interface ParseStoreConfig {
  readonly eventsTable: string;
  readonly idempotencyTable: string;
  readonly region?: string;
  readonly client?: DynamoDBDocumentClient;
}

export function createParseStore(config: ParseStoreConfig): ParseStore {
  const client =
    config.client ??
    DynamoDBDocumentClient.from(
      new DynamoDBClient({
        ...(config.region ? { region: config.region } : {}),
      }),
    );

  async function findIdempotent(key: string): Promise<unknown | null> {
    const response = await client.send(
      new GetCommand({
        TableName: config.idempotencyTable,
        Key: { key },
        ConsistentRead: true,
      }),
    );
    return response.Item === undefined ? null : (response.Item.result as unknown);
  }

  return {
    findIdempotent,
    async record(input: ParseRecordInput) {
      const id = ulid(input.now);
      const entityId = `parse:${id}`;
      try {
        await client.send(
          new TransactWriteCommand({
            TransactItems: [
              {
                Put: {
                  TableName: config.eventsTable,
                  Item: {
                    id,
                    entityId,
                    ts: input.now,
                    sk: `${input.now}#${id}`,
                    type: "PARSE_REQUEST",
                    actor: input.actor,
                    parser: input.parser,
                    after: {
                      parser: input.parser,
                      rawModelOutput: input.rawModelOutput,
                      idempotencyKey: input.idempotencyKey,
                    },
                    idempotencyKey: input.idempotencyKey,
                    ledgerPk: "ALL",
                  },
                },
              },
              {
                Put: {
                  TableName: config.idempotencyTable,
                  Item: {
                    key: input.idempotencyKey,
                    result: input.response,
                    createdAt: input.now,
                    ttl: Math.floor(input.now / 1000) + IDEMPOTENCY_TTL_SECONDS,
                  },
                  ConditionExpression: "attribute_not_exists(#key)",
                  ExpressionAttributeNames: { "#key": "key" },
                },
              },
            ],
          }),
        );
        return {};
      } catch (error) {
        const name =
          error && typeof error === "object" && "name" in error
            ? String((error as { name?: unknown }).name)
            : "";
        if (name === "TransactionCanceledException") {
          const existing = await findIdempotent(input.idempotencyKey);
          if (existing !== null) return { existing };
        }
        throw error;
      }
    },
  };
}
