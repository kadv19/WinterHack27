import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import {
  BatchWriteCommand,
  DynamoDBDocumentClient,
  ScanCommand,
  type BatchWriteWriteRequest,
  type NativeAttributeValue,
} from "@aws-sdk/lib-dynamodb";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, "..");

type SeedTable =
  | "locations"
  | "bundles"
  | "needs"
  | "offers"
  | "allocations"
  | "decisions"
  | "events"
  | "idempotency"
  | "shelterStats";

const ALL_TABLES: readonly SeedTable[] = [
  "locations",
  "bundles",
  "needs",
  "offers",
  "allocations",
  "decisions",
  "events",
  "idempotency",
  "shelterStats",
];

const FIXTURE_TABLES: readonly SeedTable[] = [
  "locations",
  "bundles",
  "needs",
  "shelterStats",
];

const TABLE_ENV_KEYS: Record<SeedTable, string> = {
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

const TABLE_KEY_ATTRIBUTES: Record<SeedTable, readonly string[]> = {
  locations: ["id"],
  bundles: ["bundleId"],
  needs: ["shelterId", "itemKey"],
  offers: ["offerId"],
  allocations: ["allocationId"],
  decisions: ["decisionId"],
  events: ["entityId", "sk"],
  idempotency: ["key"],
  shelterStats: ["shelterId", "date"],
};

const OUTPUT_FILE_CANDIDATES = [
  path.join(REPO_ROOT, "amplify_outputs.json"),
  path.join(REPO_ROOT, "amplify", "amplify_outputs.json"),
];

interface AmplifyOutputsLike {
  readonly custom?: {
    readonly blanketRun?: {
      readonly tables?: Partial<Record<SeedTable, string>>;
    };
  };
}

function loadDotEnv(): void {
  const file = path.join(REPO_ROOT, ".env");
  if (!fs.existsSync(file)) {
    return;
  }
  const content = fs.readFileSync(file, "utf8");
  for (const line of content.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (trimmed === "" || trimmed.startsWith("#")) {
      continue;
    }
    const match = /^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/.exec(trimmed);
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
}

function readTablesFromOutputs(): Partial<Record<SeedTable, string>> {
  for (const file of OUTPUT_FILE_CANDIDATES) {
    if (!fs.existsSync(file)) {
      continue;
    }
    try {
      const parsed = JSON.parse(fs.readFileSync(file, "utf8")) as AmplifyOutputsLike;
      const tables = parsed.custom?.blanketRun?.tables;
      if (tables && typeof tables === "object") {
        return tables;
      }
    } catch (error) {
      throw new Error(
        `Could not parse ${file}: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }
  return {};
}

function resolveTables(
  required: readonly SeedTable[],
): Partial<Record<SeedTable, string>> {
  const fromOutputs = readTablesFromOutputs();
  const tables: Partial<Record<SeedTable, string>> = {};
  for (const key of ALL_TABLES) {
    const value = process.env[TABLE_ENV_KEYS[key]] ?? fromOutputs[key];
    if (value !== undefined && value.trim() !== "") {
      tables[key] = value;
    }
  }
  const missing = required
    .filter((key) => tables[key] === undefined)
    .map((key) => `${key} (${TABLE_ENV_KEYS[key]})`);
  if (missing.length > 0) {
    throw new Error(
      `Missing table names: ${missing.join(", ")}. Run the sandbox once to generate amplify_outputs.json, or export the TABLE_* environment variables.`,
    );
  }
  return tables;
}

function requireTable(
  tables: Partial<Record<SeedTable, string>>,
  key: SeedTable,
): string {
  const value = tables[key];
  if (value === undefined) {
    throw new Error(`Missing table name for ${key}`);
  }
  return value;
}

async function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function compactRequests(
  requests: Record<string, BatchWriteWriteRequest[]> | undefined,
): Record<string, BatchWriteWriteRequest[]> {
  const result: Record<string, BatchWriteWriteRequest[]> = {};
  if (!requests) {
    return result;
  }
  for (const [table, entries] of Object.entries(requests)) {
    if (entries.length > 0) {
      result[table] = entries;
    }
  }
  return result;
}

async function sendBatchWithRetry(
  client: DynamoDBDocumentClient,
  tableName: string,
  requests: readonly BatchWriteWriteRequest[],
  label: string,
): Promise<void> {
  let pending: Record<string, BatchWriteWriteRequest[]> = {
    [tableName]: [...requests],
  };
  let attempt = 0;
  while (Object.keys(pending).length > 0) {
    if (attempt >= 8) {
      throw new Error(
        `Failed to ${label} in ${tableName}: unprocessed items remained after ${attempt} attempts`,
      );
    }
    const response = await client.send(
      new BatchWriteCommand({ RequestItems: pending }),
    );
    pending = compactRequests(response.UnprocessedItems);
    if (Object.keys(pending).length > 0) {
      await sleep(50 * 2 ** attempt);
      attempt += 1;
    }
  }
}

async function putItems(
  client: DynamoDBDocumentClient,
  tableName: string,
  items: readonly object[],
  label: string,
): Promise<void> {
  const batchSize = 25;
  let written = 0;

  for (let start = 0; start < items.length; start += batchSize) {
    const batch = items.slice(start, start + batchSize);
    const requests: BatchWriteWriteRequest[] = batch.map((item) => ({
      PutRequest: {
        Item: JSON.parse(JSON.stringify(item)) as Record<
          string,
          NativeAttributeValue
        >,
      },
    }));
    await sendBatchWithRetry(client, tableName, requests, `seed ${label}`);
    written += batch.length;
  }

  console.log(`Seeded ${written} ${label} -> ${tableName}`);
}

async function clearTable(
  client: DynamoDBDocumentClient,
  tableName: string,
  keyAttributes: readonly string[],
  label: string,
): Promise<void> {
  let deleted = 0;
  let exclusiveStartKey: Record<string, unknown> | undefined;
  const names: Record<string, string> = {};
  keyAttributes.forEach((attribute, index) => {
    names[`#k${index}`] = attribute;
  });
  const projection = keyAttributes
    .map((_, index) => `#k${index}`)
    .join(", ");

  do {
    const scan = await client.send(
      new ScanCommand({
        TableName: tableName,
        ProjectionExpression: projection,
        ExpressionAttributeNames: names,
        ...(exclusiveStartKey !== undefined
          ? { ExclusiveStartKey: exclusiveStartKey }
          : {}),
      }),
    );
    const items = scan.Items ?? [];
    for (let start = 0; start < items.length; start += 25) {
      const batch = items.slice(start, start + 25);
      const requests: BatchWriteWriteRequest[] = batch.map((item) => {
        const key: Record<string, unknown> = {};
        for (const attribute of keyAttributes) {
          key[attribute] = item[attribute];
        }
        return { DeleteRequest: { Key: key } };
      });
      await sendBatchWithRetry(client, tableName, requests, `clear ${label}`);
      deleted += batch.length;
    }
    exclusiveStartKey = scan.LastEvaluatedKey as
      | Record<string, unknown>
      | undefined;
  } while (exclusiveStartKey !== undefined);

  console.log(`Cleared ${deleted} ${label} <- ${tableName}`);
}

async function main(): Promise<void> {
  loadDotEnv();

  const reset = process.argv.includes("--reset");
  const { loadFixtures } = await import("../shared/fixtures");
  const fixtures = loadFixtures();
  const tables = resolveTables(reset ? ALL_TABLES : FIXTURE_TABLES);

  const region = process.env.AWS_REGION ?? process.env.AWS_DEFAULT_REGION;
  if (region === undefined || region.trim() === "") {
    throw new Error(
      "AWS_REGION must be set (for DynamoDB Local set AWS_REGION=us-east-1 and DYNAMODB_ENDPOINT=http://localhost:8000).",
    );
  }
  const endpoint = process.env.DYNAMODB_ENDPOINT;
  const baseClient = new DynamoDBClient({
    region,
    ...(endpoint !== undefined && endpoint.trim() !== ""
      ? { endpoint }
      : {}),
  });
  const client = DynamoDBDocumentClient.from(baseClient, {
    marshallOptions: { removeUndefinedValues: true },
  });

  try {
    if (reset) {
      for (const key of ALL_TABLES) {
        await clearTable(
          client,
          requireTable(tables, key),
          TABLE_KEY_ATTRIBUTES[key],
          key,
        );
      }
    }
    await putItems(
      client,
      requireTable(tables, "locations"),
      fixtures.locations,
      "locations",
    );
    await putItems(
      client,
      requireTable(tables, "bundles"),
      fixtures.bundles,
      "bundles",
    );
    await putItems(
      client,
      requireTable(tables, "needs"),
      fixtures.needs,
      "needs",
    );
    await putItems(
      client,
      requireTable(tables, "shelterStats"),
      fixtures.shelterStats,
      "shelterStats",
    );
  } finally {
    baseClient.destroy();
  }

  console.log(
    `Seed complete (center ${fixtures.meta.centerLat}, ${fixtures.meta.centerLng}; generatedAt ${new Date(fixtures.meta.generatedAt).toISOString()})`,
  );
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
