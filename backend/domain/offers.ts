import type { TransactWriteItem } from "@aws-sdk/lib-dynamodb";
import {
  itemKey as makeItemKey,
  type Allocation,
  type Bundle,
  type Need,
  type Offer,
  type ShelterStat,
} from "../../shared/contract";
import { ulid } from "../lib/ids";
import { resolveContext, type DomainOptions } from "./context";
import {
  DomainConflictError,
  DomainForbiddenError,
  DomainNotFoundError,
  DomainValidationError,
} from "./errors";
import { buildEvent, eventPut } from "./events";
import { buildIdempotencyPut } from "./idempotency";
import {
  getAllocation,
  getBundle,
  getNeed,
  getOffer,
  getShelterStat,
} from "./reads";
import { findNextAvailableBundle } from "./suggestions";
import {
  executeIdempotentMutation,
  executeTransaction,
  replayIfStored,
  TransactionConflictError,
  type LabeledTransactionItem,
  type MutationResult,
} from "./tx";

export interface CreateOfferInput {
  readonly bundleId: string;
  readonly shelterId: string;
  readonly volunteerId: string;
  readonly qty: number;
  readonly score: number;
  readonly reason: string;
  readonly idempotencyKey: string;
  readonly factors?: Offer["factors"];
}

export interface AcceptOfferInput {
  readonly offerId: string;
  readonly volunteerId: string;
  readonly idempotencyKey: string;
}

export interface DeclineOfferInput {
  readonly offerId: string;
  readonly volunteerId: string;
  readonly idempotencyKey: string;
}

export interface ReleaseHoldInput {
  readonly offerId: string;
}

export type ReleaseHoldReason =
  | "RELEASED"
  | "ALREADY_ACCEPTED"
  | "ALREADY_RELEASED"
  | "NOT_FOUND"
  | "CONFLICT";

export interface ReleaseHoldResult {
  readonly released: boolean;
  readonly reason: ReleaseHoldReason;
  readonly offerId: string;
  readonly fresh?: Offer;
}

export interface PickupAllocationInput {
  readonly allocationId: string;
  readonly volunteerId: string;
  readonly idempotencyKey: string;
}

export interface DeliverAllocationInput {
  readonly allocationId: string;
  readonly volunteerId: string;
  readonly idempotencyKey: string;
}

export interface ConfirmBundleCountInput {
  readonly bundleId: string;
  readonly qty: number;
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

function assertPositiveQty(qty: number): void {
  if (!Number.isInteger(qty) || qty <= 0) {
    throw new DomainValidationError(
      "qty must be a positive integer",
      "VALIDATION_ERROR",
    );
  }
}

function assertNonNegativeQty(qty: number): void {
  if (!Number.isInteger(qty) || qty < 0) {
    throw new DomainValidationError(
      "qty must be a non-negative integer",
      "VALIDATION_ERROR",
    );
  }
}

function dateKey(epochMs: number): string {
  return new Date(epochMs).toISOString().slice(0, 10);
}

function withoutHeldFields(bundle: Bundle): Bundle {
  const {
    heldBy: _heldBy,
    holdUntil: _holdUntil,
    allocationId: _allocationId,
    ...rest
  } = bundle;
  return rest;
}

function availableBundle(bundle: Bundle): Bundle {
  const { heldBy: _heldBy, holdUntil: _holdUntil, offerId: _offerId, allocationId: _allocationId, ...rest } = bundle;
  return { ...rest, status: "AVAILABLE" };
}

async function conflictForBundle(
  ddb: Parameters<typeof getBundle>[0],
  env: Parameters<typeof getBundle>[1],
  bundleId: string,
  itemKey: string,
  qty: number,
): Promise<DomainConflictError> {
  const fresh = await getBundle(ddb, env, bundleId);
  const suggestion =
    fresh === undefined
      ? undefined
      : await findNextAvailableBundle({
          ddb,
          env,
          itemKey,
          pointId: fresh.pointId,
          excludeBundleId: fresh.bundleId,
          qty,
        });
  return new DomainConflictError(
    "Bundle is no longer available",
    "BUNDLE_UNAVAILABLE",
    fresh,
    suggestion,
  );
}

export async function createOffer(
  input: CreateOfferInput,
  options?: DomainOptions,
): Promise<MutationResult<Offer>> {
  const { ddb, env, now } = resolveContext(options);
  assertIdempotencyKey(input.idempotencyKey);
  assertPositiveQty(input.qty);

  const replay = await replayIfStored<Offer>(
    ddb,
    env,
    input.idempotencyKey,
  );
  if (replay !== undefined) {
    return replay;
  }

  const bundle = await getBundle(ddb, env, input.bundleId);
  if (bundle === undefined) {
    throw new DomainNotFoundError("Bundle not found", "BUNDLE_NOT_FOUND");
  }
  const needKey = makeItemKey(bundle.itemType, bundle.size);
  const need = await getNeed(ddb, env, input.shelterId, needKey);
  if (need === undefined) {
    throw new DomainNotFoundError("Need not found", "NEED_NOT_FOUND");
  }

  const holdUntil = now + env.HOLD_SECONDS * 1000;
  const offerId = ulid(now);
  const offer: Offer = {
    offerId,
    volunteerId: input.volunteerId,
    bundleId: input.bundleId,
    shelterId: input.shelterId,
    itemKey: needKey,
    qty: input.qty,
    score: input.score,
    reason: input.reason,
    ...(input.factors !== undefined ? { factors: input.factors } : {}),
    status: "PENDING",
    expiresAt: holdUntil,
    createdAt: now,
    simulated: false,
  };

  let oldOffer: Offer | undefined;
  if (
    bundle.status === "HELD" &&
    bundle.holdUntil !== undefined &&
    bundle.holdUntil < now &&
    bundle.offerId !== undefined
  ) {
    const candidate = await getOffer(ddb, env, bundle.offerId);
    if (
      candidate !== undefined &&
      candidate.status === "PENDING" &&
      candidate.expiresAt <= now
    ) {
      oldOffer = candidate;
    }
  }

  let oldNeed: Need | undefined;
  const sameNeed =
    oldOffer !== undefined &&
    oldOffer.shelterId === input.shelterId &&
    oldOffer.itemKey === needKey;
  if (oldOffer !== undefined && !sameNeed) {
    oldNeed = await getNeed(ddb, env, oldOffer.shelterId, oldOffer.itemKey);
    if (oldNeed === undefined) {
      throw new DomainConflictError(
        "Previous offer need not found",
        "NEED_UNAVAILABLE",
      );
    }
  }

  const items: LabeledTransactionItem[] = [];
  const expiredOffer =
    oldOffer === undefined
      ? undefined
      : { ...oldOffer, status: "EXPIRED" as const };

  if (oldOffer !== undefined && expiredOffer !== undefined) {
    items.push({
      label: "oldOffer",
      item: {
        Update: {
          TableName: env.TABLE_OFFERS,
          Key: { offerId: oldOffer.offerId },
          UpdateExpression: "SET #status = :expired",
          ConditionExpression:
            "#status = :pending AND #expiresAt <= :now",
          ExpressionAttributeNames: {
            "#status": "status",
            "#expiresAt": "expiresAt",
          },
          ExpressionAttributeValues: {
            ":expired": "EXPIRED",
            ":pending": "PENDING",
            ":now": now,
          },
        },
      },
    });
  }

  let oldNeedAfter: Need | undefined;
  if (oldOffer !== undefined && oldNeed !== undefined) {
    oldNeedAfter = {
      ...oldNeed,
      qtyAllocated: oldNeed.qtyAllocated - oldOffer.qty,
      updatedAt: now,
    };
    items.push({
      label: "oldNeed",
      item: {
        Update: {
          TableName: env.TABLE_NEEDS,
          Key: {
            shelterId: oldNeed.shelterId,
            itemKey: oldNeed.itemKey,
          },
          UpdateExpression:
            "SET #qtyAllocated = #qtyAllocated - :oldQty, #updatedAt = :now",
          ConditionExpression:
            "attribute_exists(#shelterId) AND #qtyAllocated >= :oldQty",
          ExpressionAttributeNames: {
            "#shelterId": "shelterId",
            "#qtyAllocated": "qtyAllocated",
            "#updatedAt": "updatedAt",
          },
          ExpressionAttributeValues: {
            ":oldQty": oldOffer.qty,
            ":now": now,
          },
        },
      },
    });
  }

  const bundleBase = withoutHeldFields(bundle);
  const bundleAfter: Bundle = {
    ...bundleBase,
    status: "HELD",
    heldBy: input.volunteerId,
    holdUntil,
    offerId,
  };
  items.push({
    label: "bundle",
    item: {
      Update: {
        TableName: env.TABLE_BUNDLES,
        Key: { bundleId: input.bundleId },
        UpdateExpression:
          "SET #status = :held, #heldBy = :volunteerId, #holdUntil = :holdUntil, #offerId = :offerId REMOVE #allocationId",
        ConditionExpression:
          "(#status = :available OR (#status = :held AND #holdUntil < :now)) AND #qty >= :qty",
        ExpressionAttributeNames: {
          "#status": "status",
          "#heldBy": "heldBy",
          "#holdUntil": "holdUntil",
          "#offerId": "offerId",
          "#allocationId": "allocationId",
          "#qty": "qty",
        },
        ExpressionAttributeValues: {
          ":held": "HELD",
          ":available": "AVAILABLE",
          ":volunteerId": input.volunteerId,
          ":holdUntil": holdUntil,
          ":offerId": offerId,
          ":now": now,
          ":qty": input.qty,
        },
      },
    },
  });

  let needAfter: Need;
  if (sameNeed && oldOffer !== undefined) {
    const netDelta = input.qty - oldOffer.qty;
    const maxQtyAllocated = need.qtyNeeded - netDelta;
    const conditionParts = [
      "attribute_exists(#shelterId)",
      "#qtyNeeded = :expectedQtyNeeded",
      "#qtyAllocated <= :maxQtyAllocated",
    ];
    const values: Record<string, number> = {
      ":netDelta": netDelta,
      ":now": now,
      ":expectedQtyNeeded": need.qtyNeeded,
      ":maxQtyAllocated": maxQtyAllocated,
    };
    if (netDelta < 0) {
      conditionParts.push("#qtyAllocated >= :minQtyAllocated");
      values[":minQtyAllocated"] = -netDelta;
    }
    needAfter = {
      ...need,
      qtyAllocated: need.qtyAllocated + netDelta,
      updatedAt: now,
    };
    items.push({
      label: "need",
      item: {
        Update: {
          TableName: env.TABLE_NEEDS,
          Key: { shelterId: input.shelterId, itemKey: needKey },
          UpdateExpression:
            "SET #qtyAllocated = #qtyAllocated + :netDelta, #updatedAt = :now",
          ConditionExpression: conditionParts.join(" AND "),
          ExpressionAttributeNames: {
            "#shelterId": "shelterId",
            "#qtyNeeded": "qtyNeeded",
            "#qtyAllocated": "qtyAllocated",
            "#updatedAt": "updatedAt",
          },
          ExpressionAttributeValues: values,
        },
      },
    });
  } else {
    const maxQtyAllocated = need.qtyNeeded - input.qty;
    needAfter = {
      ...need,
      qtyAllocated: need.qtyAllocated + input.qty,
      updatedAt: now,
    };
    items.push({
      label: "need",
      item: {
        Update: {
          TableName: env.TABLE_NEEDS,
          Key: { shelterId: input.shelterId, itemKey: needKey },
          UpdateExpression:
            "SET #qtyAllocated = #qtyAllocated + :qty, #updatedAt = :now",
          ConditionExpression:
            "attribute_exists(#shelterId) AND #qtyNeeded = :expectedQtyNeeded AND #qtyAllocated <= :maxQtyAllocated",
          ExpressionAttributeNames: {
            "#shelterId": "shelterId",
            "#qtyNeeded": "qtyNeeded",
            "#qtyAllocated": "qtyAllocated",
            "#updatedAt": "updatedAt",
          },
          ExpressionAttributeValues: {
            ":qty": input.qty,
            ":now": now,
            ":expectedQtyNeeded": need.qtyNeeded,
            ":maxQtyAllocated": maxQtyAllocated,
          },
        },
      },
    });
  }

  items.push({
    label: "offer",
    item: {
      Put: {
        TableName: env.TABLE_OFFERS,
        Item: offer,
      },
    },
  });

  if (oldOffer !== undefined && expiredOffer !== undefined) {
    const oldEvent = buildEvent({
      entityId: oldOffer.offerId,
      type: "OFFER_EXPIRED",
      actor: "system",
      before: oldOffer,
      after: expiredOffer,
      now,
    });
    items.push({
      label: "event",
      item: eventPut(env.TABLE_EVENTS, oldEvent),
    });
  }

  const createdEvent = buildEvent({
    entityId: offer.offerId,
    type: "OFFER_CREATED",
    actor: input.volunteerId,
    before: { bundle, need },
    after: {
      offer,
      bundle: bundleAfter,
      need: needAfter,
      ...(oldOffer !== undefined ? { previousOffer: expiredOffer } : {}),
      ...(oldNeed !== undefined && oldNeedAfter !== undefined
        ? { previousNeed: { before: oldNeed, after: oldNeedAfter } }
        : {}),
    },
    idempotencyKey: input.idempotencyKey,
    now,
  });
  items.push({
    label: "event",
    item: eventPut(env.TABLE_EVENTS, createdEvent),
  });

  items.push({
    label: "idempotency",
    item: buildIdempotencyPut(
      env.TABLE_IDEMPOTENCY,
      input.idempotencyKey,
      offer,
      now,
    ),
  });

  const outcome = await executeIdempotentMutation<Offer>({
    ddb,
    env,
    idempotencyKey: input.idempotencyKey,
    items,
    onConflict: async (failedLabel) => {
      if (failedLabel === "need") {
        const fresh = await getNeed(ddb, env, input.shelterId, needKey);
        return new DomainConflictError(
          "Need does not have enough unmet quantity",
          "NEED_UNAVAILABLE",
          fresh,
        );
      }
      if (failedLabel === "oldNeed") {
        const fresh =
          oldOffer === undefined
            ? undefined
            : await getNeed(
                ddb,
                env,
                oldOffer.shelterId,
                oldOffer.itemKey,
              );
        return new DomainConflictError(
          "Previous hold could not be released",
          "NEED_UNAVAILABLE",
          fresh,
        );
      }
      if (failedLabel === "oldOffer") {
        const fresh =
          oldOffer === undefined
            ? undefined
            : await getOffer(ddb, env, oldOffer.offerId);
        return new DomainConflictError(
          "Offer state changed concurrently",
          "OFFER_CONFLICT",
          fresh,
        );
      }
      if (failedLabel === "bundle" || failedLabel === "unknown") {
        return conflictForBundle(
          ddb,
          env,
          input.bundleId,
          needKey,
          input.qty,
        );
      }
      const fresh = await getBundle(ddb, env, input.bundleId);
      return new DomainConflictError(
        "Conflict while creating offer",
        "CONFLICT",
        fresh,
      );
    },
  });
  if (outcome !== undefined) {
    return outcome;
  }
  return { result: offer, replayed: false };
}

export async function acceptOffer(
  input: AcceptOfferInput,
  options?: DomainOptions,
): Promise<MutationResult<Allocation>> {
  const { ddb, env, now } = resolveContext(options);
  assertIdempotencyKey(input.idempotencyKey);

  const replay = await replayIfStored<Allocation>(
    ddb,
    env,
    input.idempotencyKey,
  );
  if (replay !== undefined) {
    return replay;
  }

  const offer = await getOffer(ddb, env, input.offerId);
  if (offer === undefined) {
    throw new DomainNotFoundError("Offer not found", "OFFER_NOT_FOUND");
  }
  if (offer.volunteerId !== input.volunteerId) {
    throw new DomainForbiddenError(
      "You can only accept your own offers",
      "FORBIDDEN",
    );
  }
  if (offer.expiresAt <= now) {
    throw new DomainConflictError(
      "Offer has expired",
      "OFFER_EXPIRED",
      offer,
    );
  }
  if (offer.status !== "PENDING") {
    throw new DomainConflictError(
      "Offer is no longer pending",
      "OFFER_NOT_PENDING",
      offer,
    );
  }
  const bundle = await getBundle(ddb, env, offer.bundleId);
  if (bundle === undefined) {
    throw new DomainNotFoundError("Bundle not found", "BUNDLE_NOT_FOUND");
  }

  const allocationId = ulid(now);
  const allocation: Allocation = {
    allocationId,
    bundleId: offer.bundleId,
    offerId: offer.offerId,
    shelterId: offer.shelterId,
    itemKey: offer.itemKey,
    qty: offer.qty,
    volunteerId: offer.volunteerId,
    pickupPointId: bundle.pointId,
    status: "CLAIMED",
    createdAt: now,
    updatedAt: now,
    simulated: false,
  };
  const acceptedOffer: Offer = { ...offer, status: "ACCEPTED" };
  const bundleBase = withoutHeldFields(bundle);
  const claimedBundle: Bundle = {
    ...bundleBase,
    status: "CLAIMED",
    allocationId,
  };

  const items: LabeledTransactionItem[] = [
    {
      label: "offer",
      item: {
        Update: {
          TableName: env.TABLE_OFFERS,
          Key: { offerId: offer.offerId },
          UpdateExpression: "SET #status = :accepted",
          ConditionExpression:
            "#status = :pending AND #volunteerId = :volunteerId AND #expiresAt > :now",
          ExpressionAttributeNames: {
            "#status": "status",
            "#volunteerId": "volunteerId",
            "#expiresAt": "expiresAt",
          },
          ExpressionAttributeValues: {
            ":accepted": "ACCEPTED",
            ":pending": "PENDING",
            ":volunteerId": input.volunteerId,
            ":now": now,
          },
        },
      },
    },
    {
      label: "bundle",
      item: {
        Update: {
          TableName: env.TABLE_BUNDLES,
          Key: { bundleId: offer.bundleId },
          UpdateExpression:
            "SET #status = :claimed, #allocationId = :allocationId REMOVE #heldBy, #holdUntil",
          ConditionExpression:
            "#status = :held AND #heldBy = :volunteerId AND #holdUntil > :now AND #offerId = :offerId AND #qty >= :qty",
          ExpressionAttributeNames: {
            "#status": "status",
            "#allocationId": "allocationId",
            "#heldBy": "heldBy",
            "#holdUntil": "holdUntil",
            "#offerId": "offerId",
            "#qty": "qty",
          },
          ExpressionAttributeValues: {
            ":claimed": "CLAIMED",
            ":allocationId": allocationId,
            ":held": "HELD",
            ":volunteerId": input.volunteerId,
            ":now": now,
            ":offerId": offer.offerId,
            ":qty": offer.qty,
          },
        },
      },
    },
    {
      label: "allocation",
      item: {
        Put: {
          TableName: env.TABLE_ALLOCATIONS,
          Item: allocation,
        },
      },
    },
  ];

  const offerEvent = buildEvent({
    entityId: offer.offerId,
    type: "OFFER_ACCEPTED",
    actor: input.volunteerId,
    before: offer,
    after: acceptedOffer,
    idempotencyKey: input.idempotencyKey,
    now,
  });
  items.push({ label: "event", item: eventPut(env.TABLE_EVENTS, offerEvent) });

  const allocationEvent = buildEvent({
    entityId: allocation.allocationId,
    type: "ALLOCATION_CREATED",
    actor: input.volunteerId,
    after: allocation,
    idempotencyKey: input.idempotencyKey,
    now,
  });
  items.push({
    label: "event",
    item: eventPut(env.TABLE_EVENTS, allocationEvent),
  });

  items.push({
    label: "idempotency",
    item: buildIdempotencyPut(
      env.TABLE_IDEMPOTENCY,
      input.idempotencyKey,
      allocation,
      now,
    ),
  });

  const outcome = await executeIdempotentMutation<Allocation>({
    ddb,
    env,
    idempotencyKey: input.idempotencyKey,
    items,
    onConflict: async (failedLabel) => {
      if (failedLabel === "bundle") {
        return conflictForBundle(
          ddb,
          env,
          offer.bundleId,
          offer.itemKey,
          offer.qty,
        );
      }
      const fresh = await getOffer(ddb, env, offer.offerId);
      if (fresh === undefined) {
        return new DomainConflictError(
          "Offer no longer exists",
          "OFFER_NOT_PENDING",
        );
      }
      if (fresh.expiresAt <= now) {
        return new DomainConflictError(
          "Offer has expired",
          "OFFER_EXPIRED",
          fresh,
        );
      }
      if (fresh.status !== "PENDING") {
        return new DomainConflictError(
          "Offer is no longer pending",
          "OFFER_NOT_PENDING",
          fresh,
        );
      }
      return new DomainConflictError(
        "Offer changed concurrently",
        "OFFER_CONFLICT",
        fresh,
      );
    },
  });
  if (outcome !== undefined) {
    return outcome;
  }
  return { result: allocation, replayed: false };
}

export async function declineOffer(
  input: DeclineOfferInput,
  options?: DomainOptions,
): Promise<MutationResult<Offer>> {
  const { ddb, env, now } = resolveContext(options);
  assertIdempotencyKey(input.idempotencyKey);

  const replay = await replayIfStored<Offer>(
    ddb,
    env,
    input.idempotencyKey,
  );
  if (replay !== undefined) {
    return replay;
  }

  const offer = await getOffer(ddb, env, input.offerId);
  if (offer === undefined) {
    throw new DomainNotFoundError("Offer not found", "OFFER_NOT_FOUND");
  }
  if (offer.volunteerId !== input.volunteerId) {
    throw new DomainForbiddenError(
      "You can only decline your own offers",
      "FORBIDDEN",
    );
  }
  if (offer.status !== "PENDING") {
    throw new DomainConflictError(
      "Offer is no longer pending",
      "OFFER_NOT_PENDING",
      offer,
    );
  }
  const bundle = await getBundle(ddb, env, offer.bundleId);
  if (bundle === undefined) {
    throw new DomainNotFoundError("Bundle not found", "BUNDLE_NOT_FOUND");
  }
  const need = await getNeed(ddb, env, offer.shelterId, offer.itemKey);
  if (need === undefined) {
    throw new DomainNotFoundError("Need not found", "NEED_NOT_FOUND");
  }

  const declinedOffer: Offer = { ...offer, status: "DECLINED" };
  const releasedBundle = availableBundle(bundle);
  const needAfter: Need = {
    ...need,
    qtyAllocated: need.qtyAllocated - offer.qty,
    updatedAt: now,
  };

  const items: LabeledTransactionItem[] = [
    {
      label: "offer",
      item: {
        Update: {
          TableName: env.TABLE_OFFERS,
          Key: { offerId: offer.offerId },
          UpdateExpression: "SET #status = :declined",
          ConditionExpression:
            "#status = :pending AND #volunteerId = :volunteerId",
          ExpressionAttributeNames: {
            "#status": "status",
            "#volunteerId": "volunteerId",
          },
          ExpressionAttributeValues: {
            ":declined": "DECLINED",
            ":pending": "PENDING",
            ":volunteerId": input.volunteerId,
          },
        },
      },
    },
    {
      label: "bundle",
      item: {
        Update: {
          TableName: env.TABLE_BUNDLES,
          Key: { bundleId: offer.bundleId },
          UpdateExpression:
            "SET #status = :available REMOVE #heldBy, #holdUntil, #offerId, #allocationId",
          ConditionExpression:
            "#status = :held AND #offerId = :offerId AND #heldBy = :volunteerId",
          ExpressionAttributeNames: {
            "#status": "status",
            "#heldBy": "heldBy",
            "#holdUntil": "holdUntil",
            "#offerId": "offerId",
            "#allocationId": "allocationId",
          },
          ExpressionAttributeValues: {
            ":available": "AVAILABLE",
            ":held": "HELD",
            ":offerId": offer.offerId,
            ":volunteerId": input.volunteerId,
          },
        },
      },
    },
    {
      label: "need",
      item: {
        Update: {
          TableName: env.TABLE_NEEDS,
          Key: { shelterId: offer.shelterId, itemKey: offer.itemKey },
          UpdateExpression:
            "SET #qtyAllocated = #qtyAllocated - :qty, #updatedAt = :now",
          ConditionExpression:
            "attribute_exists(#shelterId) AND #qtyAllocated >= :qty",
          ExpressionAttributeNames: {
            "#shelterId": "shelterId",
            "#qtyAllocated": "qtyAllocated",
            "#updatedAt": "updatedAt",
          },
          ExpressionAttributeValues: {
            ":qty": offer.qty,
            ":now": now,
          },
        },
      },
    },
  ];

  const event = buildEvent({
    entityId: offer.offerId,
    type: "OFFER_DECLINED",
    actor: input.volunteerId,
    before: { offer, bundle, need },
    after: {
      offer: declinedOffer,
      bundle: releasedBundle,
      need: needAfter,
    },
    idempotencyKey: input.idempotencyKey,
    now,
  });
  items.push({ label: "event", item: eventPut(env.TABLE_EVENTS, event) });
  items.push({
    label: "idempotency",
    item: buildIdempotencyPut(
      env.TABLE_IDEMPOTENCY,
      input.idempotencyKey,
      declinedOffer,
      now,
    ),
  });

  const outcome = await executeIdempotentMutation<Offer>({
    ddb,
    env,
    idempotencyKey: input.idempotencyKey,
    items,
    onConflict: async (failedLabel) => {
      if (failedLabel === "bundle") {
        const fresh = await getBundle(ddb, env, offer.bundleId);
        return new DomainConflictError(
          "Bundle hold is no longer valid",
          "BUNDLE_UNAVAILABLE",
          fresh,
        );
      }
      if (failedLabel === "need") {
        const fresh = await getNeed(
          ddb,
          env,
          offer.shelterId,
          offer.itemKey,
        );
        return new DomainConflictError(
          "Need changed concurrently",
          "NEED_UNAVAILABLE",
          fresh,
        );
      }
      const fresh = await getOffer(ddb, env, offer.offerId);
      return new DomainConflictError(
        "Offer is no longer pending",
        "OFFER_NOT_PENDING",
        fresh,
      );
    },
  });
  if (outcome !== undefined) {
    return outcome;
  }
  return { result: declinedOffer, replayed: false };
}

export async function releaseHold(
  input: ReleaseHoldInput,
  options?: DomainOptions,
): Promise<ReleaseHoldResult> {
  const { ddb, env, now } = resolveContext(options);
  const offer = await getOffer(ddb, env, input.offerId);
  if (offer === undefined) {
    return { released: false, reason: "NOT_FOUND", offerId: input.offerId };
  }
  if (offer.status === "ACCEPTED") {
    return {
      released: false,
      reason: "ALREADY_ACCEPTED",
      offerId: input.offerId,
    };
  }
  if (offer.status !== "PENDING") {
    return {
      released: false,
      reason: "ALREADY_RELEASED",
      offerId: input.offerId,
    };
  }

  const bundle = await getBundle(ddb, env, offer.bundleId);
  const need = await getNeed(ddb, env, offer.shelterId, offer.itemKey);
  const bundleHeldByOffer =
    bundle !== undefined &&
    bundle.status === "HELD" &&
    bundle.offerId === offer.offerId;

  const expiredOffer: Offer = { ...offer, status: "EXPIRED" };
  const releasedBundle =
    bundle === undefined
      ? undefined
      : bundleHeldByOffer
        ? availableBundle(bundle)
        : bundle;
  const needAfter =
    need === undefined
      ? undefined
      : {
          ...need,
          qtyAllocated: need.qtyAllocated - offer.qty,
          updatedAt: now,
        };

  const items: LabeledTransactionItem[] = [
    {
      label: "offer",
      item: {
        Update: {
          TableName: env.TABLE_OFFERS,
          Key: { offerId: offer.offerId },
          UpdateExpression: "SET #status = :expired",
          ConditionExpression: "#status = :pending",
          ExpressionAttributeNames: { "#status": "status" },
          ExpressionAttributeValues: {
            ":expired": "EXPIRED",
            ":pending": "PENDING",
          },
        },
      },
    },
  ];

  if (bundleHeldByOffer && bundle !== undefined) {
    items.push({
      label: "bundle",
      item: {
        Update: {
          TableName: env.TABLE_BUNDLES,
          Key: { bundleId: bundle.bundleId },
          UpdateExpression:
            "SET #status = :available REMOVE #heldBy, #holdUntil, #offerId, #allocationId",
          ConditionExpression:
            "#status = :held AND #offerId = :offerId",
          ExpressionAttributeNames: {
            "#status": "status",
            "#heldBy": "heldBy",
            "#holdUntil": "holdUntil",
            "#offerId": "offerId",
            "#allocationId": "allocationId",
          },
          ExpressionAttributeValues: {
            ":available": "AVAILABLE",
            ":held": "HELD",
            ":offerId": offer.offerId,
          },
        },
      },
    });
  }

  if (need !== undefined) {
    items.push({
      label: "need",
      item: {
        Update: {
          TableName: env.TABLE_NEEDS,
          Key: { shelterId: offer.shelterId, itemKey: offer.itemKey },
          UpdateExpression:
            "SET #qtyAllocated = #qtyAllocated - :qty, #updatedAt = :now",
          ConditionExpression:
            "attribute_exists(#shelterId) AND #qtyAllocated >= :qty",
          ExpressionAttributeNames: {
            "#shelterId": "shelterId",
            "#qtyAllocated": "qtyAllocated",
            "#updatedAt": "updatedAt",
          },
          ExpressionAttributeValues: {
            ":qty": offer.qty,
            ":now": now,
          },
        },
      },
    });
  }

  const event = buildEvent({
    entityId: offer.offerId,
    type: "OFFER_EXPIRED",
    actor: "system",
    before: { offer, bundle, need },
    after: {
      offer: expiredOffer,
      ...(releasedBundle !== undefined ? { bundle: releasedBundle } : {}),
      ...(needAfter !== undefined ? { need: needAfter } : {}),
    },
    now,
  });
  items.push({ label: "event", item: eventPut(env.TABLE_EVENTS, event) });

  try {
    await executeTransaction(ddb, items);
    return { released: true, reason: "RELEASED", offerId: input.offerId };
  } catch (error) {
    if (!(error instanceof TransactionConflictError)) {
      throw error;
    }
    const fresh = await getOffer(ddb, env, input.offerId);
    if (fresh === undefined) {
      return { released: false, reason: "NOT_FOUND", offerId: input.offerId };
    }
    if (fresh.status === "ACCEPTED") {
      return {
        released: false,
        reason: "ALREADY_ACCEPTED",
        offerId: input.offerId,
      };
    }
    if (fresh.status !== "PENDING") {
      return {
        released: false,
        reason: "ALREADY_RELEASED",
        offerId: input.offerId,
      };
    }
    return {
      released: false,
      reason: "CONFLICT",
      offerId: input.offerId,
      fresh,
    };
  }
}

export async function pickupAllocation(
  input: PickupAllocationInput,
  options?: DomainOptions,
): Promise<MutationResult<Allocation>> {
  const { ddb, env, now } = resolveContext(options);
  assertIdempotencyKey(input.idempotencyKey);

  const replay = await replayIfStored<Allocation>(
    ddb,
    env,
    input.idempotencyKey,
  );
  if (replay !== undefined) {
    return replay;
  }

  const allocation = await getAllocation(ddb, env, input.allocationId);
  if (allocation === undefined) {
    throw new DomainNotFoundError(
      "Allocation not found",
      "ALLOCATION_NOT_FOUND",
    );
  }
  if (allocation.volunteerId !== input.volunteerId) {
    throw new DomainForbiddenError(
      "You can only act on your own allocations",
      "FORBIDDEN",
    );
  }
  if (allocation.status !== "CLAIMED") {
    throw new DomainConflictError(
      "Allocation is not ready for pickup",
      "ALLOCATION_NOT_CLAIMED",
      allocation,
    );
  }
  const bundle = await getBundle(ddb, env, allocation.bundleId);
  if (bundle === undefined) {
    throw new DomainNotFoundError("Bundle not found", "BUNDLE_NOT_FOUND");
  }

  const inTransitAllocation: Allocation = {
    ...allocation,
    status: "IN_TRANSIT",
    updatedAt: now,
  };
  const inTransitBundle: Bundle = { ...bundle, status: "IN_TRANSIT" };

  const items: LabeledTransactionItem[] = [
    {
      label: "allocation",
      item: {
        Update: {
          TableName: env.TABLE_ALLOCATIONS,
          Key: { allocationId: allocation.allocationId },
          UpdateExpression: "SET #status = :inTransit, #updatedAt = :now",
          ConditionExpression:
            "#status = :claimed AND #volunteerId = :volunteerId",
          ExpressionAttributeNames: {
            "#status": "status",
            "#volunteerId": "volunteerId",
            "#updatedAt": "updatedAt",
          },
          ExpressionAttributeValues: {
            ":inTransit": "IN_TRANSIT",
            ":claimed": "CLAIMED",
            ":volunteerId": input.volunteerId,
            ":now": now,
          },
        },
      },
    },
    {
      label: "bundle",
      item: {
        Update: {
          TableName: env.TABLE_BUNDLES,
          Key: { bundleId: allocation.bundleId },
          UpdateExpression: "SET #status = :inTransit",
          ConditionExpression:
            "#status = :claimed AND #allocationId = :allocationId AND #qty >= :qty",
          ExpressionAttributeNames: {
            "#status": "status",
            "#allocationId": "allocationId",
            "#qty": "qty",
          },
          ExpressionAttributeValues: {
            ":inTransit": "IN_TRANSIT",
            ":claimed": "CLAIMED",
            ":allocationId": allocation.allocationId,
            ":qty": allocation.qty,
          },
        },
      },
    },
  ];

  const event = buildEvent({
    entityId: allocation.allocationId,
    type: "ALLOCATION_PICKED_UP",
    actor: input.volunteerId,
    before: { allocation, bundle },
    after: { allocation: inTransitAllocation, bundle: inTransitBundle },
    idempotencyKey: input.idempotencyKey,
    now,
  });
  items.push({ label: "event", item: eventPut(env.TABLE_EVENTS, event) });
  items.push({
    label: "idempotency",
    item: buildIdempotencyPut(
      env.TABLE_IDEMPOTENCY,
      input.idempotencyKey,
      inTransitAllocation,
      now,
    ),
  });

  const outcome = await executeIdempotentMutation<Allocation>({
    ddb,
    env,
    idempotencyKey: input.idempotencyKey,
    items,
    onConflict: async (failedLabel) => {
      if (failedLabel === "bundle") {
        const fresh = await getBundle(ddb, env, allocation.bundleId);
        return new DomainConflictError(
          "Bundle is no longer ready for pickup",
          "BUNDLE_UNAVAILABLE",
          fresh,
        );
      }
      const fresh = await getAllocation(
        ddb,
        env,
        allocation.allocationId,
      );
      return new DomainConflictError(
        "Allocation is no longer ready for pickup",
        "ALLOCATION_NOT_CLAIMED",
        fresh,
      );
    },
  });
  if (outcome !== undefined) {
    return outcome;
  }
  return { result: inTransitAllocation, replayed: false };
}

export async function deliverAllocation(
  input: DeliverAllocationInput,
  options?: DomainOptions,
): Promise<MutationResult<Allocation>> {
  const { ddb, env, now } = resolveContext(options);
  assertIdempotencyKey(input.idempotencyKey);

  const replay = await replayIfStored<Allocation>(
    ddb,
    env,
    input.idempotencyKey,
  );
  if (replay !== undefined) {
    return replay;
  }

  const allocation = await getAllocation(ddb, env, input.allocationId);
  if (allocation === undefined) {
    throw new DomainNotFoundError(
      "Allocation not found",
      "ALLOCATION_NOT_FOUND",
    );
  }
  if (allocation.volunteerId !== input.volunteerId) {
    throw new DomainForbiddenError(
      "You can only act on your own allocations",
      "FORBIDDEN",
    );
  }
  if (allocation.status !== "IN_TRANSIT") {
    throw new DomainConflictError(
      "Allocation is not in transit",
      "ALLOCATION_NOT_IN_TRANSIT",
      allocation,
    );
  }
  const bundle = await getBundle(ddb, env, allocation.bundleId);
  if (bundle === undefined) {
    throw new DomainNotFoundError("Bundle not found", "BUNDLE_NOT_FOUND");
  }
  if (bundle.qty < allocation.qty) {
    throw new DomainConflictError(
      "Bundle quantity is smaller than the allocation quantity",
      "BUNDLE_QTY_CONFLICT",
      bundle,
    );
  }
  const need = await getNeed(ddb, env, allocation.shelterId, allocation.itemKey);
  if (need === undefined) {
    throw new DomainNotFoundError("Need not found", "NEED_NOT_FOUND");
  }

  const date = dateKey(now);
  const existingStat = await getShelterStat(
    ddb,
    env,
    allocation.shelterId,
    date,
  );

  const deliveredAllocation: Allocation = {
    ...allocation,
    status: "DELIVERED",
    updatedAt: now,
  };
  const deliveredBundle: Bundle = {
    ...bundle,
    status: "DELIVERED",
    qty: allocation.qty,
  };
  const leftoverQty = bundle.qty - allocation.qty;
  const leftoverBundle: Bundle | undefined =
    leftoverQty > 0
      ? {
          bundleId: ulid(now),
          pointId: bundle.pointId,
          itemType: bundle.itemType,
          size: bundle.size,
          qty: leftoverQty,
          status: "AVAILABLE",
          lastConfirmedAt: bundle.lastConfirmedAt,
          createdAt: now,
          simulated: false,
        }
      : undefined;
  const deliveredNeed: Need = {
    ...need,
    qtyDelivered: need.qtyDelivered + allocation.qty,
    updatedAt: now,
  };

  let statItem: TransactWriteItem;
  let statAfter: ShelterStat;
  if (existingStat !== undefined) {
    const previousQty =
      existingStat.deliveredByItemKey[allocation.itemKey] ?? 0;
    statAfter = {
      ...existingStat,
      deliveredByItemKey: {
        ...existingStat.deliveredByItemKey,
        [allocation.itemKey]: previousQty + allocation.qty,
      },
    };
    statItem = {
      Update: {
        TableName: env.TABLE_SHELTER_STATS,
        Key: { shelterId: allocation.shelterId, date },
        UpdateExpression:
          "SET #deliveredByItemKey.#itemKey = if_not_exists(#deliveredByItemKey.#itemKey, :zero) + :qty",
        ConditionExpression: "attribute_exists(#shelterId)",
        ExpressionAttributeNames: {
          "#shelterId": "shelterId",
          "#deliveredByItemKey": "deliveredByItemKey",
          "#itemKey": allocation.itemKey,
        },
        ExpressionAttributeValues: {
          ":zero": 0,
          ":qty": allocation.qty,
        },
      },
    };
  } else {
    statAfter = {
      shelterId: allocation.shelterId,
      date,
      occupancy: 0,
      deliveredByItemKey: { [allocation.itemKey]: allocation.qty },
      simulated: false,
    };
    statItem = {
      Put: {
        TableName: env.TABLE_SHELTER_STATS,
        Item: statAfter,
        ConditionExpression: "attribute_not_exists(#shelterId)",
        ExpressionAttributeNames: { "#shelterId": "shelterId" },
      },
    };
  }

  const items: LabeledTransactionItem[] = [
    {
      label: "allocation",
      item: {
        Update: {
          TableName: env.TABLE_ALLOCATIONS,
          Key: { allocationId: allocation.allocationId },
          UpdateExpression: "SET #status = :delivered, #updatedAt = :now",
          ConditionExpression:
            "#status = :inTransit AND #volunteerId = :volunteerId",
          ExpressionAttributeNames: {
            "#status": "status",
            "#volunteerId": "volunteerId",
            "#updatedAt": "updatedAt",
          },
          ExpressionAttributeValues: {
            ":delivered": "DELIVERED",
            ":inTransit": "IN_TRANSIT",
            ":volunteerId": input.volunteerId,
            ":now": now,
          },
        },
      },
    },
    {
      label: "bundle",
      item: {
        Update: {
          TableName: env.TABLE_BUNDLES,
          Key: { bundleId: allocation.bundleId },
          UpdateExpression: "SET #status = :delivered, #qty = :qty",
          ConditionExpression:
            "#status = :inTransit AND #allocationId = :allocationId AND #qty >= :qty",
          ExpressionAttributeNames: {
            "#status": "status",
            "#allocationId": "allocationId",
            "#qty": "qty",
          },
          ExpressionAttributeValues: {
            ":delivered": "DELIVERED",
            ":inTransit": "IN_TRANSIT",
            ":allocationId": allocation.allocationId,
            ":qty": allocation.qty,
          },
        },
      },
    },
    {
      label: "need",
      item: {
        Update: {
          TableName: env.TABLE_NEEDS,
          Key: {
            shelterId: allocation.shelterId,
            itemKey: allocation.itemKey,
          },
          UpdateExpression:
            "SET #qtyDelivered = #qtyDelivered + :qty, #updatedAt = :now",
          ConditionExpression: "attribute_exists(#shelterId)",
          ExpressionAttributeNames: {
            "#shelterId": "shelterId",
            "#qtyDelivered": "qtyDelivered",
            "#updatedAt": "updatedAt",
          },
          ExpressionAttributeValues: {
            ":qty": allocation.qty,
            ":now": now,
          },
        },
      },
    },
    { label: "stats", item: statItem },
  ];

  if (leftoverBundle !== undefined) {
    items.push({
      label: "leftover",
      item: {
        Put: {
          TableName: env.TABLE_BUNDLES,
          Item: leftoverBundle,
        },
      },
    });
  }

  const deliveredEvent = buildEvent({
    entityId: allocation.allocationId,
    type: "ALLOCATION_DELIVERED",
    actor: input.volunteerId,
    before: { allocation, bundle, need },
    after: {
      allocation: deliveredAllocation,
      bundle: deliveredBundle,
      ...(leftoverBundle !== undefined
        ? { leftoverBundle }
        : {}),
      need: deliveredNeed,
      stat: statAfter,
    },
    idempotencyKey: input.idempotencyKey,
    now,
  });
  items.push({
    label: "event",
    item: eventPut(env.TABLE_EVENTS, deliveredEvent),
  });

  if (leftoverBundle !== undefined) {
    const leftoverEvent = buildEvent({
      entityId: leftoverBundle.bundleId,
      type: "BUNDLE_CREATED",
      actor: input.volunteerId,
      after: leftoverBundle,
      idempotencyKey: input.idempotencyKey,
      now,
    });
    items.push({
      label: "event",
      item: eventPut(env.TABLE_EVENTS, leftoverEvent),
    });
  }

  items.push({
    label: "idempotency",
    item: buildIdempotencyPut(
      env.TABLE_IDEMPOTENCY,
      input.idempotencyKey,
      deliveredAllocation,
      now,
    ),
  });

  const outcome = await executeIdempotentMutation<Allocation>({
    ddb,
    env,
    idempotencyKey: input.idempotencyKey,
    items,
    onConflict: async (failedLabel) => {
      if (failedLabel === "bundle" || failedLabel === "leftover") {
        const fresh = await getBundle(ddb, env, allocation.bundleId);
        return new DomainConflictError(
          "Bundle is no longer in transit",
          "BUNDLE_UNAVAILABLE",
          fresh,
        );
      }
      if (failedLabel === "need") {
        const fresh = await getNeed(
          ddb,
          env,
          allocation.shelterId,
          allocation.itemKey,
        );
        return new DomainConflictError(
          "Need changed concurrently",
          "NEED_UNAVAILABLE",
          fresh,
        );
      }
      if (failedLabel === "stats") {
        const fresh = await getShelterStat(
          ddb,
          env,
          allocation.shelterId,
          date,
        );
        return new DomainConflictError(
          "Shelter stats changed concurrently",
          "STATS_CONFLICT",
          fresh,
        );
      }
      const fresh = await getAllocation(
        ddb,
        env,
        allocation.allocationId,
      );
      return new DomainConflictError(
        "Allocation is no longer in transit",
        "ALLOCATION_NOT_IN_TRANSIT",
        fresh,
      );
    },
  });
  if (outcome !== undefined) {
    return outcome;
  }
  return { result: deliveredAllocation, replayed: false };
}

export async function confirmBundleCount(
  input: ConfirmBundleCountInput,
  options?: DomainOptions,
): Promise<MutationResult<Bundle>> {
  const { ddb, env, now } = resolveContext(options);
  assertIdempotencyKey(input.idempotencyKey);
  assertNonNegativeQty(input.qty);

  const replay = await replayIfStored<Bundle>(
    ddb,
    env,
    input.idempotencyKey,
  );
  if (replay !== undefined) {
    return replay;
  }

  const bundle = await getBundle(ddb, env, input.bundleId);
  if (bundle === undefined) {
    throw new DomainNotFoundError("Bundle not found", "BUNDLE_NOT_FOUND");
  }

  const delta = input.qty - bundle.qty;
  const updatedBundle: Bundle = {
    ...bundle,
    qty: input.qty,
    lastConfirmedAt: now,
  };

  const items: LabeledTransactionItem[] = [
    {
      label: "bundle",
      item: {
        Update: {
          TableName: env.TABLE_BUNDLES,
          Key: { bundleId: bundle.bundleId },
          UpdateExpression:
            "SET #qty = :qty, #lastConfirmedAt = :now",
          ConditionExpression:
            "attribute_exists(#bundleId) AND #status = :previousStatus AND #lastConfirmedAt = :previousLastConfirmedAt",
          ExpressionAttributeNames: {
            "#bundleId": "bundleId",
            "#qty": "qty",
            "#lastConfirmedAt": "lastConfirmedAt",
            "#status": "status",
          },
          ExpressionAttributeValues: {
            ":qty": input.qty,
            ":now": now,
            ":previousStatus": bundle.status,
            ":previousLastConfirmedAt": bundle.lastConfirmedAt,
          },
        },
      },
    },
  ];

  const event = buildEvent({
    entityId: bundle.bundleId,
    type: "BUNDLE_CONFIRMED",
    actor: input.actor,
    before: bundle,
    after: { ...updatedBundle, delta },
    idempotencyKey: input.idempotencyKey,
    now,
  });
  items.push({ label: "event", item: eventPut(env.TABLE_EVENTS, event) });
  items.push({
    label: "idempotency",
    item: buildIdempotencyPut(
      env.TABLE_IDEMPOTENCY,
      input.idempotencyKey,
      updatedBundle,
      now,
    ),
  });

  const outcome = await executeIdempotentMutation<Bundle>({
    ddb,
    env,
    idempotencyKey: input.idempotencyKey,
    items,
    onConflict: async (failedLabel) => {
      if (failedLabel === "bundle") {
        const fresh = await getBundle(ddb, env, bundle.bundleId);
        if (fresh === undefined) {
          throw new DomainNotFoundError(
            "Bundle not found",
            "BUNDLE_NOT_FOUND",
          );
        }
        return new DomainConflictError(
          "Bundle changed concurrently",
          "BUNDLE_CONFLICT",
          fresh,
        );
      }
      const fresh = await getBundle(ddb, env, bundle.bundleId);
      return new DomainConflictError(
        "Conflict while confirming bundle",
        "CONFLICT",
        fresh,
      );
    },
  });
  if (outcome !== undefined) {
    return outcome;
  }
  return { result: updatedBundle, replayed: false };
}
