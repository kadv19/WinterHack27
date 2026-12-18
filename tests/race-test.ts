import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import {
  DynamoDBDocumentClient,
  PutCommand,
  ScanCommand,
} from "@aws-sdk/lib-dynamodb";
import {
  AllocationSchema,
  BundleSchema,
  EventSchema,
  NeedSchema,
  OfferSchema,
  itemKey,
  type Bundle,
  type Need,
} from "../shared/contract";
import { DomainConflictError } from "../backend/domain/errors";
import {
  acceptOffer,
  createOffer,
} from "../backend/domain/offers";
import { getOffer } from "../backend/domain/reads";
import { loadEnv, type AppEnv } from "../backend/lib/env";
import setupLocalDynamo from "../backend/test/globalSetup";
import { createTestContext } from "../backend/test/harness";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, "..");
const REPORT_PATH = path.join(REPO_ROOT, "docs", "race-report.md");
const ITEM_KEY = itemKey("blanket", "adult");
const DAY_MS = 24 * 60 * 60 * 1000;

const COLORS = {
  reset: "\u001b[0m",
  bold: "\u001b[1m",
  red: "\u001b[31m",
  green: "\u001b[32m",
  yellow: "\u001b[33m",
  cyan: "\u001b[36m",
  gray: "\u001b[90m",
} as const;

type RaceTarget = "local" | "aws";

type TableKey =
  | "locations"
  | "bundles"
  | "needs"
  | "offers"
  | "allocations"
  | "decisions"
  | "events"
  | "idempotency"
  | "shelterStats";

interface RaceContext {
  readonly ddb: DynamoDBDocumentClient;
  readonly env: AppEnv;
  clear(): Promise<void>;
  cleanup(): Promise<void>;
}

interface CallResult<T> {
  readonly key: string;
  readonly status: "success" | "conflict" | "error";
  readonly value?: T;
  readonly error?: unknown;
}

interface ScenarioResult {
  readonly id: string;
  readonly title: string;
  readonly attempts: number;
  readonly successes: number;
  readonly conflicts: number;
  readonly unexpected: number;
  readonly expected: number;
  readonly offerCreates: number;
  readonly successfulOfferKeys: readonly string[];
  readonly failures: string[];
}

interface ScenarioOutcome {
  readonly result: ScenarioResult;
  readonly invariantFailures: readonly string[];
}

interface ScenarioDefinition {
  readonly id: string;
  readonly title: string;
  run(context: RaceContext, runId: string): Promise<ScenarioResult>;
}

const TABLE_ENV_KEYS: Record<TableKey, string> = {
  locations: "TABLE_LOCATIONS",
  bundles: "TABLE_BUNDLES",
  needs: "TABLE_NEEDS",
  offers: "TABLE_OFFERS",
  allocations: "TABLE_ALLOCATIONS",
  decisions: "TABLE_DECISIONS",
  events: "TABLE_EVENTS",
  idempotency: "TABLE_IDEMPOTENCY",
  shelterStats: "TABLE_SHELTER_STATS",
};

function paint(text: string, color: string): string {
  return `${color}${text}${COLORS.reset}`;
}

function stripAnsi(text: string): string {
  return text.replace(/\u001b\[[0-9;]*m/g, "");
}

function pad(text: string, width: number): string {
  return `${text}${" ".repeat(Math.max(0, width - stripAnsi(text).length))}`;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function resolveTarget(): RaceTarget {
  const raw = (process.env.RACE_TARGET ?? "local").trim().toLowerCase();
  if (raw === "local" || raw === "aws") {
    return raw;
  }
  throw new Error("RACE_TARGET must be 'local' or 'aws'");
}

function resolveShortHoldSeconds(): number {
  const raw = process.env.RACE_HOLD_SECONDS;
  const parsed = raw === undefined ? 1 : Number(raw);
  if (!Number.isFinite(parsed) || parsed < 1) {
    return 1;
  }
  return Math.max(1, Math.floor(parsed));
}

function createRunId(target: RaceTarget): string {
  return `race_${target}_${Date.now().toString(36)}_${randomBytes(3).toString("hex")}`;
}

function loadDotEnv(): void {
  const file = path.join(REPO_ROOT, ".env");
  try {
    const content = readFileSync(file, "utf8");
    for (const line of content.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (trimmed === "" || trimmed.startsWith("#")) {
        continue;
      }
      const match = /^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/.exec(
        trimmed,
      );
      if (!match) {
        continue;
      }
      const key = match[1];
      if (key === undefined || process.env[key] !== undefined) {
        continue;
      }
      let value = (match[2] ?? "").trim();
      if (
        value.length >= 2 &&
        ((value.startsWith('"') && value.endsWith('"')) ||
          (value.startsWith("'") && value.endsWith("'")))
      ) {
        value = value.slice(1, -1);
      } else {
        const comment = value.indexOf(" #");
        if (comment >= 0) {
          value = value.slice(0, comment).trim();
        }
      }
      process.env[key] = value;
    }
  } catch {
    return;
  }
}

async function readAmplifyTables(): Promise<
  Partial<Record<TableKey, string>>
> {
  const candidates = [
    path.join(REPO_ROOT, "amplify_outputs.json"),
    path.join(REPO_ROOT, "amplify", "amplify_outputs.json"),
  ];
  for (const file of candidates) {
    try {
      const content = await readFile(file, "utf8");
      const parsed = JSON.parse(content) as {
        custom?: {
          blanketRun?: {
            tables?: Partial<Record<TableKey, string>>;
          };
        };
      };
      return parsed.custom?.blanketRun?.tables ?? {};
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
        throw new Error(
          `Could not read ${file}: ${errorMessage(error)}`,
        );
      }
    }
  }
  return {};
}

async function resolveAwsTables(): Promise<Record<TableKey, string>> {
  const fromOutputs = await readAmplifyTables();
  const tables = {} as Record<TableKey, string>;
  const missing: string[] = [];
  for (const key of Object.keys(TABLE_ENV_KEYS) as TableKey[]) {
    const envKey = TABLE_ENV_KEYS[key];
    const value = process.env[envKey] ?? fromOutputs[key];
    if (value === undefined || value.trim() === "") {
      missing.push(`${key} (${envKey})`);
    } else {
      tables[key] = value;
    }
  }
  if (missing.length > 0) {
    throw new Error(
      `Missing table names for RACE_TARGET=aws: ${missing.join(", ")}. Deploy the sandbox to generate amplify_outputs.json or export the TABLE_* variables.`,
    );
  }
  return tables;
}

async function createLocalRaceContext(): Promise<RaceContext> {
  const teardown = await setupLocalDynamo();
  try {
    const context = await createTestContext("race");
    return {
      ddb: context.ddb,
      env: context.env,
      clear: () => context.clear(),
      cleanup: async () => {
        await context.destroy();
        if (teardown !== undefined) {
          await teardown();
        }
      },
    };
  } catch (error) {
    if (teardown !== undefined) {
      await teardown();
    }
    throw error;
  }
}

async function createAwsRaceContext(): Promise<RaceContext> {
  loadDotEnv();
  const tables = await resolveAwsTables();
  const source: NodeJS.ProcessEnv = {
    HOLD_SECONDS: process.env.HOLD_SECONDS ?? "120",
    TABLE_LOCATIONS: tables.locations,
    TABLE_BUNDLES: tables.bundles,
    TABLE_NEEDS: tables.needs,
    TABLE_OFFERS: tables.offers,
    TABLE_ALLOCATIONS: tables.allocations,
    TABLE_DECISIONS: tables.decisions,
    TABLE_EVENTS: tables.events,
    TABLE_IDEMPOTENCY: tables.idempotency,
    TABLE_SHELTER_STATS: tables.shelterStats,
  };
  if (process.env.AWS_REGION !== undefined) {
    source.AWS_REGION = process.env.AWS_REGION;
  }
  if (process.env.AWS_DEFAULT_REGION !== undefined) {
    source.AWS_DEFAULT_REGION = process.env.AWS_DEFAULT_REGION;
  }
  if (process.env.DYNAMODB_ENDPOINT !== undefined) {
    source.DYNAMODB_ENDPOINT = process.env.DYNAMODB_ENDPOINT;
  }
  const env = loadEnv(source);
  const region =
    env.AWS_REGION ?? env.AWS_DEFAULT_REGION ?? "us-east-1";
  const baseClient = new DynamoDBClient({
    region,
    ...(env.DYNAMODB_ENDPOINT !== undefined
      ? { endpoint: env.DYNAMODB_ENDPOINT }
      : {}),
  });
  const ddb = DynamoDBDocumentClient.from(baseClient, {
    marshallOptions: { removeUndefinedValues: true },
  });
  return {
    ddb,
    env,
    clear: async () => undefined,
    cleanup: async () => {
      baseClient.destroy();
    },
  };
}

async function createRaceContext(target: RaceTarget): Promise<RaceContext> {
  return target === "local"
    ? createLocalRaceContext()
    : createAwsRaceContext();
}

function makeBundle(bundleId: string, qty: number, now: number): Bundle {
  return {
    bundleId,
    pointId: `${bundleId}_point`,
    itemType: "blanket",
    size: "adult",
    qty,
    status: "AVAILABLE",
    lastConfirmedAt: now,
    createdAt: now,
    simulated: true,
  };
}

function makeNeed(
  shelterId: string,
  qtyNeeded: number,
  now: number,
): Need {
  return {
    shelterId,
    itemKey: ITEM_KEY,
    qtyNeeded,
    qtyAllocated: 0,
    qtyDelivered: 0,
    deadline: now + DAY_MS,
    updatedAt: now,
    simulated: true,
  };
}

async function seedBundle(
  context: RaceContext,
  bundle: Bundle,
): Promise<void> {
  await context.ddb.send(
    new PutCommand({
      TableName: context.env.TABLE_BUNDLES,
      Item: bundle,
    }),
  );
}

async function seedNeed(context: RaceContext, need: Need): Promise<void> {
  await context.ddb.send(
    new PutCommand({
      TableName: context.env.TABLE_NEEDS,
      Item: need,
    }),
  );
}

async function runConcurrent<T>(
  calls: readonly {
    readonly key: string;
    readonly run: () => Promise<T>;
  }[],
): Promise<CallResult<T>[]> {
  const settled = await Promise.allSettled(calls.map((call) => call.run()));
  return settled.map((outcome, index): CallResult<T> => {
    const key = calls[index]?.key ?? "";
    if (outcome.status === "fulfilled") {
      return { key, status: "success", value: outcome.value };
    }
    if (outcome.reason instanceof DomainConflictError) {
      return { key, status: "conflict", error: outcome.reason };
    }
    return { key, status: "error", error: outcome.reason };
  });
}

function summarize(
  id: string,
  title: string,
  expected: number,
  results: readonly CallResult<unknown>[],
  offerCreates: number,
  successfulOfferKeys: readonly string[],
): ScenarioResult {
  const successes = results.filter(
    (result) => result.status === "success",
  ).length;
  const conflicts = results.filter(
    (result) => result.status === "conflict",
  ).length;
  const unexpectedResults = results.filter(
    (result) => result.status === "error",
  );
  return {
    id,
    title,
    attempts: results.length,
    successes,
    conflicts,
    unexpected: unexpectedResults.length,
    expected,
    offerCreates,
    successfulOfferKeys,
    failures: unexpectedResults.map(
      (result) =>
        `Unexpected error for ${result.key}: ${errorMessage(result.error)}`,
    ),
  };
}

async function scanTable(
  context: RaceContext,
  tableName: string,
): Promise<Record<string, unknown>[]> {
  const items: Record<string, unknown>[] = [];
  let exclusiveStartKey: Record<string, unknown> | undefined;
  do {
    const response = await context.ddb.send(
      new ScanCommand({
        TableName: tableName,
        ...(exclusiveStartKey !== undefined
          ? { ExclusiveStartKey: exclusiveStartKey }
          : {}),
      }),
    );
    items.push(...(response.Items ?? []));
    exclusiveStartKey = response.LastEvaluatedKey as
      | Record<string, unknown>
      | undefined;
  } while (exclusiveStartKey !== undefined);
  return items;
}

function startsWithString(value: unknown, prefix: string): boolean {
  return typeof value === "string" && value.startsWith(prefix);
}

async function checkInvariants(
  context: RaceContext,
  runId: string,
  expectedOfferCreates: number,
  successfulOfferKeys: readonly string[],
): Promise<string[]> {
  const [rawBundles, rawNeeds, rawOffers, rawAllocations, rawEvents] =
    await Promise.all([
      scanTable(context, context.env.TABLE_BUNDLES),
      scanTable(context, context.env.TABLE_NEEDS),
      scanTable(context, context.env.TABLE_OFFERS),
      scanTable(context, context.env.TABLE_ALLOCATIONS),
      scanTable(context, context.env.TABLE_EVENTS),
    ]);

  const bundles = rawBundles
    .filter((item) => startsWithString(item.bundleId, runId))
    .map((item) => BundleSchema.parse(item));
  const needs = rawNeeds
    .filter((item) => startsWithString(item.shelterId, runId))
    .map((item) => NeedSchema.parse(item));
  const offers = rawOffers
    .filter(
      (item) =>
        startsWithString(item.bundleId, runId) ||
        startsWithString(item.shelterId, runId),
    )
    .map((item) => OfferSchema.parse(item));
  const allocations = rawAllocations
    .filter(
      (item) =>
        startsWithString(item.bundleId, runId) ||
        startsWithString(item.shelterId, runId),
    )
    .map((item) => AllocationSchema.parse(item));
  const events = rawEvents
    .filter((item) => startsWithString(item.idempotencyKey, runId))
    .map((item) => EventSchema.parse(item));

  const failures: string[] = [];
  const pendingOffers = offers.filter(
    (offer) => offer.status === "PENDING",
  );

  for (const need of needs) {
    const pendingQty = pendingOffers
      .filter(
        (offer) =>
          offer.shelterId === need.shelterId &&
          offer.itemKey === need.itemKey,
      )
      .reduce((sum, offer) => sum + offer.qty, 0);
    const allocationQty = allocations
      .filter(
        (allocation) =>
          allocation.shelterId === need.shelterId &&
          allocation.itemKey === need.itemKey,
      )
      .reduce((sum, allocation) => sum + allocation.qty, 0);
    if (need.qtyAllocated !== pendingQty + allocationQty) {
      failures.push(
        `Need ${need.shelterId}/${need.itemKey}: qtyAllocated=${need.qtyAllocated} but live offers + allocations=${pendingQty + allocationQty}`,
      );
    }
    if (need.qtyAllocated > need.qtyNeeded) {
      failures.push(
        `Need ${need.shelterId}/${need.itemKey}: qtyAllocated ${need.qtyAllocated} exceeds qtyNeeded ${need.qtyNeeded}`,
      );
    }
  }

  const bundleById = new Map(
    bundles.map((bundle) => [bundle.bundleId, bundle]),
  );
  const offerById = new Map(offers.map((offer) => [offer.offerId, offer]));
  const allocationById = new Map(
    allocations.map((allocation) => [
      allocation.allocationId,
      allocation,
    ]),
  );

  for (const bundle of bundles) {
    if (bundle.status === "HELD") {
      if (
        bundle.heldBy === undefined ||
        bundle.holdUntil === undefined ||
        bundle.offerId === undefined
      ) {
        failures.push(
          `Bundle ${bundle.bundleId}: HELD but missing heldBy/holdUntil/offerId`,
        );
        continue;
      }
      const offer = offerById.get(bundle.offerId);
      if (
        offer === undefined ||
        offer.status !== "PENDING" ||
        offer.bundleId !== bundle.bundleId ||
        offer.volunteerId !== bundle.heldBy
      ) {
        failures.push(
          `Bundle ${bundle.bundleId}: HELD state does not match offer ${bundle.offerId}`,
        );
      }
    } else if (bundle.status === "AVAILABLE") {
      if (
        bundle.heldBy !== undefined ||
        bundle.holdUntil !== undefined ||
        bundle.offerId !== undefined ||
        bundle.allocationId !== undefined
      ) {
        failures.push(
          `Bundle ${bundle.bundleId}: AVAILABLE but still has hold/allocation fields`,
        );
      }
    } else {
      if (bundle.allocationId === undefined) {
        failures.push(
          `Bundle ${bundle.bundleId}: ${bundle.status} but missing allocationId`,
        );
        continue;
      }
      const allocation = allocationById.get(bundle.allocationId);
      if (
        allocation === undefined ||
        allocation.bundleId !== bundle.bundleId ||
        allocation.status !== bundle.status
      ) {
        failures.push(
          `Bundle ${bundle.bundleId}: ${bundle.status} state does not match allocation ${bundle.allocationId}`,
        );
      }
    }
  }

  for (const offer of pendingOffers) {
    const bundle = bundleById.get(offer.bundleId);
    if (
      bundle === undefined ||
      bundle.status !== "HELD" ||
      bundle.offerId !== offer.offerId
    ) {
      failures.push(
        `Offer ${offer.offerId}: PENDING but bundle ${offer.bundleId} is not held by it`,
      );
    }
  }

  const liveOffersByBundle = new Map<string, number>();
  for (const offer of pendingOffers) {
    liveOffersByBundle.set(
      offer.bundleId,
      (liveOffersByBundle.get(offer.bundleId) ?? 0) + 1,
    );
  }
  for (const [bundleId, count] of liveOffersByBundle) {
    if (count > 1) {
      failures.push(
        `Bundle ${bundleId}: ${count} PENDING offers exist at once`,
      );
    }
  }

  const allocationsByBundle = new Map<string, number>();
  for (const allocation of allocations) {
    allocationsByBundle.set(
      allocation.bundleId,
      (allocationsByBundle.get(allocation.bundleId) ?? 0) + 1,
    );
  }
  for (const [bundleId, count] of allocationsByBundle) {
    if (count > 1) {
      failures.push(
        `Bundle ${bundleId}: appears in ${count} allocations`,
      );
    }
  }

  const offerCreatedEvents = events.filter(
    (event) => event.type === "OFFER_CREATED",
  );
  if (offerCreatedEvents.length !== expectedOfferCreates) {
    failures.push(
      `Events: expected ${expectedOfferCreates} OFFER_CREATED but found ${offerCreatedEvents.length}`,
    );
  }
  for (const key of successfulOfferKeys) {
    const count = offerCreatedEvents.filter(
      (event) => event.idempotencyKey === key,
    ).length;
    if (count !== 1) {
      failures.push(
        `Events: successful create ${key} has ${count} OFFER_CREATED events`,
      );
    }
  }

  return failures;
}

async function runSameBundleScenario(
  context: RaceContext,
  runId: string,
): Promise<ScenarioResult> {
  const now = Date.now();
  const bundleId = `${runId}_bundle`;
  const shelterId = `${runId}_shelter`;
  await seedBundle(context, makeBundle(bundleId, 20, now));
  await seedNeed(context, makeNeed(shelterId, 20, now));

  const calls = Array.from({ length: 50 }, (_, index) => {
    const key = `${runId}_offer_${index}`;
    return {
      key,
      run: () =>
        createOffer(
          {
            bundleId,
            shelterId,
            volunteerId: `${runId}_vol_${index}`,
            qty: 20,
            score: 1,
            reason: "Race: same bundle",
            idempotencyKey: key,
          },
          { ddb: context.ddb, env: context.env, now },
        ),
    };
  });
  const results = await runConcurrent(calls);
  const successfulKeys = results
    .filter((result) => result.status === "success")
    .map((result) => result.key);
  return summarize(
    "s1",
    "Same bundle, 50 volunteers",
    1,
    results,
    successfulKeys.length,
    successfulKeys,
  );
}

async function runOverAllocationScenario(
  context: RaceContext,
  runId: string,
): Promise<ScenarioResult> {
  const now = Date.now();
  const shelterId = `${runId}_shelter`;
  const calls: {
    key: string;
    run: () => ReturnType<typeof createOffer>;
  }[] = [];
  for (let index = 0; index < 20; index += 1) {
    const bundleId = `${runId}_bundle_${index}`;
    await seedBundle(context, makeBundle(bundleId, 100, now));
    const key = `${runId}_offer_${index}`;
    calls.push({
      key,
      run: () =>
        createOffer(
          {
            bundleId,
            shelterId,
            volunteerId: `${runId}_vol_${index}`,
            qty: 5,
            score: 1,
            reason: "Race: over-allocation",
            idempotencyKey: key,
          },
          { ddb: context.ddb, env: context.env, now },
        ),
    });
  }
  await seedNeed(context, makeNeed(shelterId, 30, now));

  const results = await runConcurrent(calls);
  const successfulKeys = results
    .filter((result) => result.status === "success")
    .map((result) => result.key);
  return summarize(
    "s2",
    "Over-allocation, 20 x qty 5 vs need 30",
    6,
    results,
    successfulKeys.length,
    successfulKeys,
  );
}

async function runAcceptRaceScenario(
  context: RaceContext,
  runId: string,
): Promise<ScenarioResult> {
  const now = Date.now();
  const bundleId = `${runId}_bundle`;
  const shelterId = `${runId}_shelter`;
  const volunteerId = `${runId}_vol`;
  const offerKey = `${runId}_offer`;
  await seedBundle(context, makeBundle(bundleId, 20, now));
  await seedNeed(context, makeNeed(shelterId, 20, now));
  const created = await createOffer(
    {
      bundleId,
      shelterId,
      volunteerId,
      qty: 20,
      score: 1,
      reason: "Race: accept",
      idempotencyKey: offerKey,
    },
    { ddb: context.ddb, env: context.env, now },
  );

  const sameKey = `${runId}_accept_same`;
  const sameKeyCalls = Array.from({ length: 10 }, () => ({
    key: sameKey,
    run: () =>
      acceptOffer(
        {
          offerId: created.result.offerId,
          volunteerId,
          idempotencyKey: sameKey,
        },
        { ddb: context.ddb, env: context.env, now: Date.now() },
      ),
  }));
  const sameKeyResults = await runConcurrent(sameKeyCalls);
  const allocationIds = new Set(
    sameKeyResults
      .filter((result) => result.status === "success")
      .map((result) => result.value?.result.allocationId)
      .filter((value): value is string => value !== undefined),
  );

  const differentKeyCalls = Array.from({ length: 10 }, (_, index) => {
    const key = `${runId}_accept_diff_${index}`;
    return {
      key,
      run: () =>
        acceptOffer(
          {
            offerId: created.result.offerId,
            volunteerId,
            idempotencyKey: key,
          },
          { ddb: context.ddb, env: context.env, now: Date.now() },
        ),
    };
  });
  const differentKeyResults = await runConcurrent(differentKeyCalls);
  const results = [...sameKeyResults, ...differentKeyResults];
  const result = summarize(
    "s3",
    "Accept race, 10 same key + 10 different keys",
    10,
    results,
    1,
    [offerKey],
  );
  if (allocationIds.size !== 1) {
    result.failures.push(
      `Expected exactly one allocationId from same-key accepts, saw ${allocationIds.size}`,
    );
  }
  return result;
}

async function runHoldExpiryScenario(
  context: RaceContext,
  runId: string,
): Promise<ScenarioResult> {
  const shortHoldSeconds = resolveShortHoldSeconds();
  const firstNow = Date.now();
  const bundleId = `${runId}_bundle`;
  const shelterId = `${runId}_shelter`;
  const firstVolunteer = `${runId}_vol_a`;
  const secondVolunteer = `${runId}_vol_b`;
  const firstKey = `${runId}_offer_a`;
  const secondKey = `${runId}_offer_b`;
  await seedBundle(context, makeBundle(bundleId, 20, firstNow));
  await seedNeed(context, makeNeed(shelterId, 20, firstNow));

  const first = await createOffer(
    {
      bundleId,
      shelterId,
      volunteerId: firstVolunteer,
      qty: 20,
      score: 1,
      reason: "Race: hold expiry first",
      idempotencyKey: firstKey,
    },
    {
      ddb: context.ddb,
      env: { ...context.env, HOLD_SECONDS: shortHoldSeconds },
      now: firstNow,
    },
  );
  await sleep(shortHoldSeconds * 1000 + 150);

  const second = await createOffer(
    {
      bundleId,
      shelterId,
      volunteerId: secondVolunteer,
      qty: 20,
      score: 1,
      reason: "Race: hold expiry retake",
      idempotencyKey: secondKey,
    },
    { ddb: context.ddb, env: context.env, now: Date.now() },
  );

  const acceptCalls = [
    {
      key: `${runId}_accept_b`,
      run: () =>
        acceptOffer(
          {
            offerId: second.result.offerId,
            volunteerId: secondVolunteer,
            idempotencyKey: `${runId}_accept_b`,
          },
          { ddb: context.ddb, env: context.env, now: Date.now() },
        ),
    },
    {
      key: `${runId}_accept_a`,
      run: () =>
        acceptOffer(
          {
            offerId: first.result.offerId,
            volunteerId: firstVolunteer,
            idempotencyKey: `${runId}_accept_a`,
          },
          { ddb: context.ddb, env: context.env, now: Date.now() },
        ),
    },
  ];
  const acceptResults = await runConcurrent(acceptCalls);
  const createResults: CallResult<unknown>[] = [
    { key: firstKey, status: "success", value: first },
    { key: secondKey, status: "success", value: second },
  ];
  const result = summarize(
    "s4",
    `Hold expiry, retake after ${shortHoldSeconds}s`,
    3,
    [...createResults, ...acceptResults],
    2,
    [firstKey, secondKey],
  );
  const oldOffer = await getOffer(
    context.ddb,
    context.env,
    first.result.offerId,
  );
  if (oldOffer?.status !== "EXPIRED") {
    result.failures.push(
      `Expected first offer to be EXPIRED, saw ${oldOffer?.status ?? "missing"}`,
    );
  }
  return result;
}

const SCENARIOS: readonly ScenarioDefinition[] = [
  {
    id: "s1",
    title: "Same bundle, 50 volunteers",
    run: runSameBundleScenario,
  },
  {
    id: "s2",
    title: "Over-allocation, 20 x qty 5 vs need 30",
    run: runOverAllocationScenario,
  },
  {
    id: "s3",
    title: "Accept race, 10 same key + 10 different keys",
    run: runAcceptRaceScenario,
  },
  {
    id: "s4",
    title: "Hold expiry and retake",
    run: runHoldExpiryScenario,
  },
];

function scenarioPassed(outcome: ScenarioOutcome): boolean {
  return (
    outcome.result.successes === outcome.result.expected &&
    outcome.result.unexpected === 0 &&
    outcome.result.failures.length === 0 &&
    outcome.invariantFailures.length === 0
  );
}

function printTable(outcomes: readonly ScenarioOutcome[]): void {
  const headers = [
    "Scenario",
    "Attempts",
    "Successes",
    "Conflicts",
    "Expected",
    "Result",
  ];
  const rows = outcomes.map((outcome) => {
    const result = outcome.result;
    const passed = scenarioPassed(outcome);
    return [
      result.title,
      String(result.attempts),
      String(result.successes),
      String(result.conflicts),
      String(result.expected),
      passed
        ? paint("PASS", COLORS.green)
        : paint("FAIL", COLORS.red),
    ];
  });
  const widths = headers.map((header, index) =>
    Math.max(
      stripAnsi(header).length,
      ...rows.map((row) => stripAnsi(row[index] ?? "").length),
    ),
  );
  const border = `+${widths
    .map((width) => "-".repeat(width + 2))
    .join("+")}+`;
  console.log(border);
  console.log(
    `| ${headers
      .map((header, index) => pad(header, widths[index] ?? header.length))
      .join(" | ")} |`,
  );
  console.log(border);
  for (const row of rows) {
    console.log(
      `| ${row
        .map((cell, index) => pad(cell, widths[index] ?? cell.length))
        .join(" | ")} |`,
    );
  }
  console.log(border);
}

function printOutcomeDetails(outcomes: readonly ScenarioOutcome[]): void {
  for (const outcome of outcomes) {
    const result = outcome.result;
    if (scenarioPassed(outcome)) {
      continue;
    }
    console.log(
      paint(`\n${result.title}`, COLORS.yellow),
    );
    for (const failure of result.failures) {
      console.log(paint(`  - ${failure}`, COLORS.red));
    }
    for (const failure of outcome.invariantFailures) {
      console.log(paint(`  - invariant: ${failure}`, COLORS.red));
    }
  }
}

async function writeReport(input: {
  readonly target: RaceTarget;
  readonly runId: string;
  readonly startedAt: number;
  readonly durationMs: number;
  readonly outcomes: readonly ScenarioOutcome[];
}): Promise<void> {
  const allPassed = input.outcomes.every(scenarioPassed);
  const invariantsHold = input.outcomes.every(
    (outcome) => outcome.invariantFailures.length === 0,
  );
  const lines = [
    "# Stock Race Report",
    "",
    `- Target: \`${input.target}\``,
    `- Run ID: \`${input.runId}\``,
    `- Started: ${new Date(input.startedAt).toISOString()}`,
    `- Duration: ${(input.durationMs / 1000).toFixed(2)}s`,
    `- Result: **${allPassed ? "PASS" : "FAIL"}**`,
    `- Invariants: **${invariantsHold ? "HOLD" : "VIOLATED"}**`,
    "",
    "| Scenario | Attempts | Successes | Conflicts | Expected | Result |",
    "| --- | ---: | ---: | ---: | ---: | --- |",
  ];
  for (const outcome of input.outcomes) {
    const result = outcome.result;
    lines.push(
      `| ${result.title} | ${result.attempts} | ${result.successes} | ${result.conflicts} | ${result.expected} | ${scenarioPassed(outcome) ? "PASS" : "FAIL"} |`,
    );
  }
  const failures: string[] = [];
  for (const outcome of input.outcomes) {
    for (const failure of outcome.result.failures) {
      failures.push(`${outcome.result.title}: ${failure}`);
    }
    for (const failure of outcome.invariantFailures) {
      failures.push(`${outcome.result.title} invariant: ${failure}`);
    }
  }
  if (failures.length > 0) {
    lines.push("", "## Failures", "");
    for (const failure of failures) {
      lines.push(`- ${failure}`);
    }
  } else {
    lines.push(
      "",
      "## Invariants",
      "",
      "- Exactly the expected number of offers succeeded.",
      "- Bundle status, heldBy, offerId, and allocationId are consistent.",
      "- Each need's qtyAllocated equals the sum of live offers and allocations.",
      "- No bundle appears in two allocations.",
      "- Every successful offer has exactly one OFFER_CREATED event.",
    );
  }
  await mkdir(path.dirname(REPORT_PATH), { recursive: true });
  await writeFile(REPORT_PATH, `${lines.join("\n")}\n`, "utf8");
}

async function main(): Promise<void> {
  const target = resolveTarget();
  const startedAt = Date.now();
  const runId = createRunId(target);
  const context = await createRaceContext(target);
  const outcomes: ScenarioOutcome[] = [];

  console.log(
    paint(
      `\nSTOCK RACE TEST  target=${target}  run=${runId}\n`,
      `${COLORS.bold}${COLORS.cyan}`,
    ),
  );

  try {
    for (const scenario of SCENARIOS) {
      const scenarioRunId = `${runId}_${scenario.id}`;
      try {
        await context.clear();
        const result = await scenario.run(context, scenarioRunId);
        const invariantFailures = await checkInvariants(
          context,
          scenarioRunId,
          result.offerCreates,
          result.successfulOfferKeys,
        );
        outcomes.push({ result, invariantFailures });
      } catch (error) {
        outcomes.push({
          result: {
            id: scenario.id,
            title: scenario.title,
            attempts: 0,
            successes: 0,
            conflicts: 0,
            unexpected: 1,
            expected: 0,
            offerCreates: 0,
            successfulOfferKeys: [],
            failures: [`Scenario crashed: ${errorMessage(error)}`],
          },
          invariantFailures: [],
        });
      }
    }
  } finally {
    await context.cleanup();
  }

  const durationMs = Date.now() - startedAt;
  printTable(outcomes);
  printOutcomeDetails(outcomes);

  const allPassed = outcomes.every(scenarioPassed);
  const invariantsHold = outcomes.every(
    (outcome) => outcome.invariantFailures.length === 0,
  );
  console.log(
    paint(
      `\nTotal runtime: ${(durationMs / 1000).toFixed(2)}s`,
      COLORS.gray,
    ),
  );
  console.log(
    invariantsHold
      ? paint("STOCK INVARIANTS: HOLD", `${COLORS.bold}${COLORS.green}`)
      : paint("STOCK INVARIANTS: VIOLATED", `${COLORS.bold}${COLORS.red}`),
  );

  await writeReport({ target, runId, startedAt, durationMs, outcomes });

  if (!allPassed || !invariantsHold) {
    process.exitCode = 1;
  }
}

void main().catch((error: unknown) => {
  console.error(
    paint(`Race test failed: ${errorMessage(error)}`, COLORS.red),
  );
  process.exitCode = 1;
});
