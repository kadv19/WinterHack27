import { ScanCommand } from "@aws-sdk/lib-dynamodb";
import {
  AllocationSchema,
  EventSchema,
  type Allocation,
  type Event,
  type ImpactStats,
} from "../../shared/contract";
import type { AppEnv } from "../lib/env";
import { resolveContext, type DomainOptions } from "./context";

async function scanAllocations(
  ddb: NonNullable<DomainOptions["ddb"]>,
  env: AppEnv,
): Promise<Allocation[]> {
  const allocations: Allocation[] = [];
  let exclusiveStartKey: Record<string, unknown> | undefined;
  do {
    const response = await ddb.send(
      new ScanCommand({
        TableName: env.TABLE_ALLOCATIONS,
        ...(exclusiveStartKey !== undefined
          ? { ExclusiveStartKey: exclusiveStartKey }
          : {}),
      }),
    );
    for (const item of response.Items ?? []) {
      allocations.push(AllocationSchema.parse(item));
    }
    exclusiveStartKey = response.LastEvaluatedKey as
      | Record<string, unknown>
      | undefined;
  } while (exclusiveStartKey !== undefined);
  return allocations;
}

async function scanEvents(
  ddb: NonNullable<DomainOptions["ddb"]>,
  env: AppEnv,
): Promise<Event[]> {
  const events: Event[] = [];
  let exclusiveStartKey: Record<string, unknown> | undefined;
  do {
    const response = await ddb.send(
      new ScanCommand({
        TableName: env.TABLE_EVENTS,
        ...(exclusiveStartKey !== undefined
          ? { ExclusiveStartKey: exclusiveStartKey }
          : {}),
      }),
    );
    for (const item of response.Items ?? []) {
      events.push(EventSchema.parse(item));
    }
    exclusiveStartKey = response.LastEvaluatedKey as
      | Record<string, unknown>
      | undefined;
  } while (exclusiveStartKey !== undefined);
  return events;
}

export async function getImpactStats(
  options?: DomainOptions,
): Promise<ImpactStats> {
  const { ddb, env } = resolveContext(options);
  const [allocations, events] = await Promise.all([
    scanAllocations(ddb, env),
    scanEvents(ddb, env),
  ]);

  let itemsDelivered = 0;
  const sheltersServed = new Set<string>();
  for (const allocation of allocations) {
    if (allocation.status !== "DELIVERED") {
      continue;
    }
    itemsDelivered += allocation.qty;
    if (allocation.qty > 0) {
      sheltersServed.add(allocation.shelterId);
    }
  }

  let conflictsPrevented = 0;
  let reroutesHandled = 0;
  let holdsExpired = 0;
  for (const event of events) {
    if (event.type === "CONFLICT_PREVENTED") {
      conflictsPrevented += 1;
    } else if (event.type === "REROUTE_EXECUTED") {
      reroutesHandled += 1;
    } else if (event.type === "HOLD_EXPIRED") {
      holdsExpired += 1;
    }
  }

  return {
    itemsDelivered,
    sheltersServed: sheltersServed.size,
    conflictsPrevented,
    reroutesHandled,
    holdsExpired,
  };
}
