import { PutCommand, ScanCommand, UpdateCommand } from "@aws-sdk/lib-dynamodb";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { Bundle, Need, Offer } from "../../shared/contract";
import { HOLD_MS } from "../../shared/scoring-constants";
import { DomainConflictError } from "./errors";
import {
  acceptOffer,
  createOffer,
  declineOffer,
  deliverAllocation,
  pickupAllocation,
  releaseHold,
  type AcceptOfferInput,
  type CreateOfferInput,
} from "./offers";
import { getLedger } from "./queries";
import { getBundle, getNeed, getOffer, getShelterStat } from "./reads";
import { handler as acceptOfferHandler } from "../handlers/acceptOffer";
import {
  configureProcessEnv,
  createTestContext,
  makeApiEvent,
  type TestContext,
} from "../test/harness";

const NOW = 1_700_000_000_000;
const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;
const ITEM_KEY = "blanket#adult";

let ctx: TestContext;

beforeAll(async () => {
  ctx = await createTestContext("offers");
  configureProcessEnv(ctx);
});

beforeEach(async () => {
  await ctx.clear();
});

afterAll(async () => {
  await ctx.destroy();
});

async function seedBundle(
  context: TestContext,
  input: {
    readonly bundleId: string;
    readonly qty: number;
    readonly pointId?: string;
    readonly status?: Bundle["status"];
    readonly heldBy?: string;
    readonly holdUntil?: number;
    readonly offerId?: string;
    readonly lastConfirmedAt?: number;
    readonly createdAt?: number;
  },
): Promise<Bundle> {
  const bundle: Bundle = {
    bundleId: input.bundleId,
    pointId: input.pointId ?? "point_1",
    itemType: "blanket",
    size: "adult",
    qty: input.qty,
    status: input.status ?? "AVAILABLE",
    ...(input.heldBy !== undefined ? { heldBy: input.heldBy } : {}),
    ...(input.holdUntil !== undefined ? { holdUntil: input.holdUntil } : {}),
    ...(input.offerId !== undefined ? { offerId: input.offerId } : {}),
    lastConfirmedAt: input.lastConfirmedAt ?? NOW,
    createdAt: input.createdAt ?? NOW,
    simulated: false,
  };
  await context.ddb.send(
    new PutCommand({ TableName: context.env.TABLE_BUNDLES, Item: bundle }),
  );
  return bundle;
}

async function seedNeed(
  context: TestContext,
  input: {
    readonly shelterId: string;
    readonly qtyNeeded: number;
    readonly itemKey?: string;
    readonly qtyAllocated?: number;
    readonly qtyDelivered?: number;
    readonly deadline?: number;
    readonly updatedAt?: number;
  },
): Promise<Need> {
  const need: Need = {
    shelterId: input.shelterId,
    itemKey: input.itemKey ?? ITEM_KEY,
    qtyNeeded: input.qtyNeeded,
    qtyAllocated: input.qtyAllocated ?? 0,
    qtyDelivered: input.qtyDelivered ?? 0,
    deadline: input.deadline ?? NOW + DAY_MS,
    updatedAt: input.updatedAt ?? NOW,
    simulated: false,
  };
  await context.ddb.send(
    new PutCommand({ TableName: context.env.TABLE_NEEDS, Item: need }),
  );
  return need;
}

async function countRows(
  context: TestContext,
  tableName: string,
): Promise<number> {
  const response = await context.ddb.send(
    new ScanCommand({ TableName: tableName, Select: "COUNT" }),
  );
  return response.Count ?? 0;
}

function offerInput(
  overrides: Partial<CreateOfferInput> = {},
): CreateOfferInput {
  return {
    bundleId: "bundle-1",
    shelterId: "shelter_a",
    volunteerId: "vol-1",
    qty: 10,
    score: 0.9,
    reason: "Urgent need",
    idempotencyKey: "offer-key",
    ...overrides,
  };
}

function acceptInput(
  offerId: string,
  overrides: Partial<AcceptOfferInput> = {},
): AcceptOfferInput {
  return {
    offerId,
    volunteerId: "vol-1",
    idempotencyKey: "accept-key",
    ...overrides,
  };
}

function dateKey(epochMs: number): string {
  return new Date(epochMs).toISOString().slice(0, 10);
}

describe("offers and allocations", () => {
  it("runs create, accept, pickup, and deliver with leftover quantity", async () => {
    await seedBundle(ctx, { bundleId: "bundle-1", qty: 20 });
    await seedNeed(ctx, { shelterId: "shelter_a", qtyNeeded: 20 });

    const created = await createOffer(offerInput(), ctx.options(NOW));
    expect(created.replayed).toBe(false);
    expect(created.result).toMatchObject({
      bundleId: "bundle-1",
      shelterId: "shelter_a",
      itemKey: ITEM_KEY,
      qty: 10,
      status: "PENDING",
      expiresAt: NOW + HOLD_MS,
    });

    const heldBundle = await getBundle(ctx.ddb, ctx.env, "bundle-1");
    expect(heldBundle).toMatchObject({
      status: "HELD",
      heldBy: "vol-1",
      offerId: created.result.offerId,
      holdUntil: NOW + HOLD_MS,
    });
    const allocatedNeed = await getNeed(
      ctx.ddb,
      ctx.env,
      "shelter_a",
      ITEM_KEY,
    );
    expect(allocatedNeed?.qtyAllocated).toBe(10);

    const accepted = await acceptOffer(
      acceptInput(created.result.offerId),
      ctx.options(NOW + 1000),
    );
    expect(accepted.result).toMatchObject({
      offerId: created.result.offerId,
      bundleId: "bundle-1",
      shelterId: "shelter_a",
      itemKey: ITEM_KEY,
      qty: 10,
      volunteerId: "vol-1",
      pickupPointId: "point_1",
      status: "CLAIMED",
    });
    expect(
      (await getOffer(ctx.ddb, ctx.env, created.result.offerId))?.status,
    ).toBe("ACCEPTED");
    expect((await getBundle(ctx.ddb, ctx.env, "bundle-1"))?.status).toBe(
      "CLAIMED",
    );

    const pickedUp = await pickupAllocation(
      {
        allocationId: accepted.result.allocationId,
        volunteerId: "vol-1",
        idempotencyKey: "pickup-key",
      },
      ctx.options(NOW + 2000),
    );
    expect(pickedUp.result.status).toBe("IN_TRANSIT");
    expect((await getBundle(ctx.ddb, ctx.env, "bundle-1"))?.status).toBe(
      "IN_TRANSIT",
    );

    const delivered = await deliverAllocation(
      {
        allocationId: accepted.result.allocationId,
        volunteerId: "vol-1",
        idempotencyKey: "deliver-key",
      },
      ctx.options(NOW + 3000),
    );
    expect(delivered.result.status).toBe("DELIVERED");
    expect((await getBundle(ctx.ddb, ctx.env, "bundle-1"))).toMatchObject({
      status: "DELIVERED",
      qty: 10,
    });

    const leftovers = await ctx.ddb.send(
      new ScanCommand({
        TableName: ctx.env.TABLE_BUNDLES,
        FilterExpression: "#bundleId <> :deliveredId",
        ExpressionAttributeNames: { "#bundleId": "bundleId" },
        ExpressionAttributeValues: { ":deliveredId": "bundle-1" },
      }),
    );
    expect(leftovers.Items).toHaveLength(1);
    expect(leftovers.Items?.[0]).toMatchObject({
      pointId: "point_1",
      itemType: "blanket",
      size: "adult",
      qty: 10,
      status: "AVAILABLE",
    });

    const deliveredNeed = await getNeed(
      ctx.ddb,
      ctx.env,
      "shelter_a",
      ITEM_KEY,
    );
    expect(deliveredNeed).toMatchObject({
      qtyAllocated: 10,
      qtyDelivered: 10,
    });
    const stat = await getShelterStat(
      ctx.ddb,
      ctx.env,
      "shelter_a",
      dateKey(NOW + 3000),
    );
    expect(stat?.deliveredByItemKey[ITEM_KEY]).toBe(10);

    const ledger = await getLedger({ limit: 200 }, ctx.options());
    expect(ledger.events.map((event) => event.type)).toEqual(
      expect.arrayContaining([
        "OFFER_CREATED",
        "OFFER_ACCEPTED",
        "ALLOCATION_CREATED",
        "ALLOCATION_PICKED_UP",
        "ALLOCATION_DELIVERED",
        "BUNDLE_CREATED",
      ]),
    );
  });

  it("allows exactly one of two concurrent accepts", async () => {
    await seedBundle(ctx, { bundleId: "bundle-1", qty: 20 });
    await seedNeed(ctx, { shelterId: "shelter_a", qtyNeeded: 20 });
    const created = await createOffer(
      offerInput({ idempotencyKey: "concurrent-offer" }),
      ctx.options(NOW),
    );

    const settled = await Promise.allSettled([
      acceptOffer(
        acceptInput(created.result.offerId, {
          idempotencyKey: "accept-a",
        }),
        ctx.options(NOW + 1000),
      ),
      acceptOffer(
        acceptInput(created.result.offerId, {
          idempotencyKey: "accept-b",
        }),
        ctx.options(NOW + 1000),
      ),
    ]);
    const fulfilled = settled.filter((result) => result.status === "fulfilled");
    const rejected = settled.filter((result) => result.status === "rejected");
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);

    const rejection = rejected[0];
    if (rejection === undefined || rejection.status !== "rejected") {
      throw new Error("Expected one rejected accept");
    }
    expect(rejection.reason).toBeInstanceOf(DomainConflictError);
    expect((rejection.reason as DomainConflictError).fresh).toBeDefined();
    expect(await countRows(ctx, ctx.env.TABLE_ALLOCATIONS)).toBe(1);
    expect(
      (await getOffer(ctx.ddb, ctx.env, created.result.offerId))?.status,
    ).toBe("ACCEPTED");
    expect((await getBundle(ctx.ddb, ctx.env, "bundle-1"))?.status).toBe(
      "CLAIMED",
    );

    await expect(
      acceptOffer(
        acceptInput(created.result.offerId, {
          idempotencyKey: "accept-c",
        }),
        ctx.options(NOW + 2000),
      ),
    ).rejects.toBeInstanceOf(DomainConflictError);
    expect(await countRows(ctx, ctx.env.TABLE_ALLOCATIONS)).toBe(1);
  });

  it("rejects an expired accept and releases the hold", async () => {
    await seedBundle(ctx, { bundleId: "bundle-1", qty: 20 });
    await seedNeed(ctx, { shelterId: "shelter_a", qtyNeeded: 20 });
    const created = await createOffer(
      offerInput({ idempotencyKey: "expiry-offer" }),
      ctx.options(NOW),
    );

    let caught: unknown;
    try {
      await acceptOffer(
        acceptInput(created.result.offerId),
        ctx.options(NOW + HOLD_MS + 1),
      );
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(DomainConflictError);
    const conflict = caught as DomainConflictError;
    expect(conflict.code).toBe("OFFER_EXPIRED");
    expect(conflict.fresh).toMatchObject({
      offerId: created.result.offerId,
      status: "PENDING",
    });
    expect(await countRows(ctx, ctx.env.TABLE_ALLOCATIONS)).toBe(0);

    const released = await releaseHold(
      { offerId: created.result.offerId },
      ctx.options(NOW + HOLD_MS + 2),
    );
    expect(released).toEqual({
      released: true,
      reason: "RELEASED",
      offerId: created.result.offerId,
    });
    expect((await getBundle(ctx.ddb, ctx.env, "bundle-1"))?.status).toBe(
      "AVAILABLE",
    );
    expect(
      (
        await getNeed(ctx.ddb, ctx.env, "shelter_a", ITEM_KEY)
      )?.qtyAllocated,
    ).toBe(0);
    expect(
      (await getOffer(ctx.ddb, ctx.env, created.result.offerId))?.status,
    ).toBe("EXPIRED");
  });

  it("rejects qty beyond unmet need and accepts a fitting remainder", async () => {
    await seedBundle(ctx, { bundleId: "bundle-1", qty: 20 });
    await seedNeed(ctx, { shelterId: "shelter_a", qtyNeeded: 10 });

    let caught: unknown;
    try {
      await createOffer(
        offerInput({ qty: 15, idempotencyKey: "too-many" }),
        ctx.options(NOW),
      );
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(DomainConflictError);
    const conflict = caught as DomainConflictError;
    expect(conflict.code).toBe("NEED_UNAVAILABLE");
    expect(conflict.fresh).toMatchObject({
      qtyNeeded: 10,
      qtyAllocated: 0,
    });
    expect(await countRows(ctx, ctx.env.TABLE_OFFERS)).toBe(0);
    expect(await countRows(ctx, ctx.env.TABLE_EVENTS)).toBe(0);
    expect(await countRows(ctx, ctx.env.TABLE_IDEMPOTENCY)).toBe(0);
    expect((await getBundle(ctx.ddb, ctx.env, "bundle-1"))?.status).toBe(
      "AVAILABLE",
    );

    await seedNeed(ctx, {
      shelterId: "shelter_a",
      qtyNeeded: 10,
      qtyAllocated: 8,
      updatedAt: NOW + 5,
    });
    await expect(
      createOffer(
        offerInput({ qty: 5, idempotencyKey: "partial-too-many" }),
        ctx.options(NOW + 10),
      ),
    ).rejects.toBeInstanceOf(DomainConflictError);

    const partial = await createOffer(
      offerInput({ qty: 2, idempotencyKey: "partial-ok" }),
      ctx.options(NOW + 20),
    );
    expect(partial.result.status).toBe("PENDING");
    expect(
      (
        await getNeed(ctx.ddb, ctx.env, "shelter_a", ITEM_KEY)
      )?.qtyAllocated,
    ).toBe(10);
  });

  it("replays idempotent create and accept calls", async () => {
    await seedBundle(ctx, { bundleId: "bundle-1", qty: 20 });
    await seedNeed(ctx, { shelterId: "shelter_a", qtyNeeded: 20 });

    const first = await createOffer(
      offerInput({ idempotencyKey: "same-offer" }),
      ctx.options(NOW),
    );
    const second = await createOffer(
      offerInput({ idempotencyKey: "same-offer" }),
      ctx.options(NOW + 5000),
    );
    expect(first.replayed).toBe(false);
    expect(second.replayed).toBe(true);
    expect(second.result).toEqual(first.result);
    expect(await countRows(ctx, ctx.env.TABLE_OFFERS)).toBe(1);
    expect(
      (
        await getNeed(ctx.ddb, ctx.env, "shelter_a", ITEM_KEY)
      )?.qtyAllocated,
    ).toBe(10);
    const createdEvents = (
      await getLedger({ limit: 200 }, ctx.options())
    ).events.filter((event) => event.type === "OFFER_CREATED");
    expect(createdEvents).toHaveLength(1);

    const acceptFirst = await acceptOffer(
      acceptInput(first.result.offerId, {
        idempotencyKey: "same-accept",
      }),
      ctx.options(NOW + 1000),
    );
    const acceptSecond = await acceptOffer(
      acceptInput(first.result.offerId, {
        idempotencyKey: "same-accept",
      }),
      ctx.options(NOW + 2000),
    );
    expect(acceptFirst.replayed).toBe(false);
    expect(acceptSecond.replayed).toBe(true);
    expect(acceptSecond.result).toEqual(acceptFirst.result);
    expect(await countRows(ctx, ctx.env.TABLE_ALLOCATIONS)).toBe(1);
  });

  it("declines a pending offer and releases its hold", async () => {
    await seedBundle(ctx, { bundleId: "bundle-1", qty: 20 });
    await seedNeed(ctx, { shelterId: "shelter_a", qtyNeeded: 20 });
    const created = await createOffer(
      offerInput({ idempotencyKey: "decline-offer" }),
      ctx.options(NOW),
    );

    const declined = await declineOffer(
      {
        offerId: created.result.offerId,
        volunteerId: "vol-1",
        idempotencyKey: "decline-key",
      },
      ctx.options(NOW + 1000),
    );
    expect(declined.replayed).toBe(false);
    expect(declined.result.status).toBe("DECLINED");
    expect(
      (await getOffer(ctx.ddb, ctx.env, created.result.offerId))?.status,
    ).toBe("DECLINED");
    expect((await getBundle(ctx.ddb, ctx.env, "bundle-1"))?.status).toBe(
      "AVAILABLE",
    );
    expect(
      (
        await getNeed(ctx.ddb, ctx.env, "shelter_a", ITEM_KEY)
      )?.qtyAllocated,
    ).toBe(0);

    const replay = await declineOffer(
      {
        offerId: created.result.offerId,
        volunteerId: "vol-1",
        idempotencyKey: "decline-key",
      },
      ctx.options(NOW + 2000),
    );
    expect(replay.replayed).toBe(true);
    expect(replay.result).toEqual(declined.result);
    expect(
      (
        await getLedger({ limit: 200 }, ctx.options())
      ).events.filter((event) => event.type === "OFFER_DECLINED"),
    ).toHaveLength(1);
  });

  it("does not release a hold after the offer was accepted", async () => {
    await seedBundle(ctx, { bundleId: "bundle-1", qty: 20 });
    await seedNeed(ctx, { shelterId: "shelter_a", qtyNeeded: 20 });
    const created = await createOffer(
      offerInput({ idempotencyKey: "release-after-accept-offer" }),
      ctx.options(NOW),
    );
    await acceptOffer(
      acceptInput(created.result.offerId, {
        idempotencyKey: "release-after-accept",
      }),
      ctx.options(NOW + 1000),
    );
    const eventCount = await countRows(ctx, ctx.env.TABLE_EVENTS);

    const released = await releaseHold(
      { offerId: created.result.offerId },
      ctx.options(NOW + HOLD_MS + 1000),
    );
    expect(released).toEqual({
      released: false,
      reason: "ALREADY_ACCEPTED",
      offerId: created.result.offerId,
    });
    expect(await countRows(ctx, ctx.env.TABLE_EVENTS)).toBe(eventCount);
    expect((await getBundle(ctx.ddb, ctx.env, "bundle-1"))?.status).toBe(
      "CLAIMED",
    );
    expect(
      (
        await getNeed(ctx.ddb, ctx.env, "shelter_a", ITEM_KEY)
      )?.qtyAllocated,
    ).toBe(10);
  });

  it("returns fresh bundle and suggestion in a bundle conflict", async () => {
    await seedBundle(ctx, {
      bundleId: "bundle-1",
      qty: 20,
      status: "HELD",
      heldBy: "vol-other",
      holdUntil: NOW + 60_000,
      offerId: "other-offer",
    });
    await seedBundle(ctx, { bundleId: "bundle-2", qty: 15 });
    await seedNeed(ctx, {
      shelterId: "shelter_b",
      qtyNeeded: 10,
    });

    let caught: unknown;
    try {
      await createOffer(
        offerInput({
          bundleId: "bundle-1",
          shelterId: "shelter_b",
          volunteerId: "vol-2",
          score: 0.5,
          idempotencyKey: "conflict-offer",
        }),
        ctx.options(NOW),
      );
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(DomainConflictError);
    const conflict = caught as DomainConflictError;
    expect(conflict.code).toBe("BUNDLE_UNAVAILABLE");
    expect(conflict.fresh).toMatchObject({
      bundleId: "bundle-1",
      status: "HELD",
    });
    expect(conflict.suggestion).toMatchObject({
      bundleId: "bundle-2",
      status: "AVAILABLE",
      qty: 15,
    });
  });

  it("expires an old hold and applies the net need delta when retaking", async () => {
    const oldOffer: Offer = {
      offerId: "old-offer",
      volunteerId: "vol-old",
      bundleId: "bundle-1",
      shelterId: "shelter_a",
      itemKey: ITEM_KEY,
      qty: 5,
      score: 0.5,
      reason: "Old hold",
      status: "PENDING",
      expiresAt: NOW - 1,
      createdAt: NOW - 10_000,
      simulated: false,
    };
    await ctx.ddb.send(
      new PutCommand({ TableName: ctx.env.TABLE_OFFERS, Item: oldOffer }),
    );
    await seedBundle(ctx, {
      bundleId: "bundle-1",
      qty: 20,
      status: "HELD",
      heldBy: "vol-old",
      holdUntil: NOW - 1,
      offerId: "old-offer",
    });
    await seedNeed(ctx, {
      shelterId: "shelter_a",
      qtyNeeded: 20,
      qtyAllocated: 5,
      updatedAt: NOW - 1,
    });

    const created = await createOffer(
      offerInput({ qty: 10, idempotencyKey: "retake-offer" }),
      ctx.options(NOW),
    );
    expect(created.result.status).toBe("PENDING");
    expect(
      (await getOffer(ctx.ddb, ctx.env, "old-offer"))?.status,
    ).toBe("EXPIRED");
    expect(
      (
        await getNeed(ctx.ddb, ctx.env, "shelter_a", ITEM_KEY)
      )?.qtyAllocated,
    ).toBe(10);
    expect((await getBundle(ctx.ddb, ctx.env, "bundle-1"))).toMatchObject({
      status: "HELD",
      heldBy: "vol-1",
      offerId: created.result.offerId,
    });
  });

  it("returns a 409 body with fresh and suggestion from the handler", async () => {
    const realNow = Date.now();
    await seedBundle(ctx, {
      bundleId: "bundle-1",
      qty: 20,
      lastConfirmedAt: realNow,
      createdAt: realNow,
    });
    await seedBundle(ctx, {
      bundleId: "bundle-2",
      qty: 15,
      lastConfirmedAt: realNow,
      createdAt: realNow,
    });
    await seedNeed(ctx, {
      shelterId: "shelter_a",
      qtyNeeded: 10,
      deadline: realNow + DAY_MS,
      updatedAt: realNow,
    });
    const created = await createOffer(
      offerInput({ idempotencyKey: "handler-conflict-offer" }),
      ctx.options(realNow),
    );
    await ctx.ddb.send(
      new UpdateCommand({
        TableName: ctx.env.TABLE_BUNDLES,
        Key: { bundleId: "bundle-1" },
        UpdateExpression:
          "SET #status = :available REMOVE #heldBy, #holdUntil, #offerId",
        ExpressionAttributeNames: {
          "#status": "status",
          "#heldBy": "heldBy",
          "#holdUntil": "holdUntil",
          "#offerId": "offerId",
        },
        ExpressionAttributeValues: { ":available": "AVAILABLE" },
      }),
    );

    const response = await acceptOfferHandler(
      makeApiEvent({
        sub: "vol-1",
        groups: ["volunteer"],
        pathParameters: { id: created.result.offerId },
        headers: { "Idempotency-Key": "handler-accept-conflict" },
      }),
    );
    expect(response.statusCode).toBe(409);
    const body = JSON.parse(response.body ?? "{}") as {
      code?: string;
      fresh?: { bundleId?: string };
      suggestion?: { bundleId?: string };
    };
    expect(body.code).toBe("BUNDLE_UNAVAILABLE");
    expect(body.fresh?.bundleId).toBe("bundle-1");
    expect(body.suggestion?.bundleId).toBe("bundle-2");
  });

  it("sets the replay header when an accept is replayed through the handler", async () => {
    const realNow = Date.now();
    await seedBundle(ctx, {
      bundleId: "bundle-1",
      qty: 20,
      lastConfirmedAt: realNow,
      createdAt: realNow,
    });
    await seedNeed(ctx, {
      shelterId: "shelter_a",
      qtyNeeded: 20,
      deadline: realNow + DAY_MS,
      updatedAt: realNow,
    });
    const created = await createOffer(
      offerInput({ idempotencyKey: "handler-replay-offer" }),
      ctx.options(realNow),
    );
    const event = makeApiEvent({
      sub: "vol-1",
      groups: ["volunteer"],
      pathParameters: { id: created.result.offerId },
      headers: { "Idempotency-Key": "handler-accept-replay" },
    });

    const first = await acceptOfferHandler(event);
    const second = await acceptOfferHandler(event);
    expect(first.statusCode).toBe(200);
    expect(second.statusCode).toBe(200);
    expect(second.headers?.["Idempotent-Replay"]).toBe("true");
    expect(JSON.parse(second.body ?? "{}")).toEqual(
      JSON.parse(first.body ?? "{}"),
    );
    expect(await countRows(ctx, ctx.env.TABLE_ALLOCATIONS)).toBe(1);
  });
});
