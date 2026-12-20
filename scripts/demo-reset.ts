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
import {
  CognitoIdentityProviderClient,
  AdminCreateUserCommand,
  AdminSetUserPasswordCommand,
  AdminAddUserToGroupCommand,
  UsernameExistsException,
} from "@aws-sdk/client-cognito-identity-provider";
import { loadFixtures } from "../shared/fixtures";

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
  readonly auth?: {
    readonly user_pool_id?: string;
  };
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

function readOutputs(): AmplifyOutputsLike {
  for (const file of OUTPUT_FILE_CANDIDATES) {
    if (!fs.existsSync(file)) {
      continue;
    }
    try {
      return JSON.parse(fs.readFileSync(file, "utf8")) as AmplifyOutputsLike;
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
  const outputs = readOutputs();
  const fromOutputs = outputs.custom?.blanketRun?.tables ?? {};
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

const DEMO_USERS = [
  { email: "priya.volunteer@example.com", group: "volunteer" },
  { email: "arjun.volunteer@example.com", group: "volunteer" },
  { email: "shelter.coord@example.com", group: "shelter" },
  { email: "lead.ops@example.com", group: "lead" },
  { email: "admin.ops@example.com", group: "admin" },
] as const;

async function setupCognitoUsers(userPoolId: string, password: string): Promise<void> {
  const region = process.env.AWS_REGION ?? "ap-south-1";
  const client = new CognitoIdentityProviderClient({ region });
  try {
    for (const u of DEMO_USERS) {
      try {
        await client.send(
          new AdminCreateUserCommand({
            UserPoolId: userPoolId,
            Username: u.email,
            UserAttributes: [
              { Name: "email", Value: u.email },
              { Name: "email_verified", Value: "true" },
            ],
            MessageAction: "SUPPRESS",
          }),
        );
        console.log(`Created Cognito user: ${u.email}`);
      } catch (error) {
        if (error instanceof UsernameExistsException) {
          console.log(`Cognito user already exists: ${u.email}`);
        } else {
          throw error;
        }
      }

      await client.send(
        new AdminSetUserPasswordCommand({
          UserPoolId: userPoolId,
          Username: u.email,
          Password: password,
          Permanent: true,
        }),
      );

      try {
        await client.send(
          new AdminAddUserToGroupCommand({
            UserPoolId: userPoolId,
            Username: u.email,
            GroupName: u.group,
          }),
        );
      } catch {
        // Ignore if already in group
      }
      console.log(`Configured password and group (${u.group}) for ${u.email}`);
    }
  } finally {
    client.destroy();
  }
}

async function main(): Promise<void> {
  loadDotEnv();

  const demoPassword = process.env.DEMO_PASSWORD;
  if (!demoPassword || demoPassword.trim() === "") {
    throw new Error("DEMO_PASSWORD environment variable is required to run demo-reset.");
  }

  const outputs = readOutputs();
  const userPoolId = outputs.auth?.user_pool_id ?? process.env.USER_POOL_ID;
  if (!userPoolId) {
    throw new Error("User Pool ID not found in amplify_outputs.json or USER_POOL_ID environment variable.");
  }

  const fixtures = loadFixtures();
  // Ensure cold night active for 2 shelters
  let coldCount = 0;
  for (const loc of fixtures.locations) {
    if (loc.type === "SHELTER" && coldCount < 2) {
      (loc as { coldNight?: boolean }).coldNight = true;
      coldCount += 1;
    }
  }

  const tables = resolveTables(ALL_TABLES);

  const region = process.env.AWS_REGION ?? process.env.AWS_DEFAULT_REGION;
  if (region === undefined || region.trim() === "") {
    throw new Error("AWS_REGION must be set.");
  }
  const endpoint = process.env.DYNAMODB_ENDPOINT;
  const baseClient = new DynamoDBClient({
    region,
    ...(endpoint !== undefined && endpoint.trim() !== "" ? { endpoint } : {}),
  });
  const client = DynamoDBDocumentClient.from(baseClient, {
    marshallOptions: { removeUndefinedValues: true },
  });

  try {
    for (const key of ALL_TABLES) {
      await clearTable(
        client,
        requireTable(tables, key),
        TABLE_KEY_ATTRIBUTES[key],
        key,
      );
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

  console.log("Setting up demo Cognito users...");
  await setupCognitoUsers(userPoolId, demoPassword);

  console.log(`Demo reset complete successfully!`);
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
