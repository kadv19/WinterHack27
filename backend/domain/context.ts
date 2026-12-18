import type { DynamoDBDocumentClient } from "@aws-sdk/lib-dynamodb";
import { getDdb } from "../lib/ddb";
import { getEnv, type AppEnv } from "../lib/env";

export interface DomainOptions {
  readonly ddb?: DynamoDBDocumentClient;
  readonly env?: AppEnv;
  readonly now?: number;
}

export interface ResolvedDomainContext {
  readonly ddb: DynamoDBDocumentClient;
  readonly env: AppEnv;
  readonly now: number;
}

export function resolveContext(
  options: DomainOptions = {},
): ResolvedDomainContext {
  return {
    ddb: options.ddb ?? getDdb(),
    env: options.env ?? getEnv(),
    now: options.now ?? Date.now(),
  };
}
