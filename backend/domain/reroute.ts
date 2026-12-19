import type { AttributeValue } from "@aws-sdk/client-dynamodb";
import { StartExecutionCommand } from "@aws-sdk/client-sfn";
import type { DynamoDBStreamEvent } from "aws-lambda";
import { unmarshall } from "@aws-sdk/util-dynamodb";
import {
  NeedSchema,
  type Allocation,
  type Bundle,
  type Decision,
  type DecisionOption,
  type DecisionOptionId,
  type Location,
  type Need,
  type StoredDecision,
} from "../../shared/contract";
import {
  DECISION_TIMEOUT_MS,
  REROUTE_AVERAGE_SPEED_KMH,
  REROUTE_MAX_DISTANCE_KM,
  REROUTE_RECOMMEND_SCORE_THRESHOLD,
} from "../../shared/scoring-constants";
import { ulid } from "../lib/ids";
import {
  requireStateMachineArn,
  type AppEnv,
} from "../lib/env";
import {
  getSfnClient,
  sendTaskSuccess,
  type SfnSender,
} from "../lib/sfn";
import { resolveContext, type DomainOptions } from "./context";
import {
  DomainConflictError,
  DomainForbiddenError,
  DomainNotFoundError,
  DomainValidationError,
} from "./errors";
import { buildEvent, eventPut } from "./events";
import { haversineKm } from "./geo";
import {
  buildIdempotencyPut,
  readIdempotencyResult,
} from "./idempotency";
import {
  fit,
  proximity,
  score as computeScore,
  urgency,
} from "./scoring";
import {
  listAllocationsForShelter,
  listLocations,
  listNeeds,
} from "./queries";
import {
  getAllocation,
  getBundle,
  getDecision,
  getLocation,
  getNeed,
  getStoredDecision,
} from "./reads";
import {
  executeIdempotentMutation,
  executeTransaction,
  replayIfStored,
  TransactionConflictError,
  type LabeledTransactionItem,
  type MutationResult,
} from "./tx";

const HOUR_MS = 3_600_000;

export interface RerouteOptions extends DomainOptions {
  readonly sfn?: SfnSender;
}

export interface NeedsChangedResult {
  readonly processed: number;
  readonly released: number;
  readonly started: number;
}

export interface ComputeOptionsInput {
  readonly allocationId: string;
  readonly surplusQty: number;
  readonly shelterId: string;
  readonly itemKey: string;
  readonly needVersion?: string;
  readonly decisionId?: string;
}

export interface ComputeOptionsResult {
  readonly options: [DecisionOption, DecisionOption, DecisionOption];
  readonly recommendation: DecisionOptionId;
}

export interface CreateDecisionInput extends ComputeOptionsInput {
  readonly taskToken: string;
  readonly options: ComputeOptionsResult;
}

export interface SubmitRerouteDecisionInput {
  readonly allocationId: string;
  readonly decisionId: string;
  readonly option: DecisionOptionId;
  readonly shelterId?: string;
  readonly qty?: number;
  readonly volunteerId: string;
  readonly idempotencyKey: string;
  readonly sfn?: SfnSender;
}

export interface ExecuteRerouteDecisionInput {
  readonly allocationId: string;
  readonly decisionId: string;
  readonly option: DecisionOptionId;
  readonly shelterId?: string;
  readonly qty?: number;
  readonly actor: string;
  readonly defaulted?: boolean;
}

export interface RerouteExecutionResult {
  readonly decisionId: string;
  readonly allocationId: string;
  readonly option: DecisionOptionId;
  readonly fallbackFrom?: DecisionOptionId;
  readonly newAllocationId?: string;
  readonly newBundleId?: string;
}

interface StoredRerouteDecision extends StoredDecision {
  readonly needVersion?: string;
}

class DestinationNeedConflictError extends Error {
  constructor() {
    super("Destination need is no longer available");
    this.name = "DestinationNeedConflictError";
  }
}

function assertIdempotencyKey(idempotencyKey: string): void {
  if (typeof idempotencyKey !== "string" || idempotencyKey.trim() === "") {
    throw new DomainValidationError(
      "Missing Idempotency-Key header",
      "MISSING_IDEMPOTENCY_KEY",
    );
  }
}

function sanitizeVersion(value: string): string {
  const sanitized = value.replace(/[^A-Za-z0-9_-]/g, "");
  return sanitized.length > 0 ? sanitized.slice(0, 40) : "0";
}

function makeDecisionId(allocationId: string, needVersion: string): string {
  return `decision-${allocationId}-${sanitizeVersion(needVersion)}`;
}

function makeExecutionName(allocationId: string, needVersion: string): string {
  return `reroute-${allocationId}-${sanitizeVersion(needVersion)}`.slice(0, 80);
}

function etaMinutes(distanceKm: number): number {
  return Math.max(
    1,
    Math.ceil((Math.max(0, distanceKm) / REROUTE_AVERAGE_SPEED_KMH) * 60),
  );
}

function toPublicDecision(decision: StoredDecision): Decision {
  const { taskToken: _taskToken, ...rest } = decision;
  return rest;
}

function parseStreamNeed(
  image: Record<string, AttributeValue> | undefined,
): Need | undefined {
  if (image === undefined) {
    return undefined;
  }
  return NeedSchema.parse(unmarshall(image));
}

function isExecutionAlreadyExists(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    (error as { readonly name?: unknown }).name === "ExecutionAlreadyExists"
  );
}

async function startRerouteExecution(
  input: {
    readonly allocationId: string;
    readonly surplusQty: number;
    readonly shelterId: string;
    readonly itemKey: string;
    readonly needVersion: string;
    readonly decisionId: string;
  },
  env: AppEnv,
  sfn: SfnSender,
): Promise<boolean> {
  const stateMachineArn = requireStateMachineArn(
    env,
    "REROUTE_STATE_MACHINE_ARN",
  );
  try {
    await sfn.send(
      new StartExecutionCommand({
        stateMachineArn,
        name: makeExecutionName(input.allocationId, input.needVersion),
        input: JSON.stringify({
          allocationId: input.allocationId,
          surplusQty: input.surplusQty,
          shelterId: input.shelterId,
          itemKey: input.itemKey,
          needVersion: input.needVersion,
          decisionId: input.decisionId,
        }),
      }),
    );
    return true;
  } catch (error) {
    if (isExecutionAlreadyExists(error)) {
      return false;
    }
    throw error;
  }
}

async function releaseClaimedAllocation(
  allocation: Allocation,
  options: { readonly ddb: ReturnType<typeof resolveContext>["ddb"]; readonly env: AppEnv; readonly now: number },
): Promise<boolean> {
  const { ddb, env, now } = options;
  const [bundle, need] = await Promise.all([
    getBundle(ddb, env, allocation.bundleId),
    getNeed(ddb, env, allocation.shelterId, allocation.itemKey),
  ]);
  if (bundle === undefined) {
    throw new DomainNotFoundError("Bundle not found", "BUNDLE_NOT_FOUND");
  }
  if (need === undefined) {
    throw new DomainNotFoundError("Need not found", "NEED_NOT_FOUND");
  }
  if (need.qtyAllocated < allocation.qty) {
    throw new DomainConflictError(
      "Need allocation is lower than the allocation quantity",
      "NEED_CONFLICT",
      need,
    );
  }

  const reroutedAllocation: Allocation = {
    ...allocation,
    status: "REROUTED",
    updatedAt: now,
  };
  const releasedBundle: Bundle = {
    ...bundle,
    status: "AVAILABLE",
  };
  delete releasedBundle.allocationId;
  const needAfter: Need = {
    ...need,
    qtyAllocated: need.qtyAllocated - allocation.qty,
    updatedAt: now,
  };

  const items: LabeledTransactionItem[] = [
    {
      label: "allocation",
      item: {
        Update: {
          TableName: env.TABLE_ALLOCATIONS,
          Key: { allocationId: allocation.allocationId },
          UpdateExpression: "SET #status = :rerouted, #updatedAt = :now",
          ConditionExpression: "#status = :claimed",
          ExpressionAttributeNames: {
            "#status": "status",
            "#updatedAt": "updatedAt",
          },
          ExpressionAttributeValues: {
            ":rerouted": "REROUTED",
            ":claimed": "CLAIMED",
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
          Key: { bundleId: bundle.bundleId },
          UpdateExpression:
            "SET #status = :available REMOVE #allocationId",
          ConditionExpression:
            "#status = :claimed AND #allocationId = :allocationId",
          ExpressionAttributeNames: {
            "#status": "status",
            "#allocationId": "allocationId",
          },
          ExpressionAttributeValues: {
            ":available": "AVAILABLE",
            ":claimed": "CLAIMED",
            ":allocationId": allocation.allocationId,
          },
        },
      },
    },
    {
      label: "need",
      item: {
        Update: {
          TableName: env.TABLE_NEEDS,
          Key: { shelterId: need.shelterId, itemKey: need.itemKey },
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
            ":qty": allocation.qty,
            ":now": now,
          },
        },
      },
    },
  ];

  const event = buildEvent({
    entityId: allocation.allocationId,
    type: "AUTO_RELEASED",
    actor: "system",
    before: { allocation, bundle, need },
    after: {
      allocation: reroutedAllocation,
      bundle: releasedBundle,
      need: needAfter,
    },
    now,
  });
  items.push({ label: "event", item: eventPut(env.TABLE_EVENTS, event) });

  try {
    await executeTransaction(ddb, items);
    return true;
  } catch (error) {
    if (!(error instanceof TransactionConflictError)) {
      throw error;
    }
    const fresh = await getAllocation(ddb, env, allocation.allocationId);
    if (fresh !== undefined && fresh.status !== "CLAIMED") {
      return false;
    }
    throw error;
  }
}

export async function handleNeedsChanged(
  records: DynamoDBStreamEvent["Records"],
  options: RerouteOptions = {},
): Promise<NeedsChangedResult> {
  const { ddb, env, now } = resolveContext(options);
  const sfn = options.sfn ?? getSfnClient();
  let processed = 0;
  let released = 0;
  let started = 0;

  for (const record of records) {
    if (record.eventName !== "MODIFY") {
      continue;
    }
    const newNeed = parseStreamNeed(
      record.dynamodb?.NewImage as
        | Record<string, AttributeValue>
        | undefined,
    );
    if (newNeed === undefined) {
      continue;
    }
    processed += 1;
    let over = newNeed.qtyAllocated - newNeed.qtyNeeded;
    if (over <= 0) {
      continue;
    }
    const needVersion =
      record.eventID !== undefined && record.eventID.length > 0
        ? record.eventID
        : String(newNeed.updatedAt);
    const allocations = await listAllocationsForShelter(newNeed.shelterId, {
      ddb,
      env,
      now,
    });
    const eligible = allocations.filter(
      (allocation) =>
        allocation.itemKey === newNeed.itemKey &&
        (allocation.status === "CLAIMED" ||
          allocation.status === "IN_TRANSIT"),
    );

    for (const allocation of eligible) {
      if (over <= 0) {
        break;
      }
      if (allocation.status === "CLAIMED") {
        const didRelease = await releaseClaimedAllocation(allocation, {
          ddb,
          env,
          now,
        });
        if (didRelease) {
          released += 1;
          over = Math.max(0, over - allocation.qty);
        }
        continue;
      }
      const surplusQty = Math.min(over, allocation.qty);
      if (surplusQty <= 0) {
        continue;
      }
      const decisionId = makeDecisionId(allocation.allocationId, needVersion);
      const didStart = await startRerouteExecution(
        {
          allocationId: allocation.allocationId,
          surplusQty,
          shelterId: newNeed.shelterId,
          itemKey: newNeed.itemKey,
          needVersion,
          decisionId,
        },
        env,
        sfn,
      );
      if (didStart) {
        started += 1;
      }
      over -= surplusQty;
    }
  }

  return { processed, released, started };
}

export async function computeRerouteOptions(
  input: ComputeOptionsInput,
  options: RerouteOptions = {},
): Promise<ComputeOptionsResult> {
  const { ddb, env, now } = resolveContext(options);
  const allocation = await getAllocation(ddb, env, input.allocationId);
  if (allocation === undefined) {
    throw new DomainNotFoundError(
      "Allocation not found",
      "ALLOCATION_NOT_FOUND",
    );
  }
  if (allocation.status !== "IN_TRANSIT") {
    throw new DomainConflictError(
      "Allocation is not in transit",
      "ALLOCATION_NOT_IN_TRANSIT",
      allocation,
    );
  }
  const [locations, needs] = await Promise.all([
    listLocations({ ddb, env, now }),
    listNeeds({}, { ddb, env, now }),
  ]);
  const locationById = new Map(locations.map((location) => [location.id, location]));
  const originalShelter = locationById.get(input.shelterId);
  if (originalShelter === undefined) {
    throw new DomainNotFoundError("Original shelter not found", "LOCATION_NOT_FOUND");
  }
  const driverPosition = { lat: originalShelter.lat, lng: originalShelter.lng };
  const surplusQty = Math.max(0, Math.min(input.surplusQty, allocation.qty));

  const candidates = needs
    .filter((need) => {
      if (
        need.itemKey !== input.itemKey ||
        need.shelterId === input.shelterId
      ) {
        return false;
      }
      const unmet = need.qtyNeeded - need.qtyAllocated;
      const location = locationById.get(need.shelterId);
      return unmet > 0 && location?.type === "SHELTER";
    })
    .map((need) => {
      const location = locationById.get(need.shelterId)!;
      const unmet = need.qtyNeeded - need.qtyAllocated;
      const distanceKm = haversineKm(driverPosition, location);
      const hoursLeft = Math.max((need.deadline - now) / HOUR_MS, 1);
      const urgencyScore = urgency({
        unmet,
        deadline: need.deadline,
        now,
        coldNight: location.coldNight === true,
      });
      const fitScore = fit({
        bundleItemKey: input.itemKey,
        needItemKey: need.itemKey,
        bundleQty: surplusQty,
        unmet,
      });
      const proximityScore = proximity({
        pointToShelterKm: distanceKm,
        volunteerToPointKm: 0,
      });
      const score = computeScore({
        urgency: urgencyScore,
        fit: fitScore,
        proximity: proximityScore,
        fairness: 1,
      });
      return {
        need,
        location,
        unmet,
        hoursLeft,
        distanceKm,
        score,
      };
    })
    .sort(
      (a, b) =>
        b.score - a.score ||
        a.distanceKm - b.distanceKm ||
        a.location.id.localeCompare(b.location.id),
    );

  const best = candidates[0];
  const optionA: DecisionOption =
    best === undefined
      ? {
          id: "A",
          kind: "SHELTER",
          qty: surplusQty,
          reason: "No other shelter has unmet need for this item.",
        }
      : {
          id: "A",
          kind: "SHELTER",
          qty: surplusQty,
          shelterId: best.location.id,
          shelterName: best.location.name,
          distanceKm: Number(best.distanceKm.toFixed(2)),
          etaMinutes: etaMinutes(best.distanceKm),
          reason: `${best.location.name}: ${best.unmet} needed in ${best.hoursLeft.toFixed(1)}h, ${best.distanceKm.toFixed(1)} km away${
            best.location.coldNight === true ? ", cold-night boost" : ""
          }.`,
        };

  const hubs = locations
    .filter((location) => location.type === "HUB")
    .map((hub) => ({
      hub,
      distanceKm: haversineKm(driverPosition, hub),
    }))
    .sort(
      (a, b) =>
        a.distanceKm - b.distanceKm || a.hub.id.localeCompare(b.hub.id),
    );
  const nearestHub = hubs[0];
  const optionB: DecisionOption =
    nearestHub === undefined
      ? {
          id: "B",
          kind: "HUB",
          qty: surplusQty,
          reason: "No hub is configured for returns.",
        }
      : {
          id: "B",
          kind: "HUB",
          qty: surplusQty,
          hubId: nearestHub.hub.id,
          hubName: nearestHub.hub.name,
          distanceKm: Number(nearestHub.distanceKm.toFixed(2)),
          etaMinutes: etaMinutes(nearestHub.distanceKm),
          reason: `Return to ${nearestHub.hub.name}, ${nearestHub.distanceKm.toFixed(1)} km away.`,
        };

  const optionC: DecisionOption = {
    id: "C",
    kind: "MANUAL",
    qty: surplusQty,
    requiresInput: ["shelterId", "qty"],
    reason: "Choose another shelter and quantity.",
  };

  const recommendA =
    best !== undefined &&
    best.distanceKm <= REROUTE_MAX_DISTANCE_KM &&
    best.score >= REROUTE_RECOMMEND_SCORE_THRESHOLD;

  return {
    options: [optionA, optionB, optionC],
    recommendation: recommendA ? "A" : "B",
  };
}

export async function createRerouteDecision(
  input: CreateDecisionInput,
  options: RerouteOptions = {},
): Promise<Decision> {
  const { ddb, env, now } = resolveContext(options);
  if (input.taskToken.trim() === "") {
    throw new DomainValidationError("Missing task token", "MISSING_TASK_TOKEN");
  }
  const allocation = await getAllocation(ddb, env, input.allocationId);
  if (allocation === undefined) {
    throw new DomainNotFoundError(
      "Allocation not found",
      "ALLOCATION_NOT_FOUND",
    );
  }
  if (allocation.status !== "IN_TRANSIT") {
    throw new DomainConflictError(
      "Allocation is not in transit",
      "ALLOCATION_NOT_IN_TRANSIT",
      allocation,
    );
  }
  const decisionId =
    input.decisionId ?? makeDecisionId(input.allocationId, input.needVersion ?? String(now));
  const decision: Decision = {
    decisionId,
    allocationId: allocation.allocationId,
    volunteerId: allocation.volunteerId,
    shelterId: allocation.shelterId,
    itemKey: allocation.itemKey,
    surplusQty: Math.min(input.surplusQty, allocation.qty),
    options: input.options.options,
    recommendation: input.options.recommendation,
    status: "PENDING",
    expiresAt: now + DECISION_TIMEOUT_MS,
    createdAt: now,
  };
  const stored: StoredRerouteDecision = {
    ...decision,
    taskToken: input.taskToken,
    ...(input.needVersion !== undefined
      ? { needVersion: input.needVersion }
      : {}),
  };
  const event = buildEvent({
    entityId: decision.decisionId,
    type: "REROUTE_DECISION_CREATED",
    actor: "system",
    after: decision,
    now,
  });
  const items: LabeledTransactionItem[] = [
    {
      label: "decision",
      item: {
        Put: {
          TableName: env.TABLE_DECISIONS,
          Item: stored,
          ConditionExpression: "attribute_not_exists(#decisionId)",
          ExpressionAttributeNames: { "#decisionId": "decisionId" },
        },
      },
    },
    { label: "event", item: eventPut(env.TABLE_EVENTS, event) },
  ];
  try {
    await executeTransaction(ddb, items);
    return decision;
  } catch (error) {
    if (!(error instanceof TransactionConflictError)) {
      throw error;
    }
    const existing = await getStoredDecision(ddb, env, decision.decisionId);
    if (existing !== undefined) {
      return toPublicDecision(existing);
    }
    throw new DomainConflictError(
      "Decision changed concurrently",
      "DECISION_CONFLICT",
      decision,
    );
  }
}

export async function submitRerouteDecision(
  input: SubmitRerouteDecisionInput,
  options: RerouteOptions = {},
): Promise<MutationResult<Decision>> {
  const { ddb, env, now } = resolveContext(options);
  assertIdempotencyKey(input.idempotencyKey);
  const replay = await replayIfStored<Decision>(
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
      "You can only answer decisions for your own allocation",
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
  const stored = await getStoredDecision(ddb, env, input.decisionId);
  if (stored === undefined || stored.allocationId !== allocation.allocationId) {
    throw new DomainNotFoundError("Decision not found", "DECISION_NOT_FOUND");
  }
  if (stored.volunteerId !== input.volunteerId) {
    throw new DomainForbiddenError(
      "You can only answer your own decision",
      "FORBIDDEN",
    );
  }
  if (stored.status !== "PENDING") {
    throw new DomainConflictError(
      "Decision is no longer pending",
      "DECISION_NOT_PENDING",
      toPublicDecision(stored),
    );
  }
  if (stored.expiresAt <= now) {
    throw new DomainConflictError(
      "Decision has expired",
      "DECISION_EXPIRED",
      toPublicDecision(stored),
    );
  }
  if (input.option === "C") {
    if (
      input.shelterId === undefined ||
      input.shelterId.trim() === "" ||
      input.qty === undefined ||
      !Number.isInteger(input.qty) ||
      input.qty <= 0 ||
      input.qty > stored.surplusQty
    ) {
      throw new DomainValidationError(
        "Option C requires shelterId and qty <= surplusQty",
        "VALIDATION_ERROR",
      );
    }
  }

  const updated: Decision = {
    ...toPublicDecision(stored),
    status: "DECIDED",
    chosenOption: input.option,
    ...(input.option === "C" && input.shelterId !== undefined
      ? { chosenShelterId: input.shelterId }
      : {}),
    ...(input.option === "C" && input.qty !== undefined
      ? { chosenQty: input.qty }
      : {}),
    decidedAt: now,
  };

  const updateNames: Record<string, string> = {
    "#status": "status",
    "#chosenOption": "chosenOption",
    "#decidedAt": "decidedAt",
  };
  const updateValues: Record<string, unknown> = {
    ":decided": "DECIDED",
    ":pending": "PENDING",
    ":option": input.option,
    ":now": now,
  };
  let updateExpression =
    "SET #status = :decided, #chosenOption = :option, #decidedAt = :now";
  if (input.option === "C" && input.shelterId !== undefined) {
    updateNames["#chosenShelterId"] = "chosenShelterId";
    updateValues[":chosenShelterId"] = input.shelterId;
    updateExpression += ", #chosenShelterId = :chosenShelterId";
  }
  if (input.option === "C" && input.qty !== undefined) {
    updateNames["#chosenQty"] = "chosenQty";
    updateValues[":chosenQty"] = input.qty;
    updateExpression += ", #chosenQty = :chosenQty";
  }

  const event = buildEvent({
    entityId: stored.decisionId,
    type: "REROUTE_DECISION_DECIDED",
    actor: input.volunteerId,
    before: toPublicDecision(stored),
    after: updated,
    idempotencyKey: input.idempotencyKey,
    now,
  });
  const items: LabeledTransactionItem[] = [
    {
      label: "decision",
      item: {
        Update: {
          TableName: env.TABLE_DECISIONS,
          Key: { decisionId: stored.decisionId },
          UpdateExpression: updateExpression,
          ConditionExpression:
            "#status = :pending AND #expiresAt > :now AND #volunteerId = :volunteerId",
          ExpressionAttributeNames: {
            ...updateNames,
            "#expiresAt": "expiresAt",
            "#volunteerId": "volunteerId",
          },
          ExpressionAttributeValues: {
            ...updateValues,
            ":volunteerId": input.volunteerId,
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
        updated,
        now,
      ),
    },
  ];

  const outcome = await executeIdempotentMutation<Decision>({
    ddb,
    env,
    idempotencyKey: input.idempotencyKey,
    items,
    onConflict: async () => {
      const fresh = await getStoredDecision(ddb, env, stored.decisionId);
      if (fresh === undefined) {
        throw new DomainNotFoundError("Decision not found", "DECISION_NOT_FOUND");
      }
      if (fresh.expiresAt <= now) {
        throw new DomainConflictError(
          "Decision has expired",
          "DECISION_EXPIRED",
          toPublicDecision(fresh),
        );
      }
      throw new DomainConflictError(
        "Decision is no longer pending",
        "DECISION_NOT_PENDING",
        toPublicDecision(fresh),
      );
    },
  });
  if (outcome !== undefined) {
    return outcome;
  }
  await sendTaskSuccess(stored.taskToken, updated, input.sfn);
  return { result: updated, replayed: false };
}

interface ExecuteBranchInput {
  readonly allocation: Allocation;
  readonly bundle: Bundle;
  readonly need: Need;
  readonly decision: StoredRerouteDecision;
  readonly option: DecisionOptionId;
  readonly destinationShelter?: Location;
  readonly hub?: Location;
  readonly qty: number;
  readonly actor: string;
  readonly defaulted: boolean;
  readonly fallbackFrom?: DecisionOptionId;
}

async function executeBranch(
  input: ExecuteBranchInput,
  context: { readonly ddb: ReturnType<typeof resolveContext>["ddb"]; readonly env: AppEnv; readonly now: number },
): Promise<RerouteExecutionResult> {
  const { ddb, env, now } = context;
  const {
    allocation,
    bundle,
    need,
    decision,
    option,
    destinationShelter,
    hub,
    qty,
    actor,
    defaulted,
    fallbackFrom,
  } = input;
  if (qty <= 0 || qty > allocation.qty || qty > decision.surplusQty) {
    throw new DomainValidationError(
      "Invalid reroute quantity",
      "VALIDATION_ERROR",
    );
  }
  const remainingQty = allocation.qty - qty;
  const originalAllocationAfter: Allocation = {
    ...allocation,
    qty: remainingQty,
    status: remainingQty > 0 ? "IN_TRANSIT" : "REROUTED",
    updatedAt: now,
  };
  const originalBundleAfter: Bundle = {
    ...bundle,
    qty: bundle.qty - qty,
    ...(remainingQty > 0 ? {} : { status: "AVAILABLE" as const }),
  };
  if (remainingQty <= 0) {
    delete originalBundleAfter.allocationId;
  }
  const originalNeedAfter: Need = {
    ...need,
    qtyAllocated: need.qtyAllocated - qty,
    updatedAt: now,
  };

  const newAllocationId = ulid(now);
  const newBundleId = ulid(now);
  const newBundle: Bundle = {
    bundleId: newBundleId,
    pointId: option === "B" && hub !== undefined ? hub.id : bundle.pointId,
    itemType: bundle.itemType,
    size: bundle.size,
    qty,
    status: option === "B" ? "AVAILABLE" : "IN_TRANSIT",
    ...(option === "B" ? {} : { allocationId: newAllocationId }),
    lastConfirmedAt: bundle.lastConfirmedAt,
    createdAt: now,
    simulated: false,
  };
  const newAllocation: Allocation = {
    allocationId: newAllocationId,
    bundleId: newBundleId,
    shelterId:
      option === "B"
        ? allocation.shelterId
        : (destinationShelter?.id ?? allocation.shelterId),
    itemKey: allocation.itemKey,
    qty,
    volunteerId: allocation.volunteerId,
    pickupPointId:
      option === "B" && hub !== undefined ? hub.id : bundle.pointId,
    status: option === "B" ? "RETURNED" : "IN_TRANSIT",
    createdAt: now,
    updatedAt: now,
    simulated: false,
  };

  const items: LabeledTransactionItem[] = [
    {
      label: "allocation",
      item: {
        Update: {
          TableName: env.TABLE_ALLOCATIONS,
          Key: { allocationId: allocation.allocationId },
          UpdateExpression:
            "SET #qty = :remaining, #status = :status, #updatedAt = :now",
          ConditionExpression:
            "#status = :inTransit AND #qty = :previousQty AND #volunteerId = :volunteerId",
          ExpressionAttributeNames: {
            "#qty": "qty",
            "#status": "status",
            "#updatedAt": "updatedAt",
            "#volunteerId": "volunteerId",
          },
          ExpressionAttributeValues: {
            ":remaining": remainingQty,
            ":status": originalAllocationAfter.status,
            ":inTransit": "IN_TRANSIT",
            ":previousQty": allocation.qty,
            ":volunteerId": allocation.volunteerId,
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
          Key: { bundleId: bundle.bundleId },
          UpdateExpression:
            remainingQty > 0
              ? "SET #qty = #qty - :qty"
              : "SET #qty = #qty - :qty, #status = :available REMOVE #allocationId",
          ConditionExpression:
            "#status = :inTransit AND #allocationId = :allocationId AND #qty >= :qty",
          ExpressionAttributeNames: {
            "#qty": "qty",
            "#status": "status",
            "#allocationId": "allocationId",
          },
          ExpressionAttributeValues: {
            ":qty": qty,
            ":inTransit": "IN_TRANSIT",
            ":allocationId": allocation.allocationId,
            ...(remainingQty > 0 ? {} : { ":available": "AVAILABLE" }),
          },
        },
      },
    },
    {
      label: "need",
      item: {
        Update: {
          TableName: env.TABLE_NEEDS,
          Key: { shelterId: need.shelterId, itemKey: need.itemKey },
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
            ":qty": qty,
            ":now": now,
          },
        },
      },
    },
    {
      label: "newBundle",
      item: {
        Put: {
          TableName: env.TABLE_BUNDLES,
          Item: newBundle,
          ConditionExpression: "attribute_not_exists(#bundleId)",
          ExpressionAttributeNames: { "#bundleId": "bundleId" },
        },
      },
    },
    {
      label: "newAllocation",
      item: {
        Put: {
          TableName: env.TABLE_ALLOCATIONS,
          Item: newAllocation,
          ConditionExpression: "attribute_not_exists(#allocationId)",
          ExpressionAttributeNames: { "#allocationId": "allocationId" },
        },
      },
    },
  ];

  let destinationNeedAfter: Need | undefined;
  let createdDestinationNeed = false;
  if (option === "A" || option === "C") {
    if (destinationShelter === undefined) {
      if (option === "A") {
        throw new DestinationNeedConflictError();
      }
      throw new DomainValidationError(
        "Destination shelter is required for option C",
        "VALIDATION_ERROR",
      );
    }
    const destinationNeed = await getNeed(
      ddb,
      env,
      destinationShelter.id,
      allocation.itemKey,
    );
    if (destinationNeed === undefined) {
      if (option === "A") {
        throw new DestinationNeedConflictError();
      }
      createdDestinationNeed = true;
      destinationNeedAfter = {
        shelterId: destinationShelter.id,
        itemKey: allocation.itemKey,
        qtyNeeded: qty,
        qtyAllocated: qty,
        qtyDelivered: 0,
        deadline: Math.max(need.deadline, now + HOUR_MS),
        updatedAt: now,
        simulated: false,
      };
      items.push({
        label: "destinationNeed",
        item: {
          Put: {
            TableName: env.TABLE_NEEDS,
            Item: destinationNeedAfter,
            ConditionExpression: "attribute_not_exists(#shelterId)",
            ExpressionAttributeNames: { "#shelterId": "shelterId" },
          },
        },
      });
    } else {
      if (destinationNeed.qtyAllocated + qty > destinationNeed.qtyNeeded) {
        if (option === "A") {
          throw new DestinationNeedConflictError();
        }
        throw new DomainConflictError(
          "Destination shelter need is already filled",
          "DESTINATION_NEED_FULL",
          destinationNeed,
        );
      }
      destinationNeedAfter = {
        ...destinationNeed,
        qtyAllocated: destinationNeed.qtyAllocated + qty,
        updatedAt: now,
      };
      items.push({
        label: "destinationNeed",
        item: {
          Update: {
            TableName: env.TABLE_NEEDS,
            Key: {
              shelterId: destinationShelter.id,
              itemKey: allocation.itemKey,
            },
            UpdateExpression:
              "SET #qtyAllocated = #qtyAllocated + :qty, #updatedAt = :now",
            ConditionExpression:
              "attribute_exists(#shelterId) AND #qtyAllocated <= :maxAllocated AND #qtyNeeded = :expectedNeeded",
            ExpressionAttributeNames: {
              "#shelterId": "shelterId",
              "#qtyAllocated": "qtyAllocated",
              "#qtyNeeded": "qtyNeeded",
              "#updatedAt": "updatedAt",
            },
            ExpressionAttributeValues: {
              ":qty": qty,
              ":now": now,
              ":maxAllocated": destinationNeed.qtyNeeded - qty,
              ":expectedNeeded": destinationNeed.qtyNeeded,
            },
          },
        },
      });
    }
  }

  if (option === "B") {
    if (hub === undefined) {
      throw new DomainValidationError(
        "Hub is required for option B",
        "HUB_NOT_FOUND",
      );
    }
  }

  if (defaulted) {
    const names: Record<string, string> = {
      "#status": "status",
      "#chosenOption": "chosenOption",
      "#decidedAt": "decidedAt",
    };
    const values: Record<string, unknown> = {
      ":timedOut": "TIMED_OUT",
      ":pending": "PENDING",
      ":option": option,
      ":now": now,
    };
    let expression =
      "SET #status = :timedOut, #chosenOption = :option, #decidedAt = :now";
    if (option === "C" && destinationShelter !== undefined) {
      names["#chosenShelterId"] = "chosenShelterId";
      values[":chosenShelterId"] = destinationShelter.id;
      expression += ", #chosenShelterId = :chosenShelterId";
    }
    if (option === "C") {
      names["#chosenQty"] = "chosenQty";
      values[":chosenQty"] = qty;
      expression += ", #chosenQty = :chosenQty";
    }
    items.push({
      label: "decision",
      item: {
        Update: {
          TableName: env.TABLE_DECISIONS,
          Key: { decisionId: decision.decisionId },
          UpdateExpression: expression,
          ConditionExpression: "#status = :pending",
          ExpressionAttributeNames: names,
          ExpressionAttributeValues: values,
        },
      },
    });
  }

  const eventActor = defaulted ? "system" : actor;
  const rerouteEvent = buildEvent({
    entityId: allocation.allocationId,
    type: "ALLOCATION_REROUTED",
    actor: eventActor,
    before: { allocation, bundle, need },
    after: {
      allocation: originalAllocationAfter,
      bundle: originalBundleAfter,
      need: originalNeedAfter,
      decisionId: decision.decisionId,
      option,
      ...(fallbackFrom !== undefined ? { fallbackFrom } : {}),
    },
    now,
  });
  items.push({ label: "event", item: eventPut(env.TABLE_EVENTS, rerouteEvent) });

  if (fallbackFrom !== undefined) {
    const conflictEvent = buildEvent({
      entityId: allocation.allocationId,
      type: "CONFLICT_PREVENTED",
      actor: eventActor,
      after: {
        decisionId: decision.decisionId,
        allocationId: allocation.allocationId,
        attemptedOption: fallbackFrom,
        fallbackOption: option,
        reason: "DESTINATION_NEED_UNAVAILABLE",
      },
      now,
    });
    items.push({
      label: "event",
      item: eventPut(env.TABLE_EVENTS, conflictEvent),
    });
  }

  const newBundleEvent = buildEvent({
    entityId: newBundle.bundleId,
    type: "BUNDLE_CREATED",
    actor: eventActor,
    after: newBundle,
    now,
  });
  items.push({ label: "event", item: eventPut(env.TABLE_EVENTS, newBundleEvent) });

  const newAllocationEvent = buildEvent({
    entityId: newAllocation.allocationId,
    type: option === "B" ? "ALLOCATION_RETURNED" : "ALLOCATION_CREATED",
    actor: eventActor,
    after: {
      allocation: newAllocation,
      bundle: newBundle,
      ...(destinationNeedAfter !== undefined
        ? { need: destinationNeedAfter }
        : {}),
      decisionId: decision.decisionId,
    },
    now,
  });
  items.push({
    label: "event",
    item: eventPut(env.TABLE_EVENTS, newAllocationEvent),
  });

  if (option === "C") {
    const manualEvent = buildEvent({
      entityId: newAllocation.allocationId,
      type: "MANUAL_REROUTE",
      actor: eventActor,
      after: {
        allocation: newAllocation,
        need: destinationNeedAfter,
        createdNeed: createdDestinationNeed,
        decisionId: decision.decisionId,
      },
      now,
    });
    items.push({ label: "event", item: eventPut(env.TABLE_EVENTS, manualEvent) });
  }

  if (defaulted) {
    const timeoutEvent = buildEvent({
      entityId: decision.decisionId,
      type: "DECISION_TIMEOUT_DEFAULT",
      actor: "system",
      before: toPublicDecision(decision),
      after: {
        decisionId: decision.decisionId,
        chosenOption: option,
        allocationId: allocation.allocationId,
        surplusQty: qty,
        ...(fallbackFrom !== undefined ? { fallbackFrom } : {}),
      },
      now,
    });
    items.push({ label: "event", item: eventPut(env.TABLE_EVENTS, timeoutEvent) });
  }

  const result: RerouteExecutionResult = {
    decisionId: decision.decisionId,
    allocationId: allocation.allocationId,
    option,
    ...(fallbackFrom !== undefined ? { fallbackFrom } : {}),
    newAllocationId: newAllocation.allocationId,
    newBundleId: newBundle.bundleId,
  };
  const executedEvent = buildEvent({
    entityId: allocation.allocationId,
    type: "REROUTE_EXECUTED",
    actor: eventActor,
    after: result,
    now,
  });
  items.push({ label: "event", item: eventPut(env.TABLE_EVENTS, executedEvent) });
  items.push({
    label: "idempotency",
    item: buildIdempotencyPut(
      env.TABLE_IDEMPOTENCY,
      `reroute-exec-${decision.decisionId}`,
      result,
      now,
    ),
  });

  const outcome = await executeIdempotentMutation<RerouteExecutionResult>({
    ddb,
    env,
    idempotencyKey: `reroute-exec-${decision.decisionId}`,
    items,
    onConflict: async (failedLabel) => {
      if (option === "A" && failedLabel === "destinationNeed") {
        throw new DestinationNeedConflictError();
      }
      const freshAllocation = await getAllocation(
        ddb,
        env,
        allocation.allocationId,
      );
      return new DomainConflictError(
        "Allocation changed while executing reroute",
        "ALLOCATION_CONFLICT",
        freshAllocation,
      );
    },
  });
  if (outcome !== undefined) {
    return outcome.result;
  }
  return result;
}

export async function executeRerouteDecision(
  input: ExecuteRerouteDecisionInput,
  options: RerouteOptions = {},
): Promise<MutationResult<RerouteExecutionResult>> {
  const { ddb, env, now } = resolveContext(options);
  const stored = await getStoredDecision(ddb, env, input.decisionId);
  if (stored === undefined) {
    throw new DomainNotFoundError("Decision not found", "DECISION_NOT_FOUND");
  }
  if (stored.allocationId !== input.allocationId) {
    throw new DomainConflictError(
      "Decision does not belong to this allocation",
      "DECISION_CONFLICT",
      toPublicDecision(stored),
    );
  }
  const defaulted = input.defaulted === true;
  if (defaulted) {
    if (stored.status !== "PENDING") {
      const replay = await readIdempotencyResult<RerouteExecutionResult>(
        ddb,
        env.TABLE_IDEMPOTENCY,
        `reroute-exec-${stored.decisionId}`,
      );
      if (replay.found) {
        return { result: replay.result, replayed: true };
      }
      throw new DomainConflictError(
        "Decision is no longer pending",
        "DECISION_NOT_PENDING",
        toPublicDecision(stored),
      );
    }
  } else {
    if (stored.status !== "DECIDED") {
      throw new DomainConflictError(
        "Decision is not decided",
        "DECISION_NOT_DECIDED",
        toPublicDecision(stored),
      );
    }
    if (stored.chosenOption !== input.option) {
      throw new DomainConflictError(
        "Decision option does not match",
        "DECISION_CONFLICT",
        toPublicDecision(stored),
      );
    }
  }

  const allocation = await getAllocation(ddb, env, input.allocationId);
  if (allocation === undefined) {
    throw new DomainNotFoundError(
      "Allocation not found",
      "ALLOCATION_NOT_FOUND",
    );
  }
  if (allocation.status !== "IN_TRANSIT") {
    throw new DomainConflictError(
      "Allocation is not in transit",
      "ALLOCATION_NOT_IN_TRANSIT",
      allocation,
    );
  }
  const [bundle, need] = await Promise.all([
    getBundle(ddb, env, allocation.bundleId),
    getNeed(ddb, env, allocation.shelterId, allocation.itemKey),
  ]);
  if (bundle === undefined) {
    throw new DomainNotFoundError("Bundle not found", "BUNDLE_NOT_FOUND");
  }
  if (need === undefined) {
    throw new DomainNotFoundError("Need not found", "NEED_NOT_FOUND");
  }
  if (bundle.qty < allocation.qty) {
    throw new DomainConflictError(
      "Bundle quantity is smaller than the allocation quantity",
      "BUNDLE_QTY_CONFLICT",
      bundle,
    );
  }
  if (need.qtyAllocated < stored.surplusQty) {
    throw new DomainConflictError(
      "Need allocation is lower than the reroute surplus",
      "NEED_CONFLICT",
      need,
    );
  }

  const optionId = input.option;
  const option = stored.options.find((candidate) => candidate.id === optionId);
  const qty =
    optionId === "C"
      ? (input.qty ?? stored.chosenQty ?? option?.qty ?? stored.surplusQty)
      : stored.surplusQty;
  const destinationId =
    optionId === "C"
      ? (input.shelterId ?? stored.chosenShelterId ?? option?.shelterId)
      : option?.shelterId;
  const destinationShelter =
    optionId === "A" || optionId === "C"
      ? destinationId !== undefined
        ? await getLocation(ddb, env, destinationId)
        : undefined
      : undefined;
  const hub =
    optionId === "B"
      ? option?.hubId !== undefined
        ? await getLocation(ddb, env, option.hubId)
        : await findNearestHub(ddb, env, allocation.shelterId, now)
      : undefined;

  const branchInput: ExecuteBranchInput = {
    allocation,
    bundle,
    need,
    decision: stored as StoredRerouteDecision,
    option: optionId,
    ...(destinationShelter !== undefined ? { destinationShelter } : {}),
    ...(hub !== undefined ? { hub } : {}),
    qty,
    actor: input.actor,
    defaulted,
  };

  try {
    const result = await executeBranch(branchInput, { ddb, env, now });
    return { result, replayed: false };
  } catch (error) {
    if (!(error instanceof DestinationNeedConflictError)) {
      throw error;
    }
    const fallback = await executeBranch(
      {
        ...branchInput,
        option: "B",
        destinationShelter: undefined,
        hub:
          hub ??
          (await findNearestHub(ddb, env, allocation.shelterId, now)),
        fallbackFrom: "A",
      },
      { ddb, env, now },
    );
    return { result: fallback, replayed: false };
  }
}

async function findNearestHub(
  ddb: ReturnType<typeof resolveContext>["ddb"],
  env: AppEnv,
  shelterId: string,
  now: number,
): Promise<Location | undefined> {
  const locations = await listLocations({ ddb, env, now });
  const shelter = locations.find((location) => location.id === shelterId);
  const hubs = locations.filter((location) => location.type === "HUB");
  if (shelter === undefined) {
    return hubs[0];
  }
  return hubs
    .map((hub) => ({ hub, distanceKm: haversineKm(shelter, hub) }))
    .sort(
      (a, b) =>
        a.distanceKm - b.distanceKm || a.hub.id.localeCompare(b.hub.id),
    )[0]?.hub;
}

export async function executeDefaultReroute(
  input: {
    readonly allocationId: string;
    readonly decisionId: string;
    readonly actor?: string;
  },
  options: RerouteOptions = {},
): Promise<MutationResult<RerouteExecutionResult>> {
  const { ddb, env } = resolveContext(options);
  const stored = await getStoredDecision(ddb, env, input.decisionId);
  if (stored === undefined) {
    throw new DomainNotFoundError("Decision not found", "DECISION_NOT_FOUND");
  }
  if (stored.allocationId !== input.allocationId) {
    throw new DomainConflictError(
      "Decision does not belong to this allocation",
      "DECISION_CONFLICT",
      toPublicDecision(stored),
    );
  }
  const option = stored.options.find(
    (candidate) => candidate.id === stored.recommendation,
  );
  return executeRerouteDecision(
    {
      allocationId: stored.allocationId,
      decisionId: stored.decisionId,
      option: stored.recommendation,
      ...(option?.shelterId !== undefined
        ? { shelterId: option.shelterId }
        : {}),
      ...(option?.qty !== undefined ? { qty: option.qty } : {}),
      actor: input.actor ?? "system",
      defaulted: true,
    },
    options,
  );
}

export async function getRerouteDecision(
  decisionId: string,
  options: DomainOptions = {},
): Promise<Decision | undefined> {
  const { ddb, env } = resolveContext(options);
  return getDecision(ddb, env, decisionId);
}
