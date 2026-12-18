import { PutCommand, ScanCommand } from "@aws-sdk/lib-dynamodb";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { Bundle, Need } from "../../shared/contract";
import {
  DomainConflictError,
  DomainNotFoundError,
  DomainValidationError,
} from "./errors";
import { confirmBundleCount } from "./offers";
import { getLedger, listBundles, listNeeds } from "./queries";
import { getBundle, getNeed } from "./reads";
import { createBundle, updateNeed } from "./stock";
import { handler as createBundleHandler } from "../handlers/createBundle";
import { handler as getLedgerHandler } from "../handlers/getLedger";
import { handler as updateNeedHandler } from "../handlers/updateNeed";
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
  ctx = await createTestContext("stock");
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
    readonly status?: Bundle["status"];
    readonly lastConfirmedAt?: number;
    readonly createdAt?: number;
  },
): Promise<Bundle> {
  const bundle: Bundle = {
    bundleId: input.bundleId,
    pointId: "point_1",
    itemType: "blanket",
    size: "adult",
    qty: input.qty,
    status: input.status ?? "AVAILABLE",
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

describe("stock mutations and queries", () => {
  it("creates bundles, replays idempotently, and filters listings", async () => {
    const first = await createBundle(
      {
        pointId: "point_1",
        itemType: "blanket",
        size: "adult",
        qty: 20,
        actor: "lead-1",
        idempotencyKey: "create-1",
      },
      ctx.options(NOW),
    );
    expect(first.replayed).toBe(false);
    expect(first.result).toMatchObject({
      pointId: "point_1",
      itemType: "blanket",
      size: "adult",
      qty: 20,
      status: "AVAILABLE",
      lastConfirmedAt: NOW,
      createdAt: NOW,
    });

    const replay = await createBundle(
      {
        pointId: "point_1",
        itemType: "blanket",
        size: "adult",
        qty: 99,
        actor: "lead-1",
        idempotencyKey: "create-1",
      },
      ctx.options(NOW + 1000),
    );
    expect(replay.replayed).toBe(true);
    expect(replay.result).toEqual(first.result);
    expect(await countRows(ctx, ctx.env.TABLE_BUNDLES)).toBe(1);
    const createdEvents = (
      await getLedger({ limit: 200 }, ctx.options())
    ).events.filter((event) => event.type === "BUNDLE_CREATED");
    expect(createdEvents).toHaveLength(1);

    await createBundle(
      {
        pointId: "point_2",
        itemType: "blanket",
        size: "adult",
        qty: 5,
        actor: "lead-1",
        idempotencyKey: "create-2",
      },
      ctx.options(NOW + 1),
    );
    const pointOne = await listBundles({ pointId: "point_1" }, ctx.options());
    expect(pointOne).toHaveLength(1);
    expect(pointOne[0]?.bundleId).toBe(first.result.bundleId);
    const pointTwoAvailable = await listBundles(
      { pointId: "point_2", status: "AVAILABLE" },
      ctx.options(),
    );
    expect(pointTwoAvailable).toHaveLength(1);
    expect(pointTwoAvailable[0]?.pointId).toBe("point_2");
    const allAvailable = await listBundles(
      { status: "AVAILABLE" },
      ctx.options(),
    );
    expect(allAvailable).toHaveLength(2);
  });

  it("confirms bundle counts and replays the confirmation", async () => {
    await seedBundle(ctx, { bundleId: "bundle-1", qty: 20 });
    const confirmed = await confirmBundleCount(
      {
        bundleId: "bundle-1",
        qty: 25,
        actor: "lead-1",
        idempotencyKey: "confirm-1",
      },
      ctx.options(NOW + 1000),
    );
    expect(confirmed.replayed).toBe(false);
    expect(confirmed.result).toMatchObject({
      bundleId: "bundle-1",
      qty: 25,
      lastConfirmedAt: NOW + 1000,
      status: "AVAILABLE",
    });
    const confirmedEvents = (
      await getLedger({ limit: 200 }, ctx.options())
    ).events.filter((event) => event.type === "BUNDLE_CONFIRMED");
    expect(confirmedEvents).toHaveLength(1);
    expect(confirmedEvents[0]?.after).toMatchObject({
      qty: 25,
      delta: 5,
    });

    const replay = await confirmBundleCount(
      {
        bundleId: "bundle-1",
        qty: 30,
        actor: "lead-1",
        idempotencyKey: "confirm-1",
      },
      ctx.options(NOW + 2000),
    );
    expect(replay.replayed).toBe(true);
    expect(replay.result).toEqual(confirmed.result);
    expect(
      (
        await getLedger({ limit: 200 }, ctx.options())
      ).events.filter((event) => event.type === "BUNDLE_CONFIRMED"),
    ).toHaveLength(1);
  });

  it("rejects one of two concurrent confirmations", async () => {
    await seedBundle(ctx, { bundleId: "bundle-1", qty: 20 });
    const settled = await Promise.allSettled([
      confirmBundleCount(
        {
          bundleId: "bundle-1",
          qty: 21,
          actor: "lead-1",
          idempotencyKey: "confirm-a",
        },
        ctx.options(NOW + 1000),
      ),
      confirmBundleCount(
        {
          bundleId: "bundle-1",
          qty: 22,
          actor: "lead-1",
          idempotencyKey: "confirm-b",
        },
        ctx.options(NOW + 2000),
      ),
    ]);
    const fulfilled = settled.filter((result) => result.status === "fulfilled");
    const rejected = settled.filter((result) => result.status === "rejected");
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    const rejection = rejected[0];
    if (rejection === undefined || rejection.status !== "rejected") {
      throw new Error("Expected one rejected confirmation");
    }
    expect(rejection.reason).toBeInstanceOf(DomainConflictError);
    expect((rejection.reason as DomainConflictError).code).toBe(
      "BUNDLE_CONFLICT",
    );
    const finalBundle = await getBundle(ctx.ddb, ctx.env, "bundle-1");
    expect([21, 22]).toContain(finalBundle?.qty);
    expect(
      (
        await getLedger({ limit: 200 }, ctx.options())
      ).events.filter((event) => event.type === "BUNDLE_CONFIRMED"),
    ).toHaveLength(1);
  });

  it("updates needs and replays the update", async () => {
    await seedNeed(ctx, { shelterId: "shelter_a", qtyNeeded: 10 });
    const updated = await updateNeed(
      {
        shelterId: "shelter_a",
        itemKey: ITEM_KEY,
        qtyNeeded: 30,
        deadline: NOW + 2 * DAY_MS,
        actor: "shelter_a",
        idempotencyKey: "need-1",
      },
      ctx.options(NOW + 1000),
    );
    expect(updated.replayed).toBe(false);
    expect(updated.result).toMatchObject({
      shelterId: "shelter_a",
      itemKey: ITEM_KEY,
      qtyNeeded: 30,
      deadline: NOW + 2 * DAY_MS,
      updatedAt: NOW + 1000,
    });
    expect(
      (
        await getLedger({ limit: 200 }, ctx.options())
      ).events.filter((event) => event.type === "NEED_UPDATED"),
    ).toHaveLength(1);

    const replay = await updateNeed(
      {
        shelterId: "shelter_a",
        itemKey: ITEM_KEY,
        qtyNeeded: 99,
        actor: "shelter_a",
        idempotencyKey: "need-1",
      },
      ctx.options(NOW + 2000),
    );
    expect(replay.replayed).toBe(true);
    expect(replay.result).toEqual(updated.result);
    expect(
      (
        await getLedger({ limit: 200 }, ctx.options())
      ).events.filter((event) => event.type === "NEED_UPDATED"),
    ).toHaveLength(1);
  });

  it("rejects missing and invalid need updates", async () => {
    await expect(
      updateNeed(
        {
          shelterId: "missing",
          itemKey: ITEM_KEY,
          qtyNeeded: 5,
          actor: "admin-1",
          idempotencyKey: "missing-need",
        },
        ctx.options(NOW),
      ),
    ).rejects.toBeInstanceOf(DomainNotFoundError);
    await expect(
      updateNeed(
        {
          shelterId: "shelter_a",
          itemKey: "blanket",
          qtyNeeded: 5,
          actor: "admin-1",
          idempotencyKey: "invalid-item-key",
        },
        ctx.options(NOW),
      ),
    ).rejects.toBeInstanceOf(DomainValidationError);
  });

  it("rejects one of two concurrent need updates", async () => {
    await seedNeed(ctx, { shelterId: "shelter_a", qtyNeeded: 10 });
    const settled = await Promise.allSettled([
      updateNeed(
        {
          shelterId: "shelter_a",
          itemKey: ITEM_KEY,
          qtyNeeded: 20,
          actor: "shelter_a",
          idempotencyKey: "need-a",
        },
        ctx.options(NOW + 1000),
      ),
      updateNeed(
        {
          shelterId: "shelter_a",
          itemKey: ITEM_KEY,
          qtyNeeded: 30,
          actor: "shelter_a",
          idempotencyKey: "need-b",
        },
        ctx.options(NOW + 2000),
      ),
    ]);
    const fulfilled = settled.filter((result) => result.status === "fulfilled");
    const rejected = settled.filter((result) => result.status === "rejected");
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    const rejection = rejected[0];
    if (rejection === undefined || rejection.status !== "rejected") {
      throw new Error("Expected one rejected need update");
    }
    expect(rejection.reason).toBeInstanceOf(DomainConflictError);
    expect((rejection.reason as DomainConflictError).code).toBe(
      "NEED_CONFLICT",
    );
    const finalNeed = await getNeed(ctx.ddb, ctx.env, "shelter_a", ITEM_KEY);
    expect([20, 30]).toContain(finalNeed?.qtyNeeded);
    expect(
      (
        await getLedger({ limit: 200 }, ctx.options())
      ).events.filter((event) => event.type === "NEED_UPDATED"),
    ).toHaveLength(1);
  });

  it("enforces need update ownership in the handler", async () => {
    await seedNeed(ctx, { shelterId: "shelter_a", qtyNeeded: 10 });
    const own = await updateNeedHandler(
      makeApiEvent({
        sub: "shelter_a",
        groups: ["shelter"],
        pathParameters: {
          shelterId: "shelter_a",
          itemKey: encodeURIComponent(ITEM_KEY),
        },
        headers: { "Idempotency-Key": "handler-own-need" },
        body: JSON.stringify({ qtyNeeded: 20 }),
      }),
    );
    expect(own.statusCode).toBe(200);
    const ownBody = JSON.parse(own.body ?? "{}") as { qtyNeeded?: number };
    expect(ownBody.qtyNeeded).toBe(20);

    const other = await updateNeedHandler(
      makeApiEvent({
        sub: "shelter_b",
        groups: ["shelter"],
        pathParameters: {
          shelterId: "shelter_a",
          itemKey: encodeURIComponent(ITEM_KEY),
        },
        headers: { "Idempotency-Key": "handler-other-need" },
        body: JSON.stringify({ qtyNeeded: 30 }),
      }),
    );
    expect(other.statusCode).toBe(403);
    const otherBody = JSON.parse(other.body ?? "{}") as { code?: string };
    expect(otherBody.code).toBe("FORBIDDEN");

    const admin = await updateNeedHandler(
      makeApiEvent({
        sub: "admin-1",
        groups: ["admin"],
        pathParameters: {
          shelterId: "shelter_a",
          itemKey: encodeURIComponent(ITEM_KEY),
        },
        headers: { "Idempotency-Key": "handler-admin-need" },
        body: JSON.stringify({ qtyNeeded: 25 }),
      }),
    );
    expect(admin.statusCode).toBe(200);
    const adminBody = JSON.parse(admin.body ?? "{}") as { qtyNeeded?: number };
    expect(adminBody.qtyNeeded).toBe(25);
  });

  it("enforces create bundle roles in the handler", async () => {
    const lead = await createBundleHandler(
      makeApiEvent({
        sub: "lead-1",
        groups: ["lead"],
        headers: { "Idempotency-Key": "handler-lead-bundle" },
        body: JSON.stringify({
          pointId: "point_1",
          itemType: "blanket",
          size: "adult",
          qty: 5,
        }),
      }),
    );
    expect(lead.statusCode).toBe(200);
    const leadBody = JSON.parse(lead.body ?? "{}") as {
      qty?: number;
      status?: string;
    };
    expect(leadBody).toMatchObject({ qty: 5, status: "AVAILABLE" });

    const volunteer = await createBundleHandler(
      makeApiEvent({
        sub: "vol-1",
        groups: ["volunteer"],
        headers: { "Idempotency-Key": "handler-volunteer-bundle" },
        body: JSON.stringify({
          pointId: "point_1",
          itemType: "blanket",
          size: "adult",
          qty: 5,
        }),
      }),
    );
    expect(volunteer.statusCode).toBe(403);
    const volunteerBody = JSON.parse(volunteer.body ?? "{}") as {
      code?: string;
    };
    expect(volunteerBody.code).toBe("FORBIDDEN");
    expect(await countRows(ctx, ctx.env.TABLE_BUNDLES)).toBe(1);
  });

  it("paginates the ledger and enforces the admin role", async () => {
    await seedNeed(ctx, { shelterId: "shelter_a", qtyNeeded: 10 });
    const created = await createBundle(
      {
        pointId: "point_1",
        itemType: "blanket",
        size: "adult",
        qty: 20,
        actor: "lead-1",
        idempotencyKey: "ledger-create",
      },
      ctx.options(NOW),
    );
    await confirmBundleCount(
      {
        bundleId: created.result.bundleId,
        qty: 20,
        actor: "lead-1",
        idempotencyKey: "ledger-confirm",
      },
      ctx.options(NOW + 1000),
    );
    await updateNeed(
      {
        shelterId: "shelter_a",
        itemKey: ITEM_KEY,
        qtyNeeded: 20,
        actor: "shelter_a",
        idempotencyKey: "ledger-update",
      },
      ctx.options(NOW + 2000),
    );

    const pageOne = await getLedgerHandler(
      makeApiEvent({
        sub: "admin-1",
        groups: ["admin"],
        queryStringParameters: { limit: "2" },
      }),
    );
    expect(pageOne.statusCode).toBe(200);
    const firstBody = JSON.parse(pageOne.body ?? "{}") as {
      events: { id: string; ts: number }[];
      nextCursor: string | null;
    };
    expect(firstBody.events).toHaveLength(2);
    expect(firstBody.nextCursor).not.toBeNull();

    const lead = await getLedgerHandler(
      makeApiEvent({
        sub: "lead-1",
        groups: ["lead"],
        queryStringParameters: { limit: "2" },
      }),
    );
    expect(lead.statusCode).toBe(403);

    const pageTwo = await getLedgerHandler(
      makeApiEvent({
        sub: "admin-1",
        groups: ["admin"],
        queryStringParameters: {
          limit: "2",
          cursor: firstBody.nextCursor ?? "",
        },
      }),
    );
    expect(pageTwo.statusCode).toBe(200);
    const secondBody = JSON.parse(pageTwo.body ?? "{}") as {
      events: { id: string; ts: number }[];
      nextCursor: string | null;
    };
    expect(secondBody.events).toHaveLength(1);
    expect(secondBody.nextCursor).toBeNull();

    const combined = [...firstBody.events, ...secondBody.events];
    expect(combined).toHaveLength(3);
    expect(new Set(combined.map((event) => event.id)).size).toBe(3);
    for (let index = 1; index < combined.length; index += 1) {
      const previous = combined[index - 1];
      const current = combined[index];
      if (previous === undefined || current === undefined) {
        throw new Error("Missing ledger event");
      }
      expect(previous.ts).toBeGreaterThanOrEqual(current.ts);
    }

    await expect(
      getLedger({ cursor: "%%%" }, ctx.options()),
    ).rejects.toBeInstanceOf(DomainValidationError);
  });

  it("filters needs by shelter", async () => {
    await seedNeed(ctx, { shelterId: "shelter_a", qtyNeeded: 10 });
    await seedNeed(ctx, { shelterId: "shelter_b", qtyNeeded: 20 });
    const shelterA = await listNeeds({ shelterId: "shelter_a" }, ctx.options());
    expect(shelterA).toHaveLength(1);
    expect(shelterA[0]?.shelterId).toBe("shelter_a");
    const all = await listNeeds({}, ctx.options());
    expect(all).toHaveLength(2);
  });
});
