import { randomBytes } from "node:crypto";
import {
  CreateTableCommand,
  DeleteTableCommand,
  DescribeTableCommand,
  DynamoDBClient,
  type AttributeDefinition,
  type GlobalSecondaryIndex,
  type KeySchemaElement,
} from "@aws-sdk/client-dynamodb";
import {
  BatchWriteCommand,
  DynamoDBDocumentClient,
  ScanCommand,
} from "@aws-sdk/lib-dynamodb";
import type { DomainOptions } from "../domain/context";
import { resetDdb } from "../lib/ddb";
import { loadEnv, resetEnvCache, type AppEnv } from "../lib/env";
import type { ApiEvent } from "../lib/http";

interface KeyDef {
  readonly name: string;
  readonly type: "S" | "N";
}

interface GsiDef {
  readonly name: string;
  readonly hash: KeyDef;
  readonly range?: KeyDef;
}

interface TableDef {
  readonly hash: KeyDef;
  readonly range?: KeyDef;
  readonly gsis?: readonly GsiDef[];
}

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

const TABLE_DEFS: Record<TableKey, TableDef> = {
  locations: { hash: { name: "id", type: "S" } },
  bundles: {
    hash: { name: "bundleId", type: "S" },
    gsis: [
      {
        name: "GSI1",
        hash: { name: "pointId", type: "S" },
        range: { name: "status", type: "S" },
      },
    ],
  },
  needs: {
    hash: { name: "shelterId", type: "S" },
    range: { name: "itemKey", type: "S" },
  },
  offers: {
    hash: { name: "offerId", type: "S" },
    gsis: [
      {
        name: "GSI1",
        hash: { name: "volunteerId", type: "S" },
        range: { name: "createdAt", type: "N" },
      },
    ],
  },
  allocations: {
    hash: { name: "allocationId", type: "S" },
    gsis: [
      {
        name: "GSI1",
        hash: { name: "shelterId", type: "S" },
        range: { name: "status", type: "S" },
      },
    ],
  },
  decisions: { hash: { name: "decisionId", type: "S" } },
  events: {
    hash: { name: "entityId", type: "S" },
    range: { name: "sk", type: "S" },
    gsis: [
      {
        name: "ledger",
        hash: { name: "ledgerPk", type: "S" },
        range: { name: "ts", type: "N" },
      },
    ],
  },
  idempotency: { hash: { name: "key", type: "S" } },
  shelterStats: {
    hash: { name: "shelterId", type: "S" },
    range: { name: "date", type: "S" },
  },
};

const TABLE_KEYS = Object.keys(TABLE_DEFS) as TableKey[];

export interface TestContext {
  readonly ddb: DynamoDBDocumentClient;
  readonly env: AppEnv;
  readonly endpoint: string;
  readonly tables: Record<TableKey, string>;
  clear(): Promise<void>;
  destroy(): Promise<void>;
  options(now?: number): DomainOptions;
}

export function configureProcessEnv(ctx: TestContext): void {
  process.env.AWS_REGION = "us-east-1";
  process.env.AWS_ACCESS_KEY_ID = "test";
  process.env.AWS_SECRET_ACCESS_KEY = "test";
  process.env.DYNAMODB_ENDPOINT = ctx.endpoint;
  process.env.HOLD_SECONDS = "120";
  process.env.TABLE_LOCATIONS = ctx.env.TABLE_LOCATIONS;
  process.env.TABLE_BUNDLES = ctx.env.TABLE_BUNDLES;
  process.env.TABLE_NEEDS = ctx.env.TABLE_NEEDS;
  process.env.TABLE_OFFERS = ctx.env.TABLE_OFFERS;
  process.env.TABLE_ALLOCATIONS = ctx.env.TABLE_ALLOCATIONS;
  process.env.TABLE_DECISIONS = ctx.env.TABLE_DECISIONS;
  process.env.TABLE_EVENTS = ctx.env.TABLE_EVENTS;
  process.env.TABLE_IDEMPOTENCY = ctx.env.TABLE_IDEMPOTENCY;
  process.env.TABLE_SHELTER_STATS = ctx.env.TABLE_SHELTER_STATS;
  resetEnvCache();
  resetDdb();
}

export function makeApiEvent(input: {
  readonly sub: string;
  readonly groups: readonly string[];
  readonly pathParameters?: Record<string, string>;
  readonly headers?: Record<string, string>;
  readonly queryStringParameters?: Record<string, string>;
  readonly body?: string;
}): ApiEvent {
  return {
    version: "2.0",
    routeKey: "$default",
    rawPath: "/",
    rawQueryString: "",
    headers: input.headers ?? {},
    ...(input.queryStringParameters !== undefined
      ? { queryStringParameters: input.queryStringParameters }
      : {}),
    ...(input.pathParameters !== undefined
      ? { pathParameters: input.pathParameters }
      : {}),
    requestContext: {
      accountId: "test",
      apiId: "test",
      domainName: "test",
      domainPrefix: "test",
      http: {
        method: "POST",
        path: "/",
        protocol: "HTTP/1.1",
        sourceIp: "127.0.0.1",
        userAgent: "vitest",
      },
      requestId: "test",
      routeKey: "$default",
      stage: "$default",
      time: "01/Jan/2026:00:00:00 +0000",
      timeEpoch: 0,
      authorizer: {
        jwt: {
          claims: {
            sub: input.sub,
            "cognito:groups": input.groups,
          },
          scopes: [],
        },
      },
    },
    ...(input.body !== undefined ? { body: input.body } : {}),
    isBase64Encoded: false,
  } as unknown as ApiEvent;
}

export function resolveTestEndpoint(): string {
  return (
    process.env.DYNAMODB_TEST_ENDPOINT ??
    `http://127.0.0.1:${process.env.DYNAMODB_TEST_PORT ?? "8000"}`
  );
}

function attributeDefinitionsFor(def: TableDef): AttributeDefinition[] {
  const definitions = new Map<string, AttributeDefinition>();
  const add = (key: KeyDef): void => {
    definitions.set(key.name, {
      AttributeName: key.name,
      AttributeType: key.type,
    });
  };
  add(def.hash);
  if (def.range !== undefined) {
    add(def.range);
  }
  for (const gsi of def.gsis ?? []) {
    add(gsi.hash);
    if (gsi.range !== undefined) {
      add(gsi.range);
    }
  }
  return [...definitions.values()];
}

function keySchemaFor(def: TableDef): KeySchemaElement[] {
  const schema: KeySchemaElement[] = [
    { AttributeName: def.hash.name, KeyType: "HASH" },
  ];
  if (def.range !== undefined) {
    schema.push({ AttributeName: def.range.name, KeyType: "RANGE" });
  }
  return schema;
}

function gsisFor(def: TableDef): GlobalSecondaryIndex[] | undefined {
  if (def.gsis === undefined) {
    return undefined;
  }
  return def.gsis.map((gsi) => {
    const keySchema: KeySchemaElement[] = [
      { AttributeName: gsi.hash.name, KeyType: "HASH" },
    ];
    if (gsi.range !== undefined) {
      keySchema.push({ AttributeName: gsi.range.name, KeyType: "RANGE" });
    }
    return {
      IndexName: gsi.name,
      KeySchema: keySchema,
      Projection: { ProjectionType: "ALL" },
    };
  });
}

async function waitForActive(
  client: DynamoDBClient,
  tableName: string,
): Promise<void> {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    const response = await client.send(
      new DescribeTableCommand({ TableName: tableName }),
    );
    if (response.Table?.TableStatus === "ACTIVE") {
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error(`Table ${tableName} did not become ACTIVE`);
}

function keyForItem(
  def: TableDef,
  item: Record<string, unknown>,
): Record<string, unknown> {
  const key: Record<string, unknown> = { [def.hash.name]: item[def.hash.name] };
  if (def.range !== undefined) {
    key[def.range.name] = item[def.range.name];
  }
  return key;
}

export async function createTestContext(suiteName: string): Promise<TestContext> {
  const endpoint = resolveTestEndpoint();
  const client = new DynamoDBClient({
    region: "us-east-1",
    endpoint,
    credentials: { accessKeyId: "test", secretAccessKey: "test" },
  });
  const ddb = DynamoDBDocumentClient.from(client, {
    marshallOptions: { removeUndefinedValues: true },
  });
  const suffix = randomBytes(4).toString("hex");
  const prefix = `br_${suiteName}_${suffix}`;
  const tables = {} as Record<TableKey, string>;
  for (const key of TABLE_KEYS) {
    tables[key] = `${prefix}_${key.toLowerCase()}`;
  }

  for (const key of TABLE_KEYS) {
    const def = TABLE_DEFS[key];
    const tableName = tables[key];
    await client.send(
      new CreateTableCommand({
        TableName: tableName,
        KeySchema: keySchemaFor(def),
        AttributeDefinitions: attributeDefinitionsFor(def),
        ...(gsisFor(def) !== undefined
          ? { GlobalSecondaryIndexes: gsisFor(def) }
          : {}),
        BillingMode: "PAY_PER_REQUEST",
      }),
    );
    await waitForActive(client, tableName);
  }

  const env = loadEnv({
    AWS_REGION: "us-east-1",
    TABLE_LOCATIONS: tables.locations,
    TABLE_BUNDLES: tables.bundles,
    TABLE_NEEDS: tables.needs,
    TABLE_OFFERS: tables.offers,
    TABLE_ALLOCATIONS: tables.allocations,
    TABLE_DECISIONS: tables.decisions,
    TABLE_EVENTS: tables.events,
    TABLE_IDEMPOTENCY: tables.idempotency,
    TABLE_SHELTER_STATS: tables.shelterStats,
    HOLD_SECONDS: "120",
  });

  const clear = async (): Promise<void> => {
    for (const key of TABLE_KEYS) {
      const def = TABLE_DEFS[key];
      const tableName = tables[key];
      let exclusiveStartKey: Record<string, unknown> | undefined;
      do {
        const scan = await ddb.send(
          new ScanCommand({
            TableName: tableName,
            ProjectionExpression: def.range
              ? "#h, #r"
              : "#h",
            ExpressionAttributeNames: {
              "#h": def.hash.name,
              ...(def.range !== undefined ? { "#r": def.range.name } : {}),
            },
            ...(exclusiveStartKey !== undefined
              ? { ExclusiveStartKey: exclusiveStartKey }
              : {}),
          }),
        );
        const items = scan.Items ?? [];
        for (let index = 0; index < items.length; index += 25) {
          let pending = items
            .slice(index, index + 25)
            .map((item) => ({
              DeleteRequest: {
                Key: keyForItem(def, item as Record<string, unknown>),
              },
            }));
          let attempts = 0;
          while (pending.length > 0 && attempts < 10) {
            const response = await ddb.send(
              new BatchWriteCommand({
                RequestItems: { [tableName]: pending },
              }),
            );
            pending =
              (response.UnprocessedItems?.[tableName] as
                | typeof pending
                | undefined) ?? [];
            attempts += 1;
          }
        }
        exclusiveStartKey = scan.LastEvaluatedKey as
          | Record<string, unknown>
          | undefined;
      } while (exclusiveStartKey !== undefined);
    }
  };

  const destroy = async (): Promise<void> => {
    for (const key of TABLE_KEYS) {
      try {
        await client.send(
          new DeleteTableCommand({ TableName: tables[key] }),
        );
      } catch {
        // table already gone
      }
    }
    client.destroy();
  };

  return {
    ddb,
    env,
    endpoint,
    tables,
    clear,
    destroy,
    options: (now?: number): DomainOptions => ({
      ddb,
      env,
      ...(now !== undefined ? { now } : {}),
    }),
  };
}
