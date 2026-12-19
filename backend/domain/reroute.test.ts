import {
  SendTaskSuccessCommand,
  StartExecutionCommand,
} from "@aws-sdk/client-sfn";
import { PutCommand, ScanCommand } from "@aws-sdk/lib-dynamodb";
import { marshall } from "@aws-sdk/util-dynamodb";
import type { DynamoDBStreamEvent } from "aws-lambda";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  AllocationSchema,
  NeedSchema,
  type Allocation,
  type Bundle,
  type DecisionOption,
  type DecisionOptionId,
  type Location,
  type Need,
  type StoredDecision,
} from "../../shared/contract";
import {
  configureProcessEnv,
  createTestContext,
  makeApiEvent,
  type TestContext,
} from "../test/harness";
import { handler as getMeOffersHandler } from "../handlers/getMeOffers";
import { handler as needsChangedHandler } from "../handlers/needsChanged";
import { handler as submitDecisionHandler } from "../handlers/submitDecision";
import { DomainConflictError, DomainForbiddenError, DomainValidationError } from "./errors";
import { getLedger, listBundles, listNeeds } from "./queries";
import {
  getBundle,
  getDecision,
  getNeed,
  getStoredDecision,
} from "./reads";
import {
  computeRerouteOptions,
  createRerouteDecision,
  executeDefaultReroute,
  executeRerouteDecision,
  handleNeedsChanged,
  submitRerouteDecision,
  type ComputeOptionsResult,
  type RerouteExecutionResult,
} from "./reroute";
import { resetSfnClient, setSfnClient } from "../lib/sfn";

const NOW = 1_700_000_000_000;
const HOUR_MS = 3_600_000;
const ITEM_KEY = "blanket#adult";
const TOKEN = "task-token-123";

let ctx: TestContext;

beforeAll(async () => {
  ctx = await createTestContext("reroute");
  configureProcessEnv(ctx);
});

beforeEach(async () => {
  await ctx.clear();
});

afterAll(async () => {
  resetSfnClient();
  await ctx.destroy();
});

async function seedLocation(
  input: Partial<Location> & Pick<Location, "id" | "type" | "name">,
): Promise<Location> {
  const location: Location = {
    id: input.id,
    type: input.type,
    name: input.name,
    lat: input.lat ?? 0,
    lng: input.lng ?? 0,
    address: input.address ?? "Test address",
    coldNight: input.coldNight ?? false,
    simulated: false,
  };
  await ctx.ddb.send(
    new PutCommand({ TableName: ctx.env.TABLE_LOCATIONS, Item: location }),
  );
  return location;
}

async function seedNeed(
  input: Partial<Need> & Pick<Need, "shelterId">,
): Promise<Need> {
  const need: Need = {
    shelterId: input.shelterId,
    itemKey: input.itemKey ?? ITEM_KEY,
    qtyNeeded: input.qtyNeeded ?? 0,
    qtyAllocated: input.qtyAllocated ?? 0,
    qtyDelivered: input.qtyDelivered ?? 0,
    deadline: input.deadline ?? NOW + 24 * HOUR_MS,
    updatedAt: input.updatedAt ?? NOW,
    simulated: false,
  };
  await ctx.ddb.send(
    new PutCommand({ TableName: ctx.env.TABLE_NEEDS, Item: need }),
  );
  return need;
}

async function seedBundle(
  input: Partial<Bundle> & Pick<Bundle, "bundleId" | "qty">,
): Promise<Bundle> {
  const bundle: Bundle = {
    bundleId: input.bundleId,
    pointId: input.pointId ?? "point-1",
    itemType: "blanket",
    size: "adult",
    qty: input.qty,
    status: input.status ?? "AVAILABLE",
    ...(input.allocationId !== undefined
      ? { allocationId: input.allocationId }
      : {}),
    ...(input.heldBy !== undefined ? { heldBy: input.heldBy } : {}),
    ...(input.holdUntil !== undefined ? { holdUntil: input.holdUntil } : {}),
    ...(input.offerId !== undefined ? { offerId: input.offerId } : {}),
    lastConfirmedAt: input.lastConfirmedAt ?? NOW,
    createdAt: input.createdAt ?? NOW,
    simulated: false,
  };
  await ctx.ddb.send(
    new PutCommand({ TableName: ctx.env.TABLE_BUNDLES, Item: bundle }),
  );
  return bundle;
}

async function seedAllocation(
  input: Partial<Allocation> &
    Pick<Allocation, "allocationId" | "bundleId" | "shelterId" | "qty">,
): Promise<Allocation> {
  const allocation: Allocation = {
    allocationId: input.allocationId,
    bundleId: input.bundleId,
    shelterId: input.shelterId,
    itemKey: input.itemKey ?? ITEM_KEY,
    qty: input.qty,
    volunteerId: input.volunteerId ?? "vol-1",
    pickupPointId: input.pickupPointId ?? "point-1",
    status: input.status ?? "IN_TRANSIT",
    createdAt: input.createdAt ?? NOW,
    updatedAt: input.updatedAt ?? NOW,
    simulated: false,
  };
  await ctx.ddb.send(
    new PutCommand({ TableName: ctx.env.TABLE_ALLOCATIONS, Item: allocation }),
  );
  return allocation;
}

function makeOptions(
  input: {
    readonly shelterId?: string;
    readonly hubId?: string;
    readonly surplusQty?: number;
    readonly recommendation?: DecisionOptionId;
  } = {},
): ComputeOptionsResult {
  const qty = input.surplusQty ?? 2;
  const optionA: DecisionOption = {
    id: "A",
    kind: "SHELTER",
    qty,
    ...(input.shelterId !== undefined
      ? {
          shelterId: input.shelterId,
          shelterName: `Shelter ${input.shelterId}`,
          distanceKm: 1.2,
          etaMinutes: 3,
          reason: "Best unmet need.",
        }
      : { reason: "No other shelter has unmet need." }),
  };
  const optionB: DecisionOption = {
    id: "B",
    kind: "HUB",
    qty,
    ...(input.hubId !== undefined
      ? {
          hubId: input.hubId,
          hubName: `Hub ${input.hubId}`,
          distanceKm: 2.4,
          etaMinutes: 6,
          reason: "Nearest hub.",
        }
      : { reason: "No hub configured." }),
  };
  const optionC: DecisionOption = {
    id: "C",
    kind: "MANUAL",
    qty,
    requiresInput: ["shelterId", "qty"],
    reason: "Choose another shelter and quantity.",
  };
  return {
    options: [optionA, optionB, optionC],
    recommendation: input.recommendation ?? "A",
  };
}

async function seedStoredDecision(
  input: {
    readonly decisionId?: string;
    readonly allocationId: string;
    readonly volunteerId?: string;
    readonly shelterId: string;
    readonly surplusQty?: number;
    readonly options?: ComputeOptionsResult;
    readonly status?: StoredDecision["status"];
    readonly chosenOption?: DecisionOptionId;
    readonly chosenShelterId?: string;
    readonly chosenQty?: number;
    readonly expiresAt?: number;
    readonly recommendation?: DecisionOptionId;
  },
): Promise<StoredDecision> {
  const options =
    input.options ??
    makeOptions({
      shelterId: "shelter-b",
      hubId: "hub-1",
      surplusQty: input.surplusQty ?? 2,
      ...(input.recommendation !== undefined
        ? { recommendation: input.recommendation }
        : {}),
    });
  const decision: StoredDecision = {
    decisionId: input.decisionId ?? `decision-${input.allocationId}`,
    allocationId: input.allocationId,
    volunteerId: input.volunteerId ?? "vol-1",
    shelterId: input.shelterId,
    itemKey: ITEM_KEY,
    surplusQty: input.surplusQty ?? 2,
    options: options.options,
    recommendation: input.recommendation ?? options.recommendation,
    status: input.status ?? "DECIDED",
    expiresAt: input.expiresAt ?? NOW + 90_000,
    createdAt: NOW,
    ...(input.chosenOption !== undefined
      ? { chosenOption: input.chosenOption }
      : {}),
    ...(input.chosenShelterId !== undefined
      ? { chosenShelterId: input.chosenShelterId }
      : {}),
    ...(input.chosenQty !== undefined ? { chosenQty: input.chosenQty } : {}),
    ...(input.status === "PENDING" || input.chosenOption === undefined
      ? {}
      : { decidedAt: NOW }),
    taskToken: TOKEN,
  };
  await ctx.ddb.send(
    new PutCommand({ TableName: ctx.env.TABLE_DECISIONS, Item: decision }),
  );
  return decision;
}

async function seedBasicScenario(): Promise<{
  allocation: Allocation;
  bundle: Bundle;
  need: Need;
}> {
  await seedLocation({
    id: "point-1",
    type: "POINT",
    name: "Point 1",
    lat: 0,
    lng: 0,
  });
  await seedLocation({
    id: "shelter-a",
    type: "SHELTER",
    name: "Shelter A",
    lat: 0,
    lng: 0,
  });
  await seedLocation({
    id: "shelter-b",
    type: "SHELTER",
    name: "Shelter B",
    lat: 0.01,
    lng: 0,
  });
  await seedLocation({
    id: "hub-1",
    type: "HUB",
    name: "Hub 1",
    lat: 0.02,
    lng: 0,
  });
  const need = await seedNeed({
    shelterId: "shelter-a",
    qtyNeeded: 5,
    qtyAllocated: 4,
  });
  const bundle = await seedBundle({
    bundleId: "bundle-1",
    pointId: "point-1",
    qty: 6,
    status: "IN_TRANSIT",
    allocationId: "alloc-1",
  });
  const allocation = await seedAllocation({
    allocationId: "alloc-1",
    bundleId: "bundle-1",
    shelterId: "shelter-a",
    qty: 4,
    status: "IN_TRANSIT",
  });
  return { allocation, bundle, need };
}

async function eventsOfType(type: string) {
  const ledger = await getLedger({ limit: 200 }, ctx.options());
  return ledger.events.filter((event) => event.type === type);
}

async function scanAllocations(): Promise<Allocation[]> {
  const response = await ctx.ddb.send(
    new ScanCommand({ TableName: ctx.env.TABLE_ALLOCATIONS }),
  );
  return (response.Items ?? []).map((item) => AllocationSchema.parse(item));
}

async function assertInvariants(): Promise<void> {
  const needs = await listNeeds({}, ctx.options());
  for (const need of needs) {
    expect(NeedSchema.safeParse(need).success).toBe(true);
    expect(need.qtyAllocated).toBeGreaterThanOrEqual(0);
    expect(need.qtyAllocated).toBeLessThanOrEqual(need.qtyNeeded);
  }
  const bundles = await listBundles({}, ctx.options());
  const allocations = await scanAllocations();
  const allocationById = new Map(
    allocations.map((allocation) => [allocation.allocationId, allocation]),
  );
  const bundleIds = new Map(bundles.map((bundle) => [bundle.bundleId, bundle]));
  const seenBundleIds = new Set<string>();
  for (const allocation of allocations) {
    expect(bundleIds.has(allocation.bundleId)).toBe(true);
    expect(seenBundleIds.has(allocation.bundleId)).toBe(false);
    seenBundleIds.add(allocation.bundleId);
    expect(allocation.qty).toBeGreaterThanOrEqual(0);
  }
  for (const bundle of bundles) {
    expect(bundle.qty).toBeGreaterThanOrEqual(0);
    if (bundle.allocationId !== undefined) {
      const allocation = allocationById.get(bundle.allocationId);
      expect(allocation).toBeDefined();
      expect(allocation?.bundleId).toBe(bundle.bundleId);
    }
  }
}

function streamRecord(need: Need, eventId = "evt-1"): DynamoDBStreamEvent["Records"][number] {
  return {
    eventID: eventId,
    eventName: "MODIFY",
    eventVersion: "1.1",
    eventSource: "aws:dynamodb",
    awsRegion: "us-east-1",
    dynamodb: {
      NewImage: marshall(need),
      Keys: marshall({
        shelterId: need.shelterId,
        itemKey: need.itemKey,
      }),
      SequenceNumber: "1",
      SizeBytes: 100,
      StreamViewType: "NEW_AND_OLD_IMAGES",
    },
  } as DynamoDBStreamEvent["Records"][number];
}

describe("needsChanged stream", () => {
  it("releases a CLAIMED allocation and starts a reroute for IN_TRANSIT", async () => {
    const commands: StartExecutionCommand[] = [];
    const need = await seedNeed({
      shelterId: "shelter-a",
      qtyNeeded: 2,
      qtyAllocated: 5,
    });
    await seedBundle({
      bundleId: "bundle-claimed",
      qty: 1,
      status: "CLAIMED",
      allocationId: "alloc-claimed",
    });
    await seedAllocation({
      allocationId: "alloc-claimed",
      bundleId: "bundle-claimed",
      shelterId: "shelter-a",
      qty: 1,
      status: "CLAIMED",
      createdAt: NOW - 1000,
    });
    await seedBundle({
      bundleId: "bundle-transit",
      qty: 2,
      status: "IN_TRANSIT",
      allocationId: "alloc-transit",
    });
    await seedAllocation({
      allocationId: "alloc-transit",
      bundleId: "bundle-transit",
      shelterId: "shelter-a",
      qty: 2,
      status: "IN_TRANSIT",
      createdAt: NOW,
    });

    const result = await handleNeedsChanged(
      [streamRecord(need, "need-evt-1")],
      {
        ddb: ctx.ddb,
        env: {
          ...ctx.env,
          REROUTE_STATE_MACHINE_ARN:
            "arn:aws:states:us-east-1:123456789012:stateMachine:RerouteStateMachine",
        },
        now: NOW,
        sfn: {
          send: async (command) => {
            if (command instanceof StartExecutionCommand) {
              commands.push(command);
            }
            return {};
          },
        },
      },
    );
    expect(result).toEqual({ processed: 1, released: 1, started: 1 });
    expect(commands).toHaveLength(1);
    expect(JSON.parse(commands[0]?.input.input ?? "{}")).toMatchObject({
      allocationId: "alloc-transit",
      surplusQty: 2,
      shelterId: "shelter-a",
      itemKey: ITEM_KEY,
    });
    expect(commands[0]?.input.name).toContain("alloc-transit");

    const claimed = await ctx.ddb.send(
      new ScanCommand({
        TableName: ctx.env.TABLE_ALLOCATIONS,
        FilterExpression: "#allocationId = :id",
        ExpressionAttributeNames: { "#allocationId": "allocationId" },
        ExpressionAttributeValues: { ":id": "alloc-claimed" },
      }),
    );
    expect(claimed.Items?.[0]?.status).toBe("REROUTED");
    expect((await getBundle(ctx.ddb, ctx.env, "bundle-claimed"))?.status).toBe(
      "AVAILABLE",
    );
    expect(
      (await getBundle(ctx.ddb, ctx.env, "bundle-claimed"))?.allocationId,
    ).toBeUndefined();
    expect(
      (await getNeed(ctx.ddb, ctx.env, "shelter-a", ITEM_KEY))?.qtyAllocated,
    ).toBe(4);
    expect(await eventsOfType("AUTO_RELEASED")).toHaveLength(1);
  });

  it("is idempotent when the same need version is delivered twice", async () => {
    let starts = 0;
    const need = await seedNeed({
      shelterId: "shelter-a",
      qtyNeeded: 0,
      qtyAllocated: 2,
    });
    await seedBundle({
      bundleId: "bundle-transit",
      qty: 2,
      status: "IN_TRANSIT",
      allocationId: "alloc-transit",
    });
    await seedAllocation({
      allocationId: "alloc-transit",
      bundleId: "bundle-transit",
      shelterId: "shelter-a",
      qty: 2,
      status: "IN_TRANSIT",
    });
    const sender = {
      send: async (command: unknown) => {
        if (command instanceof StartExecutionCommand) {
          starts += 1;
          if (starts > 1) {
            const error = new Error("already exists");
            error.name = "ExecutionAlreadyExists";
            throw error;
          }
        }
        return {};
      },
    };
    const record = streamRecord(need, "need-evt-duplicate");
    const rerouteOptions = {
      ddb: ctx.ddb,
      env: {
        ...ctx.env,
        REROUTE_STATE_MACHINE_ARN:
          "arn:aws:states:us-east-1:123456789012:stateMachine:RerouteStateMachine",
      },
      now: NOW,
      sfn: sender,
    };
    const first = await handleNeedsChanged([record], rerouteOptions);
    const second = await handleNeedsChanged([record], rerouteOptions);
    expect(first.started).toBe(1);
    expect(second.started).toBe(0);
    expect(starts).toBe(2);
  });

  it("handler delegates stream records", async () => {
    const need = await seedNeed({
      shelterId: "shelter-a",
      qtyNeeded: 5,
      qtyAllocated: 5,
    });
    const result = await needsChangedHandler({
      Records: [streamRecord(need)],
    } as DynamoDBStreamEvent);
    expect(result).toEqual({ processed: 1, released: 0, started: 0 });
  });
});

describe("computeRerouteOptions", () => {
  it("returns A, B and C and recommends A when close with unmet need", async () => {
    const { allocation } = await seedBasicScenario();
    await seedNeed({
      shelterId: "shelter-b",
      qtyNeeded: 4,
      qtyAllocated: 0,
    });
    const result = await computeRerouteOptions(
      {
        allocationId: allocation.allocationId,
        surplusQty: 2,
        shelterId: "shelter-a",
        itemKey: ITEM_KEY,
      },
      ctx.options(NOW),
    );
    expect(result.options).toHaveLength(3);
    expect(result.options[0]).toMatchObject({
      id: "A",
      kind: "SHELTER",
      shelterId: "shelter-b",
      qty: 2,
    });
    expect(result.options[0]?.distanceKm).toBeGreaterThan(0);
    expect(result.options[0]?.etaMinutes).toBeGreaterThan(0);
    expect(result.options[0]?.reason).toContain("Shelter B");
    expect(result.options[1]).toMatchObject({
      id: "B",
      kind: "HUB",
      hubId: "hub-1",
      qty: 2,
    });
    expect(result.options[2]).toMatchObject({
      id: "C",
      kind: "MANUAL",
      requiresInput: ["shelterId", "qty"],
    });
    expect(result.recommendation).toBe("A");
  });

  it("recommends B when A is too far or there is no shelter candidate", async () => {
    const { allocation } = await seedBasicScenario();
    await seedLocation({
      id: "shelter-far",
      type: "SHELTER",
      name: "Shelter Far",
      lat: 0.2,
      lng: 0,
    });
    await seedNeed({
      shelterId: "shelter-far",
      qtyNeeded: 4,
      qtyAllocated: 0,
    });
    const result = await computeRerouteOptions(
      {
        allocationId: allocation.allocationId,
        surplusQty: 2,
        shelterId: "shelter-a",
        itemKey: ITEM_KEY,
      },
      ctx.options(NOW),
    );
    expect(result.recommendation).toBe("B");
    expect(result.options[0]).toMatchObject({
      id: "A",
      shelterId: "shelter-far",
    });
  });
});

describe("createDecision and client exposure", () => {
  it("stores the task token but never returns it to the volunteer", async () => {
    const { allocation } = await seedBasicScenario();
    await seedNeed({ shelterId: "shelter-b", qtyNeeded: 4, qtyAllocated: 0 });
    const options = await computeRerouteOptions(
      {
        allocationId: allocation.allocationId,
        surplusQty: 2,
        shelterId: "shelter-a",
        itemKey: ITEM_KEY,
      },
      ctx.options(NOW),
    );
    const decision = await createRerouteDecision(
      {
        allocationId: allocation.allocationId,
        surplusQty: 2,
        shelterId: "shelter-a",
        itemKey: ITEM_KEY,
        decisionId: "decision-1",
        needVersion: "need-v1",
        taskToken: TOKEN,
        options,
      },
      ctx.options(NOW),
    );
    expect(decision.decisionId).toBe("decision-1");
    expect((decision as unknown as Record<string, unknown>).taskToken).toBeUndefined();
    const stored = await getStoredDecision(ctx.ddb, ctx.env, "decision-1");
    expect(stored?.taskToken).toBe(TOKEN);
    expect(stored?.status).toBe("PENDING");
    expect(stored?.expiresAt).toBe(NOW + 90_000);
    expect(await getDecision(ctx.ddb, ctx.env, "decision-1")).not.toHaveProperty(
      "taskToken",
    );

    const response = await getMeOffersHandler(
      makeApiEvent({
        sub: "vol-1",
        groups: ["volunteer"],
      }),
    );
    expect(response.statusCode).toBe(200);
    expect(response.body).not.toContain("taskToken");
    const body = JSON.parse(response.body ?? "{}") as {
      pendingDecisions?: Array<Record<string, unknown>>;
    };
    expect(body.pendingDecisions).toHaveLength(1);
    expect(body.pendingDecisions?.[0]?.decisionId).toBe("decision-1");
  });
});

describe("submitDecision", () => {
  it("validates ownership, option C input and expiry; then sends task success", async () => {
    const { allocation } = await seedBasicScenario();
    const commands: SendTaskSuccessCommand[] = [];
    const sfn = {
      send: async (command: unknown) => {
        if (command instanceof SendTaskSuccessCommand) {
          commands.push(command);
        }
        return {};
      },
    };
    const decision = await seedStoredDecision({
      decisionId: "decision-submit",
      allocationId: allocation.allocationId,
      shelterId: "shelter-a",
      status: "PENDING",
      chosenOption: undefined,
      expiresAt: NOW + 60_000,
    });

    await expect(
      submitRerouteDecision(
        {
          allocationId: allocation.allocationId,
          decisionId: decision.decisionId,
          option: "A",
          volunteerId: "other-vol",
          idempotencyKey: "key-owner",
          sfn,
        },
        ctx.options(NOW),
      ),
    ).rejects.toBeInstanceOf(DomainForbiddenError);

    await expect(
      submitRerouteDecision(
        {
          allocationId: allocation.allocationId,
          decisionId: decision.decisionId,
          option: "C",
          volunteerId: "vol-1",
          idempotencyKey: "key-c-missing",
          sfn,
        },
        ctx.options(NOW),
      ),
    ).rejects.toBeInstanceOf(DomainValidationError);

    const result = await submitRerouteDecision(
      {
        allocationId: allocation.allocationId,
        decisionId: decision.decisionId,
        option: "A",
        volunteerId: "vol-1",
        idempotencyKey: "key-submit",
        sfn,
      },
      ctx.options(NOW),
    );
    expect(result.replayed).toBe(false);
    expect(result.result.status).toBe("DECIDED");
    expect(result.result.chosenOption).toBe("A");
    expect(commands).toHaveLength(1);
    expect(commands[0]?.input.taskToken).toBe(TOKEN);
    expect(JSON.parse(commands[0]?.input.output ?? "{}")).toMatchObject({
      decisionId: decision.decisionId,
      status: "DECIDED",
      chosenOption: "A",
    });

    const replay = await submitRerouteDecision(
      {
        allocationId: allocation.allocationId,
        decisionId: decision.decisionId,
        option: "A",
        volunteerId: "vol-1",
        idempotencyKey: "key-submit",
        sfn,
      },
      ctx.options(NOW),
    );
    expect(replay.replayed).toBe(true);
    expect(commands).toHaveLength(1);
  });

  it("rejects expired and already-decided decisions", async () => {
    const { allocation } = await seedBasicScenario();
    const expired = await seedStoredDecision({
      decisionId: "decision-expired",
      allocationId: allocation.allocationId,
      shelterId: "shelter-a",
      status: "PENDING",
      chosenOption: undefined,
      expiresAt: NOW - 1,
    });
    await expect(
      submitRerouteDecision(
        {
          allocationId: allocation.allocationId,
          decisionId: expired.decisionId,
          option: "A",
          volunteerId: "vol-1",
          idempotencyKey: "key-expired",
        },
        ctx.options(NOW),
      ),
    ).rejects.toMatchObject({ code: "DECISION_EXPIRED" });

    const decided = await seedStoredDecision({
      decisionId: "decision-already",
      allocationId: allocation.allocationId,
      shelterId: "shelter-a",
      status: "DECIDED",
      chosenOption: "A",
    });
    await expect(
      submitRerouteDecision(
        {
          allocationId: allocation.allocationId,
          decisionId: decided.decisionId,
          option: "A",
          volunteerId: "vol-1",
          idempotencyKey: "key-already",
        },
        ctx.options(NOW),
      ),
    ).rejects.toMatchObject({ code: "DECISION_NOT_PENDING" });
  });

  it("route handler requires auth, idempotency and returns the decision", async () => {
    const { allocation } = await seedBasicScenario();
    const decision = await seedStoredDecision({
      decisionId: "decision-route",
      allocationId: allocation.allocationId,
      shelterId: "shelter-a",
      status: "PENDING",
      chosenOption: undefined,
      expiresAt: Date.now() + 60_000,
    });
    const commands: SendTaskSuccessCommand[] = [];
    setSfnClient({
      send: async (command) => {
        if (command instanceof SendTaskSuccessCommand) {
          commands.push(command);
        }
        return {};
      },
    });
    try {
      const response = await submitDecisionHandler(
        makeApiEvent({
          sub: "vol-1",
          groups: ["volunteer"],
          pathParameters: { allocationId: allocation.allocationId },
          headers: { "Idempotency-Key": "route-key" },
          body: JSON.stringify({
            decisionId: decision.decisionId,
            option: "A",
          }),
        }),
      );
      expect(response.statusCode).toBe(200);
      expect(commands).toHaveLength(1);
      const body = JSON.parse(response.body ?? "{}") as {
        status?: string;
        chosenOption?: string;
      };
      expect(body.status).toBe("DECIDED");
      expect(body.chosenOption).toBe("A");
    } finally {
      resetSfnClient();
    }
  });
});

describe("executeDecision", () => {
  it("option A splits the allocation and moves surplus to the destination shelter", async () => {
    const { allocation } = await seedBasicScenario();
    await seedNeed({ shelterId: "shelter-b", qtyNeeded: 3, qtyAllocated: 0 });
    const decision = await seedStoredDecision({
      decisionId: "decision-a",
      allocationId: allocation.allocationId,
      shelterId: "shelter-a",
      chosenOption: "A",
      recommendation: "A",
    });
    const result = await executeRerouteDecision(
      {
        allocationId: allocation.allocationId,
        decisionId: decision.decisionId,
        option: "A",
        actor: "vol-1",
      },
      ctx.options(NOW),
    );
    expect(result.result.option).toBe("A");
    expect(result.result.newAllocationId).toBeDefined();
    expect(result.result.newBundleId).toBeDefined();

    const originalAllocation = await ctx.ddb.send(
      new ScanCommand({
        TableName: ctx.env.TABLE_ALLOCATIONS,
        FilterExpression: "#id = :id",
        ExpressionAttributeNames: { "#id": "allocationId" },
        ExpressionAttributeValues: { ":id": allocation.allocationId },
      }),
    );
    expect(originalAllocation.Items?.[0]?.qty).toBe(2);
    expect(originalAllocation.Items?.[0]?.status).toBe("IN_TRANSIT");
    expect((await getBundle(ctx.ddb, ctx.env, "bundle-1"))?.qty).toBe(4);
    expect(
      (await getNeed(ctx.ddb, ctx.env, "shelter-a", ITEM_KEY))?.qtyAllocated,
    ).toBe(2);
    expect(
      (await getNeed(ctx.ddb, ctx.env, "shelter-b", ITEM_KEY))?.qtyAllocated,
    ).toBe(2);
    const newAllocation = (
      await scanAllocations()
    ).find((item) => item.allocationId === result.result.newAllocationId);
    expect(newAllocation).toMatchObject({
      shelterId: "shelter-b",
      qty: 2,
      status: "IN_TRANSIT",
    });
    const newBundle = await getBundle(
      ctx.ddb,
      ctx.env,
      result.result.newBundleId ?? "",
    );
    expect(newBundle).toMatchObject({
      qty: 2,
      status: "IN_TRANSIT",
      allocationId: result.result.newAllocationId,
    });
    expect(await eventsOfType("ALLOCATION_REROUTED")).toHaveLength(1);
    expect(await eventsOfType("REROUTE_EXECUTED")).toHaveLength(1);
    expect(
      (await getStoredDecision(ctx.ddb, ctx.env, decision.decisionId))?.status,
    ).toBe("DECIDED");
    await assertInvariants();
  });

  it("option B creates an AVAILABLE hub bundle and marks the surplus allocation RETURNED", async () => {
    const { allocation } = await seedBasicScenario();
    const decision = await seedStoredDecision({
      decisionId: "decision-b",
      allocationId: allocation.allocationId,
      shelterId: "shelter-a",
      chosenOption: "B",
      recommendation: "B",
    });
    const result = await executeRerouteDecision(
      {
        allocationId: allocation.allocationId,
        decisionId: decision.decisionId,
        option: "B",
        actor: "vol-1",
      },
      ctx.options(NOW),
    );
    expect(result.result.option).toBe("B");
    const newBundle = await getBundle(
      ctx.ddb,
      ctx.env,
      result.result.newBundleId ?? "",
    );
    expect(newBundle).toMatchObject({
      pointId: "hub-1",
      qty: 2,
      status: "AVAILABLE",
    });
    expect(newBundle?.allocationId).toBeUndefined();
    const newAllocation = (
      await scanAllocations()
    ).find((item) => item.allocationId === result.result.newAllocationId);
    expect(newAllocation).toMatchObject({
      qty: 2,
      status: "RETURNED",
      pickupPointId: "hub-1",
    });
    expect(
      (await getNeed(ctx.ddb, ctx.env, "shelter-a", ITEM_KEY))?.qtyAllocated,
    ).toBe(2);
    expect(await eventsOfType("ALLOCATION_RETURNED")).toHaveLength(1);
    await assertInvariants();
  });

  it("option C creates the missing destination need and flags MANUAL_REROUTE", async () => {
    const { allocation } = await seedBasicScenario();
    await seedLocation({
      id: "shelter-c",
      type: "SHELTER",
      name: "Shelter C",
      lat: 0.03,
      lng: 0,
    });
    const decision = await seedStoredDecision({
      decisionId: "decision-c",
      allocationId: allocation.allocationId,
      shelterId: "shelter-a",
      chosenOption: "C",
      chosenShelterId: "shelter-c",
      chosenQty: 2,
      recommendation: "A",
    });
    const result = await executeRerouteDecision(
      {
        allocationId: allocation.allocationId,
        decisionId: decision.decisionId,
        option: "C",
        shelterId: "shelter-c",
        qty: 2,
        actor: "vol-1",
      },
      ctx.options(NOW),
    );
    expect(result.result.option).toBe("C");
    const destinationNeed = await getNeed(
      ctx.ddb,
      ctx.env,
      "shelter-c",
      ITEM_KEY,
    );
    expect(destinationNeed).toMatchObject({
      qtyNeeded: 2,
      qtyAllocated: 2,
      qtyDelivered: 0,
    });
    expect(
      (await getNeed(ctx.ddb, ctx.env, "shelter-a", ITEM_KEY))?.qtyAllocated,
    ).toBe(2);
    const newAllocation = (
      await scanAllocations()
    ).find((item) => item.allocationId === result.result.newAllocationId);
    expect(newAllocation).toMatchObject({
      shelterId: "shelter-c",
      qty: 2,
      status: "IN_TRANSIT",
    });
    expect(await eventsOfType("MANUAL_REROUTE")).toHaveLength(1);
    await assertInvariants();
  });

  it("option C updates an existing destination need", async () => {
    const { allocation } = await seedBasicScenario();
    await seedLocation({
      id: "shelter-c",
      type: "SHELTER",
      name: "Shelter C",
      lat: 0.03,
      lng: 0,
    });
    await seedNeed({ shelterId: "shelter-c", qtyNeeded: 3, qtyAllocated: 0 });
    const decision = await seedStoredDecision({
      decisionId: "decision-c-existing",
      allocationId: allocation.allocationId,
      shelterId: "shelter-a",
      chosenOption: "C",
      chosenShelterId: "shelter-c",
      chosenQty: 2,
      recommendation: "A",
    });
    await executeRerouteDecision(
      {
        allocationId: allocation.allocationId,
        decisionId: decision.decisionId,
        option: "C",
        shelterId: "shelter-c",
        qty: 2,
        actor: "vol-1",
      },
      ctx.options(NOW),
    );
    expect(
      (await getNeed(ctx.ddb, ctx.env, "shelter-c", ITEM_KEY))?.qtyAllocated,
    ).toBe(2);
    expect(await eventsOfType("MANUAL_REROUTE")).toHaveLength(1);
    await assertInvariants();
  });

  it("falls back to option B when the destination need is filled meanwhile", async () => {
    const { allocation } = await seedBasicScenario();
    await seedNeed({ shelterId: "shelter-b", qtyNeeded: 1, qtyAllocated: 1 });
    const decision = await seedStoredDecision({
      decisionId: "decision-fallback",
      allocationId: allocation.allocationId,
      shelterId: "shelter-a",
      chosenOption: "A",
      recommendation: "A",
    });
    const result = await executeRerouteDecision(
      {
        allocationId: allocation.allocationId,
        decisionId: decision.decisionId,
        option: "A",
        actor: "vol-1",
      },
      ctx.options(NOW),
    );
    expect(result.result.option).toBe("B");
    expect(result.result.fallbackFrom).toBe("A");
    expect(
      (await getNeed(ctx.ddb, ctx.env, "shelter-b", ITEM_KEY))?.qtyAllocated,
    ).toBe(1);
    expect(
      (await getNeed(ctx.ddb, ctx.env, "shelter-a", ITEM_KEY))?.qtyAllocated,
    ).toBe(2);
    const newBundle = await getBundle(
      ctx.ddb,
      ctx.env,
      result.result.newBundleId ?? "",
    );
    expect(newBundle).toMatchObject({
      pointId: "hub-1",
      qty: 2,
      status: "AVAILABLE",
    });
    const executed = await eventsOfType("REROUTE_EXECUTED");
    expect(executed).toHaveLength(1);
    expect(executed[0]?.after).toMatchObject({
      option: "B",
      fallbackFrom: "A",
    });
    expect(await eventsOfType("CONFLICT_PREVENTED")).toHaveLength(1);
    await assertInvariants();
  });

  it("timeout default executes the recommended option and records DECISION_TIMEOUT_DEFAULT", async () => {
    const { allocation } = await seedBasicScenario();
    await seedNeed({ shelterId: "shelter-b", qtyNeeded: 3, qtyAllocated: 0 });
    const decision = await seedStoredDecision({
      decisionId: "decision-timeout",
      allocationId: allocation.allocationId,
      shelterId: "shelter-a",
      status: "PENDING",
      chosenOption: undefined,
      recommendation: "A",
    });
    const result = await executeDefaultReroute(
      {
        allocationId: allocation.allocationId,
        decisionId: decision.decisionId,
      },
      ctx.options(NOW),
    );
    expect(result.result.option).toBe("A");
    const stored = await getStoredDecision(
      ctx.ddb,
      ctx.env,
      decision.decisionId,
    );
    expect(stored).toMatchObject({
      status: "TIMED_OUT",
      chosenOption: "A",
    });
    expect(await eventsOfType("DECISION_TIMEOUT_DEFAULT")).toHaveLength(1);
    expect(
      (await getNeed(ctx.ddb, ctx.env, "shelter-b", ITEM_KEY))?.qtyAllocated,
    ).toBe(2);
    expect(
      (await getNeed(ctx.ddb, ctx.env, "shelter-a", ITEM_KEY))?.qtyAllocated,
    ).toBe(2);
    await assertInvariants();
  });

  it("rejects a decision that is not decided for user execution", async () => {
    const { allocation } = await seedBasicScenario();
    const decision = await seedStoredDecision({
      decisionId: "decision-pending",
      allocationId: allocation.allocationId,
      shelterId: "shelter-a",
      status: "PENDING",
      chosenOption: undefined,
    });
    await expect(
      executeRerouteDecision(
        {
          allocationId: allocation.allocationId,
          decisionId: decision.decisionId,
          option: "A",
          actor: "vol-1",
        },
        ctx.options(NOW),
      ),
    ).rejects.toMatchObject({ code: "DECISION_NOT_DECIDED" });
  });
});

describe("reroute invariants", () => {
  it("does not double-allocate when executeDecision is called twice", async () => {
    const { allocation } = await seedBasicScenario();
    await seedNeed({ shelterId: "shelter-b", qtyNeeded: 3, qtyAllocated: 0 });
    const decision = await seedStoredDecision({
      decisionId: "decision-idempotent",
      allocationId: allocation.allocationId,
      shelterId: "shelter-a",
      chosenOption: "A",
      recommendation: "A",
    });
    const first = await executeRerouteDecision(
      {
        allocationId: allocation.allocationId,
        decisionId: decision.decisionId,
        option: "A",
        actor: "vol-1",
      },
      ctx.options(NOW),
    );
    const second = await executeRerouteDecision(
      {
        allocationId: allocation.allocationId,
        decisionId: decision.decisionId,
        option: "A",
        actor: "vol-1",
      },
      ctx.options(NOW),
    );
    expect(first.result).toEqual(second.result);
    expect(
      (await getNeed(ctx.ddb, ctx.env, "shelter-b", ITEM_KEY))?.qtyAllocated,
    ).toBe(2);
    expect(await eventsOfType("REROUTE_EXECUTED")).toHaveLength(1);
    await assertInvariants();
  });
});
