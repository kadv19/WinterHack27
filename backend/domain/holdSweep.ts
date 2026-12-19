import { ScanCommand } from "@aws-sdk/lib-dynamodb";
import { BundleSchema, type Bundle } from "../../shared/contract";
import { resolveContext, type DomainOptions } from "./context";
import { releaseHold, type ReleaseHoldReason } from "./offers";

export interface SweepExpiredHoldsResult {
  readonly scanned: number;
  readonly released: number;
  readonly results: readonly {
    readonly bundleId: string;
    readonly offerId: string | undefined;
    readonly released: boolean;
    readonly reason: ReleaseHoldReason | "MISSING_OFFER_ID";
  }[];
}

async function scanExpiredHeldBundles(
  ddb: NonNullable<DomainOptions["ddb"]>,
  tableName: string,
  now: number,
): Promise<Bundle[]> {
  const bundles: Bundle[] = [];
  let exclusiveStartKey: Record<string, unknown> | undefined;
  do {
    const response = await ddb.send(
      new ScanCommand({
        TableName: tableName,
        FilterExpression: "#status = :held AND #holdUntil < :now",
        ExpressionAttributeNames: {
          "#status": "status",
          "#holdUntil": "holdUntil",
        },
        ExpressionAttributeValues: {
          ":held": "HELD",
          ":now": now,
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

export async function sweepExpiredHolds(
  options?: DomainOptions,
): Promise<SweepExpiredHoldsResult> {
  const { ddb, env, now } = resolveContext(options);
  const bundles = await scanExpiredHeldBundles(
    ddb,
    env.TABLE_BUNDLES,
    now,
  );
  const results: {
    bundleId: string;
    offerId: string | undefined;
    released: boolean;
    reason: ReleaseHoldReason | "MISSING_OFFER_ID";
  }[] = [];

  for (const bundle of bundles) {
    if (bundle.offerId === undefined) {
      results.push({
        bundleId: bundle.bundleId,
        offerId: undefined,
        released: false,
        reason: "MISSING_OFFER_ID",
      });
      continue;
    }
    const released = await releaseHold(
      { offerId: bundle.offerId },
      { ddb, env, now },
    );
    results.push({
      bundleId: bundle.bundleId,
      offerId: bundle.offerId,
      released: released.released,
      reason: released.reason,
    });
  }

  return {
    scanned: bundles.length,
    released: results.filter((result) => result.released).length,
    results,
  };
}
