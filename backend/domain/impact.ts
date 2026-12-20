import { ScanCommand, GetCommand, PutCommand } from "@aws-sdk/lib-dynamodb";
import {
  BedrockRuntimeClient,
  ConverseCommand,
} from "@aws-sdk/client-bedrock-runtime";
import { z } from "zod";
import {
  AllocationSchema,
  EventSchema,
  type Allocation,
  type Event,
  type ImpactStats,
} from "../../shared/contract";
import type { AppEnv } from "../lib/env";
import { resolveContext, type DomainOptions } from "./context";

async function scanAllocations(
  ddb: NonNullable<DomainOptions["ddb"]>,
  env: AppEnv,
): Promise<Allocation[]> {
  const allocations: Allocation[] = [];
  let exclusiveStartKey: Record<string, unknown> | undefined;
  do {
    const response = await ddb.send(
      new ScanCommand({
        TableName: env.TABLE_ALLOCATIONS,
        ...(exclusiveStartKey !== undefined
          ? { ExclusiveStartKey: exclusiveStartKey }
          : {}),
      }),
    );
    for (const item of response.Items ?? []) {
      allocations.push(AllocationSchema.parse(item));
    }
    exclusiveStartKey = response.LastEvaluatedKey as
      | Record<string, unknown>
      | undefined;
  } while (exclusiveStartKey !== undefined);
  return allocations;
}

async function scanEvents(
  ddb: NonNullable<DomainOptions["ddb"]>,
  env: AppEnv,
): Promise<Event[]> {
  const events: Event[] = [];
  let exclusiveStartKey: Record<string, unknown> | undefined;
  do {
    const response = await ddb.send(
      new ScanCommand({
        TableName: env.TABLE_EVENTS,
        ...(exclusiveStartKey !== undefined
          ? { ExclusiveStartKey: exclusiveStartKey }
          : {}),
      }),
    );
    for (const item of response.Items ?? []) {
      events.push(EventSchema.parse(item));
    }
    exclusiveStartKey = response.LastEvaluatedKey as
      | Record<string, unknown>
      | undefined;
  } while (exclusiveStartKey !== undefined);
  return events;
}

const SummaryResponseSchema = z.string().min(1).max(600);

async function generateSummary(
  stats: {
    itemsDelivered: number;
    sheltersServed: number;
    conflictsPrevented: number;
    reroutesHandled: number;
    holdsExpired: number;
  },
  ddb: NonNullable<DomainOptions["ddb"]>,
  env: AppEnv,
): Promise<{ summary: string; summarySource: "bedrock" | "template" }> {
  const cacheKey = `impact_summary_${stats.itemsDelivered}_${stats.sheltersServed}_${stats.conflictsPrevented}_${stats.reroutesHandled}_${stats.holdsExpired}`;
  const nowSec = Math.floor(Date.now() / 1000);

  try {
    const cached = await ddb.send(
      new GetCommand({
        TableName: env.TABLE_IDEMPOTENCY,
        Key: { key: cacheKey },
      }),
    );
    if (cached.Item && typeof cached.Item.ttl === "number" && cached.Item.ttl > nowSec) {
      if (typeof cached.Item.summary === "string" && typeof cached.Item.summarySource === "string") {
        return {
          summary: cached.Item.summary,
          summarySource: cached.Item.summarySource as "bedrock" | "template",
        };
      }
    }
  } catch {
    // Cache read failure is non-fatal
  }

  const templateSummary = `Blanket Run has successfully delivered ${stats.itemsDelivered} items across ${stats.sheltersServed} shelters. During operations, ${stats.conflictsPrevented} stock conflicts were safely prevented and ${stats.reroutesHandled} mid-route reroutes were executed. Additionally, ${stats.holdsExpired} expired holds were automatically released to maintain inventory accuracy.`;

  const parserMode = process.env.PARSER_MODE?.trim() || "rules";
  let summary = templateSummary;
  let summarySource: "bedrock" | "template" = "template";

  if (parserMode === "auto" || parserMode === "bedrock") {
    try {
      const region = process.env.BEDROCK_REGION || process.env.AWS_REGION || "ap-south-1";
      const modelId = process.env.BEDROCK_MODEL_ID || "apac.amazon.nova-micro-v1:0";
      const client = new BedrockRuntimeClient({ region });
      const prompt = `Metrics: itemsDelivered=${stats.itemsDelivered}, sheltersServed=${stats.sheltersServed}, conflictsPrevented=${stats.conflictsPrevented}, reroutesHandled=${stats.reroutesHandled}, holdsExpired=${stats.holdsExpired}. Write a 3-sentence plain-language impact summary paragraph using only these numbers without inventing any new metrics.`;

      const command = new ConverseCommand({
        modelId,
        system: [{ text: "You write concise 3-sentence plain-language impact summaries for humanitarian relief operations. Never invent numbers; only use the exact numbers provided. Maximum 600 characters." }],
        messages: [{ role: "user", content: [{ text: prompt }] }],
        inferenceConfig: { maxTokens: 300, temperature: 0 },
      });

      const response = await client.send(command);
      const content = (response as any).output?.message?.content ?? (response as any).message?.content ?? [];
      let text = "";
      for (const block of content) {
        if (block.text) {
          text += block.text;
        }
      }
      const parsed = SummaryResponseSchema.safeParse(text.trim());
      if (parsed.success) {
        summary = parsed.data;
        summarySource = "bedrock";
      }
    } catch {
      // Fallback to template on Bedrock error
    }
  }

  try {
    await ddb.send(
      new PutCommand({
        TableName: env.TABLE_IDEMPOTENCY,
        Item: {
          key: cacheKey,
          summary,
          summarySource,
          ttl: nowSec + 600, // 10 minutes cache
          createdAt: Date.now(),
        },
      }),
    );
  } catch {
    // Cache write failure is non-fatal
  }

  return { summary, summarySource };
}

export async function getImpactStats(
  options?: DomainOptions,
): Promise<ImpactStats> {
  const { ddb, env } = resolveContext(options);
  const [allocations, events] = await Promise.all([
    scanAllocations(ddb, env),
    scanEvents(ddb, env),
  ]);

  let itemsDelivered = 0;
  const sheltersServed = new Set<string>();
  for (const allocation of allocations) {
    if (allocation.status !== "DELIVERED") {
      continue;
    }
    itemsDelivered += allocation.qty;
    if (allocation.qty > 0) {
      sheltersServed.add(allocation.shelterId);
    }
  }

  let conflictsPrevented = 0;
  let reroutesHandled = 0;
  let holdsExpired = 0;
  for (const event of events) {
    if (event.type === "CONFLICT_PREVENTED") {
      conflictsPrevented += 1;
    } else if (event.type === "REROUTE_EXECUTED") {
      reroutesHandled += 1;
    } else if (event.type === "HOLD_EXPIRED") {
      holdsExpired += 1;
    }
  }

  const { summary, summarySource } = await generateSummary(
    {
      itemsDelivered,
      sheltersServed: sheltersServed.size,
      conflictsPrevented,
      reroutesHandled,
      holdsExpired,
    },
    ddb,
    env,
  );

  return {
    itemsDelivered,
    sheltersServed: sheltersServed.size,
    conflictsPrevented,
    reroutesHandled,
    holdsExpired,
    summary,
    summarySource,
  };
}
