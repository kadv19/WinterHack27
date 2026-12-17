import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import {
  BatchWriteCommand,
  DynamoDBDocumentClient,
  type BatchWriteWriteRequest,
  type NativeAttributeValue,
} from "@aws-sdk/lib-dynamodb";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, "..");

type SeedTable = "locations" | "bundles" | "needs" | "shelterStats";

const TABLE_ENV_KEYS: Record<SeedTable, string> = {
  locations: "TABLE_LOCATIONS",
  bundles: "TABLE_BUNDLES",
  needs: "TABLE_NEEDS",
  shelterStats: "TABLE_SHELTER_STATS",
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

function resolveTables(): Record<SeedTable, string> {
  const fromOutputs = readTablesFromOutputs();
  const tables = {} as Record<SeedTable, string>;
  const missing: string[] = [];

  for (const key of Object.keys(TABLE_ENV_KEYS) as SeedTable[]) {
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
      `Missing table names: ${missing.join(", ")}. Run the sandbox once to generate amplify_outputs.json, or export the TABLE_* environment variables.`,
    );
  }
  return tables;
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
    let pending: Record<string, BatchWriteWriteRequest[]> = {
      [tableName]: batch.map((item) => ({
        PutRequest: {
          Item: JSON.parse(JSON.stringify(item)) as Record<
            string,
            NativeAttributeValue
          >,
        },
      })),
    };

    let attempt = 0;
    while (Object.keys(pending).length > 0) {
      if (attempt >= 8) {
        throw new Error(
          `Failed to seed ${label} into ${tableName}: unprocessed items remained after ${attempt} attempts`,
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
    written += batch.length;
  }

  console.log(`Seeded ${written} ${label} -> ${tableName}`);
}

async function main(): Promise<void> {
  loadDotEnv();

  const { loadFixtures } = await import("../shared/fixtures");
  const fixtures = loadFixtures();
  const tables = resolveTables();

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
    await putItems(client, tables.locations, fixtures.locations, "locations");
    await putItems(client, tables.bundles, fixtures.bundles, "bundles");
    await putItems(client, tables.needs, fixtures.needs, "needs");
    await putItems(
      client,
      tables.shelterStats,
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
