import { PutCommand } from "@aws-sdk/lib-dynamodb";
import { RECOUNT_AFTER_MS } from "../../shared/scoring-constants";
import { resolveContext, type DomainOptions } from "./context";
import { buildEvent } from "./events";
import { listBundles } from "./queries";

export interface FreshnessSweepResult {
  readonly scanned: number;
  readonly requested: number;
}

export async function sweepFreshness(
  options?: DomainOptions,
): Promise<FreshnessSweepResult> {
  const { ddb, env, now } = resolveContext(options);
  const bundles = await listBundles({}, { ddb, env, now });
  let requested = 0;

  for (const bundle of bundles) {
    const ageMs = now - bundle.lastConfirmedAt;
    if (ageMs <= RECOUNT_AFTER_MS) {
      continue;
    }
    const event = buildEvent({
      entityId: bundle.bundleId,
      type: "RECOUNT_REQUESTED",
      actor: "system",
      before: {
        lastConfirmedAt: bundle.lastConfirmedAt,
        status: bundle.status,
        qty: bundle.qty,
      },
      after: {
        ageMs,
        thresholdMs: RECOUNT_AFTER_MS,
        status: bundle.status,
        qty: bundle.qty,
      },
      now,
    });
    await ddb.send(
      new PutCommand({
        TableName: env.TABLE_EVENTS,
        Item: { ...event },
      }),
    );
    requested += 1;
  }

  return { scanned: bundles.length, requested };
}
