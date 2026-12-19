import {
  SendTaskSuccessCommand,
  StartExecutionCommand,
} from "@aws-sdk/client-sfn";
import { PutCommand } from "@aws-sdk/lib-dynamodb";
import { marshall } from "@aws-sdk/util-dynamodb";
import type { DynamoDBStreamEvent } from "aws-lambda";
import {
  type Allocation,
  type Bundle,
  type Decision,
  type Location,
  type Need,
} from "../shared/contract";
import { getNeed } from "../backend/domain/reads";
import {
  getLedger,
  listVolunteerPendingDecisions,
} from "../backend/domain/queries";
import { handler as computeOptionsHandler } from "../backend/handlers/computeOptions";
import { handler as createDecisionHandler } from "../backend/handlers/createDecision";
import { handler as executeDecisionHandler } from "../backend/handlers/executeDecision";
import { handler as needsChangedHandler } from "../backend/handlers/needsChanged";
import { handler as submitDecisionHandler } from "../backend/handlers/submitDecision";
import { handler as updateNeedHandler } from "../backend/handlers/updateNeed";
import { resetEnvCache } from "../backend/lib/env";
import { resetSfnClient, setSfnClient } from "../backend/lib/sfn";
import setupLocalDynamo from "../backend/test/globalSetup";
import {
  configureProcessEnv,
  createTestContext,
  makeApiEvent,
  type TestContext,
} from "../backend/test/harness";

const ITEM_KEY = "blanket#adult";
const VOLUNTEER_ID = "vol-e2e";
const ALLOCATION_ID = "alloc-e2e";
const ARN =
  "arn:aws:states:us-east-1:123456789012:stateMachine:RerouteStateMachine";
const HOUR_MS = 3_600_000;
const NOW = Date.now();

function printNeedsTable(
  title: string,
  rows: readonly { readonly shelter: string; readonly need: Need }[],
): void {
  console.log(`\n${title}`);
  console.log("+------------+----------------+-----------+-----------+--------------+");
  console.log("| Shelter    | Item           | qtyNeeded | qtyAlloc  | qtyDelivered |");
  console.log("+------------+----------------+-----------+-----------+--------------+");
  for (const row of rows) {
    console.log(
      `| ${row.shelter.padEnd(10)} | ${row.need.itemKey.padEnd(14)} | ${String(row.need.qtyNeeded).padEnd(9)} | ${String(row.need.qtyAllocated).padEnd(9)} | ${String(row.need.qtyDelivered).padEnd(12)} |`,
    );
  }
  console.log("+------------+----------------+-----------+-----------+--------------+");
}

async function seedLocation(
  ctx: TestContext,
  input: Partial<Location> & Pick<Location, "id" | "type" | "name">,
): Promise<void> {
  const location: Location = {
    id: input.id,
    type: input.type,
    name: input.name,
    lat: input.lat ?? 0,
    lng: input.lng ?? 0,
    address: input.address ?? "E2E address",
    coldNight: false,
    simulated: false,
  };
  await ctx.ddb.send(
    new PutCommand({ TableName: ctx.env.TABLE_LOCATIONS, Item: location }),
  );
}

async function seedNeed(
  ctx: TestContext,
  input: Partial<Need> & Pick<Need, "shelterId">,
): Promise<void> {
  const need: Need = {
    shelterId: input.shelterId,
    itemKey: ITEM_KEY,
    qtyNeeded: input.qtyNeeded ?? 0,
    qtyAllocated: input.qtyAllocated ?? 0,
    qtyDelivered: 0,
    deadline: NOW + 24 * HOUR_MS,
    updatedAt: NOW,
    simulated: false,
  };
  await ctx.ddb.send(
    new PutCommand({ TableName: ctx.env.TABLE_NEEDS, Item: need }),
  );
}

async function seedAllocation(
  ctx: TestContext,
  bundle: Bundle,
  allocation: Allocation,
): Promise<void> {
  await ctx.ddb.send(
    new PutCommand({ TableName: ctx.env.TABLE_BUNDLES, Item: bundle }),
  );
  await ctx.ddb.send(
    new PutCommand({ TableName: ctx.env.TABLE_ALLOCATIONS, Item: allocation }),
  );
}

async function waitForDecision(
  ctx: TestContext,
  timeoutMs = 10_000,
): Promise<Decision> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const pending = await listVolunteerPendingDecisions(
      VOLUNTEER_ID,
      ctx.options(),
    );
    const decision = pending.find(
      (candidate) => candidate.allocationId === ALLOCATION_ID,
    );
    if (decision !== undefined) {
      return decision;
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error("Timed out waiting for a pending reroute decision");
}

async function main(): Promise<void> {
  const teardown = await setupLocalDynamo();
  const ctx = await createTestContext("reroute_e2e");
  let workflowError: unknown;
  const workflowInputs = new Map<string, Record<string, unknown>>();
  let executionResult: unknown;

  try {
    configureProcessEnv(ctx);
    process.env.REROUTE_STATE_MACHINE_ARN = ARN;
    resetEnvCache();

    const fakeSfn = {
      send: async (command: unknown) => {
        if (command instanceof StartExecutionCommand) {
          const input = JSON.parse(command.input.input ?? "{}") as Record<
            string,
            unknown
          >;
          const taskToken = `local-task-token-${String(input.allocationId ?? "unknown")}`;
          workflowInputs.set(taskToken, input);
          void (async () => {
            try {
              const options = await computeOptionsHandler(input);
              await createDecisionHandler({
                taskToken,
                input: { ...input, options },
              });
            } catch (error) {
              workflowError = error;
            }
          })();
          return {};
        }
        if (command instanceof SendTaskSuccessCommand) {
          const token = command.input.taskToken ?? "";
          const input = workflowInputs.get(token);
          if (input === undefined) {
            throw new Error("Unknown task token");
          }
          const decision = JSON.parse(command.input.output ?? "{}") as Decision;
          executionResult = await executeDecisionHandler({
            ...input,
            decision,
          });
          return {};
        }
        return {};
      },
    };
    setSfnClient(fakeSfn);

    await seedLocation(ctx, {
      id: "point-1",
      type: "POINT",
      name: "Collection Point 1",
      lat: 0,
      lng: 0,
    });
    await seedLocation(ctx, {
      id: "shelter-a",
      type: "SHELTER",
      name: "Shelter A",
      lat: 0,
      lng: 0,
    });
    await seedLocation(ctx, {
      id: "shelter-b",
      type: "SHELTER",
      name: "Shelter B",
      lat: 0.01,
      lng: 0,
    });
    await seedLocation(ctx, {
      id: "hub-1",
      type: "HUB",
      name: "Central Hub",
      lat: 0.02,
      lng: 0,
    });
    await seedNeed(ctx, {
      shelterId: "shelter-a",
      qtyNeeded: 10,
      qtyAllocated: 8,
    });
    await seedNeed(ctx, {
      shelterId: "shelter-b",
      qtyNeeded: 6,
      qtyAllocated: 1,
    });
    const bundle: Bundle = {
      bundleId: "bundle-e2e",
      pointId: "point-1",
      itemType: "blanket",
      size: "adult",
      qty: 10,
      status: "IN_TRANSIT",
      allocationId: ALLOCATION_ID,
      lastConfirmedAt: NOW,
      createdAt: NOW,
      simulated: false,
    };
    const allocation: Allocation = {
      allocationId: ALLOCATION_ID,
      bundleId: "bundle-e2e",
      shelterId: "shelter-a",
      itemKey: ITEM_KEY,
      qty: 8,
      volunteerId: VOLUNTEER_ID,
      pickupPointId: "point-1",
      status: "IN_TRANSIT",
      createdAt: NOW,
      updatedAt: NOW,
      simulated: false,
    };
    await seedAllocation(ctx, bundle, allocation);

    console.log("Blanket Run reroute e2e (local)");
    console.log(
      "Scenario: Shelter A lowers its need while a volunteer is IN_TRANSIT.",
    );
    console.log("Initial needs:");
    printNeedsTable("INITIAL", [
      {
        shelter: "shelter-a",
        need: (await getNeed(ctx.ddb, ctx.env, "shelter-a", ITEM_KEY))!,
      },
      {
        shelter: "shelter-b",
        need: (await getNeed(ctx.ddb, ctx.env, "shelter-b", ITEM_KEY))!,
      },
    ]);

    const updateResponse = await updateNeedHandler(
      makeApiEvent({
        sub: "shelter-a",
        groups: ["shelter"],
        pathParameters: {
          shelterId: "shelter-a",
          itemKey: ITEM_KEY,
        },
        headers: { "Idempotency-Key": "reroute-e2e-lower-need" },
        body: JSON.stringify({ qtyNeeded: 5 }),
      }),
    );
    if (updateResponse.statusCode !== 200) {
      throw new Error(
        `updateNeed failed: ${updateResponse.statusCode} ${updateResponse.body ?? ""}`,
      );
    }
    const updatedNeed = JSON.parse(updateResponse.body ?? "{}") as Need;
    console.log(
      `\nShelter A lowered qtyNeeded to 5 (qtyAllocated=${updatedNeed.qtyAllocated}).`,
    );
    console.log("Sending Needs stream MODIFY event to needsChanged...");

    const streamEvent = {
      Records: [
        {
          eventID: "reroute-e2e-need-event",
          eventName: "MODIFY",
          eventVersion: "1.1",
          eventSource: "aws:dynamodb",
          awsRegion: "us-east-1",
          dynamodb: {
            NewImage: marshall(updatedNeed),
            Keys: marshall({
              shelterId: updatedNeed.shelterId,
              itemKey: updatedNeed.itemKey,
            }),
            SequenceNumber: "1",
            SizeBytes: 100,
            StreamViewType: "NEW_AND_OLD_IMAGES",
          },
        },
      ],
    } as DynamoDBStreamEvent;
    const streamResult = await needsChangedHandler(streamEvent);
    console.log("needsChanged result:", streamResult);

    const decision = await waitForDecision(ctx);
    if (workflowError !== undefined) {
      throw workflowError;
    }
    console.log("\nPending decision received:");
    console.log(
      JSON.stringify(
        {
          decisionId: decision.decisionId,
          allocationId: decision.allocationId,
          surplusQty: decision.surplusQty,
          recommendation: decision.recommendation,
          expiresInSeconds: Math.max(
            0,
            Math.round((decision.expiresAt - Date.now()) / 1000),
          ),
          options: decision.options,
        },
        null,
        2,
      ),
    );

    printNeedsTable("BEFORE (after need lowered, before decision)", [
      {
        shelter: "shelter-a",
        need: (await getNeed(ctx.ddb, ctx.env, "shelter-a", ITEM_KEY))!,
      },
      {
        shelter: "shelter-b",
        need: (await getNeed(ctx.ddb, ctx.env, "shelter-b", ITEM_KEY))!,
      },
    ]);

    console.log("\nPOST /reroute/{allocationId}/decision -> option A");
    const submitResponse = await submitDecisionHandler(
      makeApiEvent({
        sub: VOLUNTEER_ID,
        groups: ["volunteer"],
        pathParameters: { allocationId: ALLOCATION_ID },
        headers: { "Idempotency-Key": "reroute-e2e-option-a" },
        body: JSON.stringify({
          decisionId: decision.decisionId,
          option: "A",
        }),
      }),
    );
    console.log("submitDecision status:", submitResponse.statusCode);
    if (submitResponse.statusCode !== 200) {
      throw new Error(
        `submitDecision failed: ${submitResponse.statusCode} ${submitResponse.body ?? ""}`,
      );
    }
    console.log("Execution result:", executionResult);

    printNeedsTable("AFTER (option A executed)", [
      {
        shelter: "shelter-a",
        need: (await getNeed(ctx.ddb, ctx.env, "shelter-a", ITEM_KEY))!,
      },
      {
        shelter: "shelter-b",
        need: (await getNeed(ctx.ddb, ctx.env, "shelter-b", ITEM_KEY))!,
      },
    ]);

    const ledger = await getLedger({ limit: 50 }, ctx.options());
    console.log("\nLedger entries (newest first):");
    for (const event of ledger.events) {
      console.log(
        `- ${event.type} | entity=${event.entityId} | actor=${event.actor}`,
      );
    }
  } finally {
    resetSfnClient();
    await ctx.destroy();
    if (teardown !== undefined) {
      await teardown();
    }
  }
}

await main();
