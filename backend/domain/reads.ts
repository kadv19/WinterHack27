import type { DynamoDBDocumentClient } from "@aws-sdk/lib-dynamodb";
import { GetCommand } from "@aws-sdk/lib-dynamodb";
import {
  AllocationSchema,
  BundleSchema,
  DecisionSchema,
  LocationSchema,
  NeedSchema,
  OfferSchema,
  ShelterStatSchema,
  StoredDecisionSchema,
  type Allocation,
  type Bundle,
  type Decision,
  type Location,
  type Need,
  type Offer,
  type ShelterStat,
  type StoredDecision,
} from "../../shared/contract";
import type { AppEnv } from "../lib/env";

interface Parser<T> {
  parse(data: unknown): T;
}

async function getItem<T>(
  ddb: DynamoDBDocumentClient,
  tableName: string,
  key: Record<string, unknown>,
  schema: Parser<T>,
): Promise<T | undefined> {
  const response = await ddb.send(
    new GetCommand({
      TableName: tableName,
      Key: key,
      ConsistentRead: true,
    }),
  );
  if (response.Item === undefined) {
    return undefined;
  }
  return schema.parse(response.Item);
}

export function getBundle(
  ddb: DynamoDBDocumentClient,
  env: AppEnv,
  bundleId: string,
): Promise<Bundle | undefined> {
  return getItem(ddb, env.TABLE_BUNDLES, { bundleId }, BundleSchema);
}

export function getNeed(
  ddb: DynamoDBDocumentClient,
  env: AppEnv,
  shelterId: string,
  itemKey: string,
): Promise<Need | undefined> {
  return getItem(
    ddb,
    env.TABLE_NEEDS,
    { shelterId, itemKey },
    NeedSchema,
  );
}

export function getOffer(
  ddb: DynamoDBDocumentClient,
  env: AppEnv,
  offerId: string,
): Promise<Offer | undefined> {
  return getItem(ddb, env.TABLE_OFFERS, { offerId }, OfferSchema);
}

export function getAllocation(
  ddb: DynamoDBDocumentClient,
  env: AppEnv,
  allocationId: string,
): Promise<Allocation | undefined> {
  return getItem(
    ddb,
    env.TABLE_ALLOCATIONS,
    { allocationId },
    AllocationSchema,
  );
}

export function getLocation(
  ddb: DynamoDBDocumentClient,
  env: AppEnv,
  id: string,
): Promise<Location | undefined> {
  return getItem(ddb, env.TABLE_LOCATIONS, { id }, LocationSchema);
}

export function getDecision(
  ddb: DynamoDBDocumentClient,
  env: AppEnv,
  decisionId: string,
): Promise<Decision | undefined> {
  return getItem(ddb, env.TABLE_DECISIONS, { decisionId }, DecisionSchema);
}

export function getStoredDecision(
  ddb: DynamoDBDocumentClient,
  env: AppEnv,
  decisionId: string,
): Promise<StoredDecision | undefined> {
  return getItem(
    ddb,
    env.TABLE_DECISIONS,
    { decisionId },
    StoredDecisionSchema,
  );
}

export function getShelterStat(
  ddb: DynamoDBDocumentClient,
  env: AppEnv,
  shelterId: string,
  date: string,
): Promise<ShelterStat | undefined> {
  return getItem(
    ddb,
    env.TABLE_SHELTER_STATS,
    { shelterId, date },
    ShelterStatSchema,
  );
}
