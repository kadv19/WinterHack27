import type { DynamoDBDocumentClient } from "@aws-sdk/lib-dynamodb";
import { QueryCommand, ScanCommand } from "@aws-sdk/lib-dynamodb";
import {
  BundleSchema,
  parseItemKey,
  type Bundle,
} from "../../shared/contract";
import type { AppEnv } from "../lib/env";
import { haversineKm } from "./geo";
import { getLocation } from "./reads";

export interface SuggestionInput {
  readonly ddb: DynamoDBDocumentClient;
  readonly env: AppEnv;
  readonly itemKey: string;
  readonly pointId: string;
  readonly excludeBundleId: string;
  readonly qty: number;
}

function pickBest(candidates: readonly Bundle[]): Bundle | undefined {
  return [...candidates].sort(
    (a, b) => b.qty - a.qty || a.bundleId.localeCompare(b.bundleId),
  )[0];
}

async function queryAvailableAtPoint(
  input: SuggestionInput,
  itemType: string,
  size: string,
): Promise<Bundle[]> {
  const bundles: Bundle[] = [];
  let exclusiveStartKey: Record<string, unknown> | undefined;
  do {
    const response = await input.ddb.send(
      new QueryCommand({
        TableName: input.env.TABLE_BUNDLES,
        IndexName: "GSI1",
        KeyConditionExpression: "#pointId = :pointId AND #status = :available",
        FilterExpression:
          "#itemType = :itemType AND #size = :size AND #qty >= :qty AND #bundleId <> :excludeBundleId",
        ExpressionAttributeNames: {
          "#pointId": "pointId",
          "#status": "status",
          "#itemType": "itemType",
          "#size": "size",
          "#qty": "qty",
          "#bundleId": "bundleId",
        },
        ExpressionAttributeValues: {
          ":pointId": input.pointId,
          ":available": "AVAILABLE",
          ":itemType": itemType,
          ":size": size,
          ":qty": input.qty,
          ":excludeBundleId": input.excludeBundleId,
        },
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
  } while (exclusiveStartKey !== undefined);
  return bundles;
}

async function scanAvailable(
  input: SuggestionInput,
  itemType: string,
  size: string,
): Promise<Bundle[]> {
  const bundles: Bundle[] = [];
  let exclusiveStartKey: Record<string, unknown> | undefined;
  do {
    const response = await input.ddb.send(
      new ScanCommand({
        TableName: input.env.TABLE_BUNDLES,
        FilterExpression:
          "#status = :available AND #itemType = :itemType AND #size = :size AND #qty >= :qty AND #bundleId <> :excludeBundleId",
        ExpressionAttributeNames: {
          "#status": "status",
          "#itemType": "itemType",
          "#size": "size",
          "#qty": "qty",
          "#bundleId": "bundleId",
        },
        ExpressionAttributeValues: {
          ":available": "AVAILABLE",
          ":itemType": itemType,
          ":size": size,
          ":qty": input.qty,
          ":excludeBundleId": input.excludeBundleId,
        },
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
  } while (exclusiveStartKey !== undefined);
  return bundles;
}

export async function findNextAvailableBundle(
  input: SuggestionInput,
): Promise<Bundle | undefined> {
  const parsed = parseItemKey(input.itemKey);
  if (parsed === null) {
    return undefined;
  }
  const samePoint = await queryAvailableAtPoint(
    input,
    parsed.itemType,
    parsed.size,
  );
  if (samePoint.length > 0) {
    return pickBest(samePoint);
  }
  const candidates = await scanAvailable(input, parsed.itemType, parsed.size);
  if (candidates.length === 0) {
    return undefined;
  }
  const origin = await getLocation(input.ddb, input.env, input.pointId);
  if (origin === undefined) {
    return pickBest(candidates);
  }
  const pointDistances = new Map<string, number>();
  const scored: { bundle: Bundle; distanceKm: number }[] = [];
  for (const bundle of candidates) {
    let distanceKm = pointDistances.get(bundle.pointId);
    if (distanceKm === undefined) {
      const location = await getLocation(input.ddb, input.env, bundle.pointId);
      distanceKm =
        location === undefined
          ? Number.POSITIVE_INFINITY
          : haversineKm(origin, location);
      pointDistances.set(bundle.pointId, distanceKm);
    }
    scored.push({ bundle, distanceKm });
  }
  scored.sort(
    (a, b) =>
      a.distanceKm - b.distanceKm ||
      b.bundle.qty - a.bundle.qty ||
      a.bundle.bundleId.localeCompare(b.bundle.bundleId),
  );
  return scored[0]?.bundle;
}
