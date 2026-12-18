import {
  parseItemKey,
  type Bundle,
  type Need,
} from "../../shared/contract";
import { ulid } from "../lib/ids";
import { resolveContext, type DomainOptions } from "./context";
import {
  DomainConflictError,
  DomainNotFoundError,
  DomainValidationError,
} from "./errors";
import { buildEvent, eventPut } from "./events";
import { buildIdempotencyPut } from "./idempotency";
import { getBundle, getNeed } from "./reads";
import {
  executeIdempotentMutation,
  replayIfStored,
  type LabeledTransactionItem,
  type MutationResult,
} from "./tx";

export interface CreateBundleInput {
  readonly pointId: string;
  readonly itemType: Bundle["itemType"];
  readonly size: Bundle["size"];
  readonly qty: number;
  readonly actor: string;
  readonly idempotencyKey: string;
}

export interface UpdateNeedInput {
  readonly shelterId: string;
  readonly itemKey: string;
  readonly qtyNeeded: number;
  readonly deadline?: number;
  readonly actor: string;
  readonly idempotencyKey: string;
}

function assertIdempotencyKey(idempotencyKey: string): void {
  if (typeof idempotencyKey !== "string" || idempotencyKey.trim() === "") {
    throw new DomainValidationError(
      "Missing Idempotency-Key header",
      "MISSING_IDEMPOTENCY_KEY",
    );
  }
}

function assertNonNegativeInteger(value: number, field: string): void {
  if (!Number.isInteger(value) || value < 0) {
    throw new DomainValidationError(
      `${field} must be a non-negative integer`,
      "VALIDATION_ERROR",
    );
  }
}

export async function createBundle(
  input: CreateBundleInput,
  options?: DomainOptions,
): Promise<MutationResult<Bundle>> {
  const { ddb, env, now } = resolveContext(options);
  assertIdempotencyKey(input.idempotencyKey);
  assertNonNegativeInteger(input.qty, "qty");
  if (input.qty <= 0) {
    throw new DomainValidationError(
      "qty must be a positive integer",
      "VALIDATION_ERROR",
    );
  }

  const replay = await replayIfStored<Bundle>(
    ddb,
    env,
    input.idempotencyKey,
  );
  if (replay !== undefined) {
    return replay;
  }

  const bundle: Bundle = {
    bundleId: ulid(now),
    pointId: input.pointId,
    itemType: input.itemType,
    size: input.size,
    qty: input.qty,
    status: "AVAILABLE",
    lastConfirmedAt: now,
    createdAt: now,
    simulated: false,
  };

  const event = buildEvent({
    entityId: bundle.bundleId,
    type: "BUNDLE_CREATED",
    actor: input.actor,
    after: bundle,
    idempotencyKey: input.idempotencyKey,
    now,
  });

  const items: LabeledTransactionItem[] = [
    {
      label: "bundle",
      item: {
        Put: {
          TableName: env.TABLE_BUNDLES,
          Item: bundle,
        },
      },
    },
    { label: "event", item: eventPut(env.TABLE_EVENTS, event) },
    {
      label: "idempotency",
      item: buildIdempotencyPut(
        env.TABLE_IDEMPOTENCY,
        input.idempotencyKey,
        bundle,
        now,
      ),
    },
  ];

  const outcome = await executeIdempotentMutation<Bundle>({
    ddb,
    env,
    idempotencyKey: input.idempotencyKey,
    items,
    onConflict: async () =>
      new DomainConflictError(
        "Conflict while creating bundle",
        "CONFLICT",
      ),
  });
  if (outcome !== undefined) {
    return outcome;
  }
  return { result: bundle, replayed: false };
}

export async function updateNeed(
  input: UpdateNeedInput,
  options?: DomainOptions,
): Promise<MutationResult<Need>> {
  const { ddb, env, now } = resolveContext(options);
  assertIdempotencyKey(input.idempotencyKey);
  if (parseItemKey(input.itemKey) === null) {
    throw new DomainValidationError(
      "itemKey must be <itemType>#<size>",
      "VALIDATION_ERROR",
    );
  }
  assertNonNegativeInteger(input.qtyNeeded, "qtyNeeded");
  if (input.deadline !== undefined) {
    assertNonNegativeInteger(input.deadline, "deadline");
  }

  const replay = await replayIfStored<Need>(
    ddb,
    env,
    input.idempotencyKey,
  );
  if (replay !== undefined) {
    return replay;
  }

  const need = await getNeed(ddb, env, input.shelterId, input.itemKey);
  if (need === undefined) {
    throw new DomainNotFoundError("Need not found", "NEED_NOT_FOUND");
  }

  const updatedNeed: Need = {
    ...need,
    qtyNeeded: input.qtyNeeded,
    deadline: input.deadline ?? need.deadline,
    updatedAt: now,
  };

  const event = buildEvent({
    entityId: `${input.shelterId}#${input.itemKey}`,
    type: "NEED_UPDATED",
    actor: input.actor,
    before: need,
    after: updatedNeed,
    idempotencyKey: input.idempotencyKey,
    now,
  });

  const items: LabeledTransactionItem[] = [
    {
      label: "need",
      item: {
        Update: {
          TableName: env.TABLE_NEEDS,
          Key: {
            shelterId: input.shelterId,
            itemKey: input.itemKey,
          },
          UpdateExpression:
            "SET #qtyNeeded = :qtyNeeded, #deadline = :deadline, #updatedAt = :now",
          ConditionExpression:
            "attribute_exists(#shelterId) AND #updatedAt = :previousUpdatedAt AND #qtyNeeded = :previousQtyNeeded AND #qtyAllocated = :previousQtyAllocated",
          ExpressionAttributeNames: {
            "#shelterId": "shelterId",
            "#qtyNeeded": "qtyNeeded",
            "#deadline": "deadline",
            "#updatedAt": "updatedAt",
            "#qtyAllocated": "qtyAllocated",
          },
          ExpressionAttributeValues: {
            ":qtyNeeded": input.qtyNeeded,
            ":deadline": updatedNeed.deadline,
            ":now": now,
            ":previousUpdatedAt": need.updatedAt,
            ":previousQtyNeeded": need.qtyNeeded,
            ":previousQtyAllocated": need.qtyAllocated,
          },
        },
      },
    },
    { label: "event", item: eventPut(env.TABLE_EVENTS, event) },
    {
      label: "idempotency",
      item: buildIdempotencyPut(
        env.TABLE_IDEMPOTENCY,
        input.idempotencyKey,
        updatedNeed,
        now,
      ),
    },
  ];

  const outcome = await executeIdempotentMutation<Need>({
    ddb,
    env,
    idempotencyKey: input.idempotencyKey,
    items,
    onConflict: async () => {
      const fresh = await getNeed(ddb, env, input.shelterId, input.itemKey);
      if (fresh === undefined) {
        throw new DomainNotFoundError("Need not found", "NEED_NOT_FOUND");
      }
      return new DomainConflictError(
        "Need changed concurrently",
        "NEED_CONFLICT",
        fresh,
      );
    },
  });
  if (outcome !== undefined) {
    return outcome;
  }
  return { result: updatedNeed, replayed: false };
}

