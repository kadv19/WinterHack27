import { z } from "zod";
import { HOLD_SECONDS } from "../../shared/scoring-constants";

const optionalString = z.preprocess(
  (value) => (value === "" ? undefined : value),
  z.string().min(1).optional(),
);

const optionalUrl = z.preprocess(
  (value) => (value === "" ? undefined : value),
  z.string().url().optional(),
);

const requiredString = z.string().min(1);
const optionalArn = z.preprocess(
  (value) => (value === "" ? undefined : value),
  z.string().min(1).optional(),
);

export const baseEnvSchema = z.object({
  AWS_REGION: optionalString,
  AWS_DEFAULT_REGION: optionalString,
  DYNAMODB_ENDPOINT: optionalUrl,
  HOLD_SECONDS: z.coerce.number().int().positive().default(HOLD_SECONDS),
});

export const appEnvSchema = baseEnvSchema.extend({
  TABLE_LOCATIONS: requiredString,
  TABLE_BUNDLES: requiredString,
  TABLE_NEEDS: requiredString,
  TABLE_OFFERS: requiredString,
  TABLE_ALLOCATIONS: requiredString,
  TABLE_DECISIONS: requiredString,
  TABLE_EVENTS: requiredString,
  TABLE_IDEMPOTENCY: requiredString,
  TABLE_SHELTER_STATS: requiredString,
  OFFER_HOLD_STATE_MACHINE_ARN: optionalArn,
  REROUTE_STATE_MACHINE_ARN: optionalArn,
});

export type BaseEnv = z.infer<typeof baseEnvSchema>;
export type AppEnv = z.infer<typeof appEnvSchema>;
export type StateMachineArnKey =
  | "OFFER_HOLD_STATE_MACHINE_ARN"
  | "REROUTE_STATE_MACHINE_ARN";

function formatIssues(error: z.ZodError): string {
  return error.issues
    .map((issue) => {
      const path = issue.path.length > 0 ? issue.path.join(".") : "(root)";
      return `${path}: ${issue.message}`;
    })
    .join("; ");
}

export function loadBaseEnv(source: NodeJS.ProcessEnv = process.env): BaseEnv {
  const parsed = baseEnvSchema.safeParse(source);
  if (!parsed.success) {
    throw new Error(`Invalid environment: ${formatIssues(parsed.error)}`);
  }
  return parsed.data;
}

export function loadEnv(source: NodeJS.ProcessEnv = process.env): AppEnv {
  const parsed = appEnvSchema.safeParse(source);
  if (!parsed.success) {
    throw new Error(`Invalid environment: ${formatIssues(parsed.error)}`);
  }
  return parsed.data;
}

let baseEnvCache: BaseEnv | undefined;
let appEnvCache: AppEnv | undefined;

export function getBaseEnv(): BaseEnv {
  if (!baseEnvCache) {
    baseEnvCache = loadBaseEnv();
  }
  return baseEnvCache;
}

export function getEnv(): AppEnv {
  if (!appEnvCache) {
    appEnvCache = loadEnv();
  }
  return appEnvCache;
}

export function resetEnvCache(): void {
  baseEnvCache = undefined;
  appEnvCache = undefined;
}

export function requireStateMachineArn(
  env: AppEnv,
  key: StateMachineArnKey,
): string {
  const value = env[key];
  if (value === undefined) {
    throw new Error(`${key} is not set in this Lambda environment`);
  }
  return value;
}
