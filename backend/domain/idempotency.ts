import type {
  DynamoDBDocumentClient,
  TransactWriteItem,
} from "@aws-sdk/lib-dynamodb";
import { GetCommand } from "@aws-sdk/lib-dynamodb";

export const IDEMPOTENCY_TTL_SECONDS = 24 * 60 * 60;

export function buildIdempotencyPut(
  tableName: string,
  key: string,
  result: unknown,
  now: number,
): TransactWriteItem {
  return {
    Put: {
      TableName: tableName,
      Item: {
        key,
        result,
        createdAt: now,
        ttl: Math.floor(now / 1000) + IDEMPOTENCY_TTL_SECONDS,
      },
      ConditionExpression: "attribute_not_exists(#key)",
      ExpressionAttributeNames: { "#key": "key" },
    },
  };
}

export type StoredIdempotencyResult<T> =
  | { readonly found: false }
  | { readonly found: true; readonly result: T };

export async function readIdempotencyResult<T>(
  ddb: DynamoDBDocumentClient,
  tableName: string,
  key: string,
): Promise<StoredIdempotencyResult<T>> {
  const response = await ddb.send(
    new GetCommand({
      TableName: tableName,
      Key: { key },
      ConsistentRead: true,
    }),
  );
  if (response.Item === undefined) {
    return { found: false };
  }
  return { found: true, result: response.Item.result as T };
}
