import type { DynamoDBDocumentClient } from "@aws-sdk/lib-dynamodb";
import { QueryCommand, ScanCommand } from "@aws-sdk/lib-dynamodb";
import {
  BundleSchema,
  LocationSchema,
  NeedSchema,
  ShelterStatSchema,
  parseItemKey,
  type Bundle,
  type Location,
  type Need,
  type Offer,
  type ScoreFactors,
} from "../../shared/contract";
import { OFFER_GENERATE_MAX_ATTEMPTS } from "../../shared/scoring-constants";
import type { AppEnv } from "../lib/env";
import { resolveContext, type DomainOptions } from "./context";
import { DomainConflictError, DomainNotFoundError } from "./errors";
import { createOffer, type CreateOfferInput } from "./offers";
import { scoreCandidate } from "./scoring";
import { replayIfStored, type MutationResult } from "./tx";

const DAY_MS = 86_400_000;
const FAIRNESS_WINDOW_DAYS = 7;

interface Parser<T> {
  parse(data: unknown): T;
}

export interface FindBestOfferInput {
  readonly volunteerLat: number;
  readonly volunteerLng: number;
  readonly now?: number;
}

export interface MatchCandidate {
  readonly bundle: Bundle;
  readonly need: Need;
  readonly shelter: Location;
  readonly point: Location;
  readonly qty: number;
  readonly score: number;
  readonly factors: ScoreFactors;
  readonly reason: string;
  readonly pointToShelterKm: number;
  readonly volunteerToPointKm: number;
}

export interface CreateOfferFromRankedCandidatesInput {
  readonly candidates: readonly MatchCandidate[];
  readonly volunteerId: string;
  readonly idempotencyKey: string;
}

async function scanItems<T>(
  ddb: DynamoDBDocumentClient,
  tableName: string,
  schema: Parser<T>,
): Promise<T[]> {
  const items: T[] = [];
  let exclusiveStartKey: Record<string, unknown> | undefined;
  do {
    const response = await ddb.send(
      new ScanCommand({
        TableName: tableName,
        ...(exclusiveStartKey !== undefined
          ? { ExclusiveStartKey: exclusiveStartKey }
          : {}),
      }),
    );
    for (const item of response.Items ?? []) {
      items.push(schema.parse(item));
    }
    exclusiveStartKey = response.LastEvaluatedKey as
      | Record<string, unknown>
      | undefined;
  } while (exclusiveStartKey !== undefined);
  return items;
}

async function queryBundlesAtPoint(
  ddb: DynamoDBDocumentClient,
  env: AppEnv,
  pointId: string,
  status: "AVAILABLE" | "HELD",
  now: number,
): Promise<Bundle[]> {
  const bundles: Bundle[] = [];
  let exclusiveStartKey: Record<string, unknown> | undefined;
  do {
    const names: Record<string, string> = {
      "#pointId": "pointId",
      "#status": "status",
    };
    const values: Record<string, string | number> = {
      ":pointId": pointId,
      ":status": status,
    };
    if (status === "HELD") {
      names["#holdUntil"] = "holdUntil";
      values[":now"] = now;
    }
    const response = await ddb.send(
      new QueryCommand({
        TableName: env.TABLE_BUNDLES,
        IndexName: "GSI1",
        KeyConditionExpression: "#pointId = :pointId AND #status = :status",
        ...(status === "HELD"
          ? { FilterExpression: "#holdUntil < :now" }
          : {}),
        ExpressionAttributeNames: names,
        ExpressionAttributeValues: values,
        ...(exclusiveStartKey !== undefined
          ? { ExclusiveStartKey: exclusiveStartKey }
          : {}),
      }),
    );
    for (const item of response.Items ?? []) {
      const bundle = BundleSchema.parse(item);
      if (
        status === "AVAILABLE" ||
        (bundle.holdUntil !== undefined && bundle.holdUntil < now)
      ) {
        bundles.push(bundle);
      }
    }
    exclusiveStartKey = response.LastEvaluatedKey as
      | Record<string, unknown>
      | undefined;
  } while (exclusiveStartKey !== undefined);
  return bundles;
}

async function loadBundles(
  ddb: DynamoDBDocumentClient,
  env: AppEnv,
  points: readonly Location[],
  now: number,
): Promise<Bundle[]> {
  const byId = new Map<string, Bundle>();
  for (const point of points) {
    const available = await queryBundlesAtPoint(
      ddb,
      env,
      point.id,
      "AVAILABLE",
      now,
    );
    const expiredHolds = await queryBundlesAtPoint(
      ddb,
      env,
      point.id,
      "HELD",
      now,
    );
    for (const bundle of [...available, ...expiredHolds]) {
      byId.set(bundle.bundleId, bundle);
    }
  }
  return [...byId.values()];
}

function dateKey(epochMs: number): string {
  return new Date(epochMs).toISOString().slice(0, 10);
}

function aggregateDelivered7d(
  stats: readonly {
    readonly shelterId: string;
    readonly date: string;
    readonly deliveredByItemKey: Record<string, number>;
  }[],
  now: number,
): { byShelter: Map<string, number>; average: number } {
  const today = dateKey(now);
  const cutoff = dateKey(now - (FAIRNESS_WINDOW_DAYS - 1) * DAY_MS);
  const byShelter = new Map<string, number>();
  for (const stat of stats) {
    if (stat.date < cutoff || stat.date > today) {
      continue;
    }
    const total = Object.values(stat.deliveredByItemKey).reduce(
      (sum, qty) => sum + qty,
      0,
    );
    byShelter.set(
      stat.shelterId,
      (byShelter.get(stat.shelterId) ?? 0) + total,
    );
  }
  const totals = [...byShelter.values()];
  const average =
    totals.length === 0
      ? 0
      : totals.reduce((sum, value) => sum + value, 0) / totals.length;
  return { byShelter, average };
}

export async function findBestOffer(
  input: FindBestOfferInput,
  options?: DomainOptions,
): Promise<MatchCandidate[]> {
  const resolved = resolveContext(options);
  const now = input.now ?? resolved.now;
  const [locations, needs, stats] = await Promise.all([
    scanItems(resolved.ddb, resolved.env.TABLE_LOCATIONS, LocationSchema),
    scanItems(resolved.ddb, resolved.env.TABLE_NEEDS, NeedSchema),
    scanItems(
      resolved.ddb,
      resolved.env.TABLE_SHELTER_STATS,
      ShelterStatSchema,
    ),
  ]);
  const locationById = new Map(
    locations.map((location) => [location.id, location]),
  );
  const points = locations.filter((location) => location.type === "POINT");
  const bundles = await loadBundles(resolved.ddb, resolved.env, points, now);
  const { byShelter, average } = aggregateDelivered7d(stats, now);

  const candidates: MatchCandidate[] = [];
  for (const bundle of bundles) {
    if (bundle.qty <= 0) {
      continue;
    }
    const point = locationById.get(bundle.pointId);
    if (point === undefined || point.type !== "POINT") {
      continue;
    }
    for (const need of needs) {
      const unmet = need.qtyNeeded - need.qtyAllocated;
      if (unmet <= 0) {
        continue;
      }
      const needKey = parseItemKey(need.itemKey);
      if (
        needKey === null ||
        needKey.itemType !== bundle.itemType ||
        needKey.size !== bundle.size
      ) {
        continue;
      }
      const shelter = locationById.get(need.shelterId);
      if (shelter === undefined || shelter.type !== "SHELTER") {
        continue;
      }
      const qty = Math.min(bundle.qty, unmet);
      if (qty <= 0) {
        continue;
      }
      const scored = scoreCandidate({
        bundle,
        need,
        shelter,
        point,
        volunteer: {
          lat: input.volunteerLat,
          lng: input.volunteerLng,
        },
        delivered7d: byShelter.get(shelter.id) ?? 0,
        avgDelivered7d: average,
        now,
      });
      if (scored.factors.fit <= 0) {
        continue;
      }
      candidates.push({
        bundle,
        need,
        shelter,
        point,
        qty,
        score: scored.score,
        factors: scored.factors,
        reason: scored.reason,
        pointToShelterKm: scored.pointToShelterKm,
        volunteerToPointKm: scored.volunteerToPointKm,
      });
    }
  }

  candidates.sort(
    (a, b) =>
      b.score - a.score ||
      b.factors.urgency - a.factors.urgency ||
      b.factors.proximity - a.factors.proximity ||
      a.bundle.bundleId.localeCompare(b.bundle.bundleId) ||
      a.need.shelterId.localeCompare(b.need.shelterId),
  );
  return candidates;
}

export async function createOfferFromRankedCandidates(
  input: CreateOfferFromRankedCandidatesInput,
  options?: DomainOptions,
): Promise<MutationResult<Offer>> {
  const { ddb, env, now } = resolveContext(options);
  const replay = await replayIfStored<Offer>(
    ddb,
    env,
    input.idempotencyKey,
  );
  if (replay !== undefined) {
    return replay;
  }

  let lastConflict: DomainConflictError | undefined;
  for (const candidate of input.candidates.slice(
    0,
    OFFER_GENERATE_MAX_ATTEMPTS,
  )) {
    const offerInput: CreateOfferInput = {
      bundleId: candidate.bundle.bundleId,
      shelterId: candidate.need.shelterId,
      volunteerId: input.volunteerId,
      qty: candidate.qty,
      score: candidate.score,
      reason: candidate.reason,
      factors: candidate.factors,
      idempotencyKey: input.idempotencyKey,
    };
    try {
      return await createOffer(offerInput, { ddb, env, now });
    } catch (error) {
      if (error instanceof DomainConflictError) {
        lastConflict = error;
        continue;
      }
      if (error instanceof DomainNotFoundError) {
        continue;
      }
      throw error;
    }
  }

  if (lastConflict !== undefined) {
    throw lastConflict;
  }
  throw new DomainConflictError(
    "No matching bundle is currently available",
    "NO_MATCH",
  );
}
