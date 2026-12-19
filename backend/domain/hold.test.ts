import { StartExecutionCommand } from "@aws-sdk/client-sfn";
import { PutCommand } from "@aws-sdk/lib-dynamodb";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { Bundle, Need, Offer } from "../../shared/contract";
import { HOLD_MS } from "../../shared/scoring-constants";
import {
  configureProcessEnv,
  createTestContext,
  makeApiEvent,
  type TestContext,
} from "../test/harness";
import { handler as generateOfferHandler } from "../handlers/generateOffer";
import { handler as holdReleaseFailedHandler } from "../handlers/holdReleaseFailed";
import { handler as releaseHoldHandler } from "../handlers/releaseHold";
import { resetEnvCache } from "../lib/env";
import { resetSfnClient, setSfnClient } from "../lib/sfn";
import { sweepExpiredHolds } from "./holdSweep";
import { startOfferHoldTimer } from "./holdTimer";
import { acceptOffer, createOffer, releaseHold } from "./offers";
import { getLedger } from "./queries";
import { getBundle, getNeed, getOffer } from "./reads";

const NOW = 1_700_000_000_000;
const HOUR_MS = 3_600_000;
const ITEM_KEY = "blanket#adult";

let ctx: TestContext;

beforeAll(async () => {
  ctx = await createTestContext("hold");
  configureProcessEnv(ctx);
});

beforeEach(async () => {
  await ctx.clear();
});

afterAll(async () => {
  await ctx.destroy();
});

async function seedBundle(
  input: {
    readonly bundleId: string;
    readonly qty: number;
    readonly status?: Bundle["status"];
    readonly heldBy?: string;
    readonly holdUntil?: number;
    readonly offerId?: string;
  },
): Promise<Bundle> {
  const bundle: Bundle = {
    bundleId: input.bundleId,
    pointId: "point_1",
    itemType: "blanket",
    size: "adult",
    qty: input.qty,
    status: input.status ?? "AVAILABLE",
    ...(input.heldBy !== undefined ? { heldBy: input.heldBy } : {}),
    ...(input.holdUntil !== undefined ? { holdUntil: input.holdUntil } : {}),
    ...(input.offerId !== undefined ? { offerId: input.offerId } : {}),
    lastConfirmedAt: NOW,
    createdAt: NOW,
    simulated: false,
  };
  await ctx.ddb.send(
    new PutCommand({ TableName: ctx.env.TABLE_BUNDLES, Item: bundle }),
  );
  return bundle;
}

async function seedNeed(
  input: {
    readonly shelterId: string;
    readonly qtyNeeded: number;
    readonly deadline?: number;
  },
): Promise<Need> {
  const need: Need = {
    shelterId: input.shelterId,
    itemKey: ITEM_KEY,
    qtyNeeded: input.qtyNeeded,
    qtyAllocated: 0,
    qtyDelivered: 0,
    deadline: input.deadline ?? NOW + 24 * HOUR_MS,
    updatedAt: NOW,
    simulated: false,
  };
  await ctx.ddb.send(
    new PutCommand({ TableName: ctx.env.TABLE_NEEDS, Item: need }),
  );
  return need;
}

async function seedOffer(qty = 20): Promise<Offer> {
  await seedBundle({ bundleId: "bundle-1", qty });
  await seedNeed({ shelterId: "shelter_a", qtyNeeded: qty });
  const created = await createOffer(
    {
      bundleId: "bundle-1",
      shelterId: "shelter_a",
      volunteerId: "vol-1",
      qty,
      score: 0.5,
      reason: "Test offer",
      idempotencyKey: "hold-offer-key",
    },
    ctx.options(NOW),
  );
  return created.result;
}

async function eventsOfType(
  type: string,
  entityId?: string,
): Promise<Awaited<ReturnType<typeof getLedger>>["events"]> {
  const ledger = await getLedger({ limit: 200 }, ctx.options());
  return ledger.events.filter(
    (event) =>
      event.type === type &&
      (entityId === undefined || event.entityId === entityId),
  );
}

async function seedGenerateOfferScenario(now: number): Promise<void> {
  const locations = [
    {
      id: "point_1",
      type: "POINT",
      name: "Point 1",
      lat: 0,
      lng: 0,
      address: "Test",
      coldNight: false,
      simulated: false,
    },
    {
      id: "shelter_a",
      type: "SHELTER",
      name: "Shelter A",
      lat: 0,
      lng: 0.01,
      address: "Test",
      coldNight: false,
      simulated: false,
    },
  ];
  for (const location of locations) {
    await ctx.ddb.send(
      new PutCommand({ TableName: ctx.env.TABLE_LOCATIONS, Item: location }),
    );
  }
  await seedBundle({ bundleId: "bundle-handler", qty: 10 });
  await ctx.ddb.send(
    new PutCommand({
      TableName: ctx.env.TABLE_NEEDS,
      Item: {
        shelterId: "shelter_a",
        itemKey: ITEM_KEY,
        qtyNeeded: 10,
        qtyAllocated: 0,
        qtyDelivered: 0,
        deadline: now + 5 * HOUR_MS,
        updatedAt: now,
        simulated: false,
      },
    }),
  );
}

describe("offer hold lifecycle", () => {
  it("expires and releases an offer through the releaseHold Lambda", async () => {
    const offer = await seedOffer();

    const released = await releaseHoldHandler({ offerId: offer.offerId });
    expect(released).toEqual({
      released: true,
      reason: "RELEASED",
      offerId: offer.offerId,
    });
    expect((await getOffer(ctx.ddb, ctx.env, offer.offerId))?.status).toBe(
      "EXPIRED",
    );
    expect((await getBundle(ctx.ddb, ctx.env, "bundle-1"))?.status).toBe(
      "AVAILABLE",
    );
    expect(
      (
        await getNeed(ctx.ddb, ctx.env, "shelter_a", ITEM_KEY)
      )?.qtyAllocated,
    ).toBe(0);
    const expiredEvents = await eventsOfType("HOLD_EXPIRED", offer.offerId);
    expect(expiredEvents).toHaveLength(1);
  });

  it("does not release an accepted offer", async () => {
    const offer = await seedOffer();
    await acceptOffer(
      {
        offerId: offer.offerId,
        volunteerId: "vol-1",
        idempotencyKey: "accept-before-release",
      },
      ctx.options(NOW + 1_000),
    );

    const released = await releaseHold(
      { offerId: offer.offerId },
      ctx.options(NOW + HOLD_MS + 1),
    );
    expect(released).toEqual({
      released: false,
      reason: "ALREADY_ACCEPTED",
      offerId: offer.offerId,
    });
    expect((await getBundle(ctx.ddb, ctx.env, "bundle-1"))?.status).toBe(
      "CLAIMED",
    );
    expect(
      (
        await getNeed(ctx.ddb, ctx.env, "shelter_a", ITEM_KEY)
      )?.qtyAllocated,
    ).toBe(20);
    expect(await eventsOfType("HOLD_EXPIRED", offer.offerId)).toHaveLength(0);
  });

  it("sweeps an orphaned expired hold", async () => {
    const offer = await seedOffer();

    const swept = await sweepExpiredHolds(ctx.options(NOW + HOLD_MS + 1));
    expect(swept.scanned).toBe(1);
    expect(swept.released).toBe(1);
    expect(swept.results[0]).toMatchObject({
      bundleId: "bundle-1",
      offerId: offer.offerId,
      released: true,
      reason: "RELEASED",
    });
    expect((await getOffer(ctx.ddb, ctx.env, offer.offerId))?.status).toBe(
      "EXPIRED",
    );
    expect((await getBundle(ctx.ddb, ctx.env, "bundle-1"))?.status).toBe(
      "AVAILABLE",
    );
    expect(
      (
        await getNeed(ctx.ddb, ctx.env, "shelter_a", ITEM_KEY)
      )?.qtyAllocated,
    ).toBe(0);
    expect(await eventsOfType("HOLD_EXPIRED", offer.offerId)).toHaveLength(1);
  });

  it("does not double-decrement qtyAllocated on concurrent releases", async () => {
    const offer = await seedOffer(20);

    const results = await Promise.all([
      releaseHold(
        { offerId: offer.offerId },
        ctx.options(NOW + HOLD_MS + 1),
      ),
      releaseHold(
        { offerId: offer.offerId },
        ctx.options(NOW + HOLD_MS + 1),
      ),
    ]);
    expect(results.filter((result) => result.released)).toHaveLength(1);
    expect(
      (
        await getNeed(ctx.ddb, ctx.env, "shelter_a", ITEM_KEY)
      )?.qtyAllocated,
    ).toBe(0);
    expect((await getBundle(ctx.ddb, ctx.env, "bundle-1"))?.status).toBe(
      "AVAILABLE",
    );
    expect(await eventsOfType("HOLD_EXPIRED", offer.offerId)).toHaveLength(1);
  });
});

describe("offer hold timer", () => {
  const arn =
    "arn:aws:states:us-east-1:123456789012:stateMachine:OfferHoldStateMachine";

  it("starts the state machine with offerId and holdSeconds", async () => {
    const commands: StartExecutionCommand[] = [];
    const result = await startOfferHoldTimer({
      offerId: "offer-1",
      holdSeconds: 10,
      ddb: ctx.ddb,
      env: { ...ctx.env, OFFER_HOLD_STATE_MACHINE_ARN: arn },
      now: NOW,
      sfn: {
        send: async (command) => {
          if (command instanceof StartExecutionCommand) {
            commands.push(command);
          }
          return { executionArn: `${arn}/execution/offer-hold-offer-1` };
        },
      },
    });
    expect(result).toEqual({ started: true });
    expect(commands).toHaveLength(1);
    expect(commands[0]?.input).toMatchObject({
      stateMachineArn: arn,
      name: "offer-hold-offer-1",
    });
    expect(JSON.parse(commands[0]?.input.input ?? "{}")).toEqual({
      offerId: "offer-1",
      holdSeconds: 10,
    });
  });

  it("logs and records HOLD_RELEASE_FAILED when starting the timer fails", async () => {
    const result = await startOfferHoldTimer({
      offerId: "offer-fail",
      holdSeconds: 10,
      ddb: ctx.ddb,
      env: { ...ctx.env, OFFER_HOLD_STATE_MACHINE_ARN: arn },
      now: NOW,
      sfn: {
        send: async () => {
          throw new Error("sfn unavailable");
        },
      },
    });
    expect(result.started).toBe(false);
    expect(result.error).toContain("sfn unavailable");
    const failedEvents = await eventsOfType("HOLD_RELEASE_FAILED", "offer-fail");
    expect(failedEvents).toHaveLength(1);
    expect(failedEvents[0]?.after).toMatchObject({
      offerId: "offer-fail",
      stage: "START_EXECUTION",
      error: "sfn unavailable",
    });
  });

  it("records HOLD_RELEASE_FAILED from the state machine failure task", async () => {
    const result = await holdReleaseFailedHandler({
      offerId: "offer-release-fail",
      error: { Error: "release failed", Cause: "boom" },
    });
    expect(result).toEqual({ ok: true, offerId: "offer-release-fail" });
    const failedEvents = await eventsOfType(
      "HOLD_RELEASE_FAILED",
      "offer-release-fail",
    );
    expect(failedEvents).toHaveLength(1);
    expect(failedEvents[0]?.after).toMatchObject({
      offerId: "offer-release-fail",
      stage: "RELEASE_HOLD",
    });
  });

  it("starts the hold timer after generateOffer commits", async () => {
    const now = Date.now();
    await seedGenerateOfferScenario(now);

    const commands: StartExecutionCommand[] = [];
    const previousArn = process.env.OFFER_HOLD_STATE_MACHINE_ARN;
    process.env.OFFER_HOLD_STATE_MACHINE_ARN = arn;
    resetEnvCache();
    setSfnClient({
      send: async (command) => {
        if (command instanceof StartExecutionCommand) {
          commands.push(command);
        }
        return {};
      },
    });
    try {
      const response = await generateOfferHandler(
        makeApiEvent({
          sub: "vol-handler",
          groups: ["volunteer"],
          headers: { "Idempotency-Key": "handler-hold-key" },
          body: JSON.stringify({ lat: 0, lng: 0 }),
        }),
      );
      expect(response.statusCode).toBe(200);
      const offer = JSON.parse(response.body ?? "{}") as Offer;
      expect(commands).toHaveLength(1);
      expect(commands[0]?.input.stateMachineArn).toBe(arn);
      expect(JSON.parse(commands[0]?.input.input ?? "{}")).toEqual({
        offerId: offer.offerId,
        holdSeconds: 120,
      });
    } finally {
      setSfnClient(undefined);
      if (previousArn === undefined) {
        delete process.env.OFFER_HOLD_STATE_MACHINE_ARN;
      } else {
        process.env.OFFER_HOLD_STATE_MACHINE_ARN = previousArn;
      }
      resetSfnClient();
      resetEnvCache();
    }
  });

  it("keeps generateOffer successful and records failure when the timer fails", async () => {
    const now = Date.now();
    await seedGenerateOfferScenario(now);

    const previousArn = process.env.OFFER_HOLD_STATE_MACHINE_ARN;
    process.env.OFFER_HOLD_STATE_MACHINE_ARN = arn;
    resetEnvCache();
    setSfnClient({
      send: async () => {
        throw new Error("sfn offline");
      },
    });
    try {
      const response = await generateOfferHandler(
        makeApiEvent({
          sub: "vol-handler",
          groups: ["volunteer"],
          headers: { "Idempotency-Key": "handler-hold-fail-key" },
          body: JSON.stringify({ lat: 0, lng: 0 }),
        }),
      );
      expect(response.statusCode).toBe(200);
      const offer = JSON.parse(response.body ?? "{}") as Offer;
      expect((await getOffer(ctx.ddb, ctx.env, offer.offerId))?.status).toBe(
        "PENDING",
      );
      const failedEvents = await eventsOfType(
        "HOLD_RELEASE_FAILED",
        offer.offerId,
      );
      expect(failedEvents).toHaveLength(1);
      expect(failedEvents[0]?.after).toMatchObject({
        offerId: offer.offerId,
        stage: "START_EXECUTION",
        error: "sfn offline",
      });
    } finally {
      setSfnClient(undefined);
      if (previousArn === undefined) {
        delete process.env.OFFER_HOLD_STATE_MACHINE_ARN;
      } else {
        process.env.OFFER_HOLD_STATE_MACHINE_ARN = previousArn;
      }
      resetSfnClient();
      resetEnvCache();
    }
  });
});
