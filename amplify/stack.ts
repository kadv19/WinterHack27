import { fileURLToPath } from "node:url";
import path from "node:path";
import { CfnOutput, Duration, RemovalPolicy, Stack, Token } from "aws-cdk-lib";
import * as apigwv2 from "aws-cdk-lib/aws-apigatewayv2";
import { HttpUserPoolAuthorizer } from "aws-cdk-lib/aws-apigatewayv2-authorizers";
import { HttpLambdaIntegration } from "aws-cdk-lib/aws-apigatewayv2-integrations";
import type { IUserPool, IUserPoolClient } from "aws-cdk-lib/aws-cognito";
import * as dynamodb from "aws-cdk-lib/aws-dynamodb";
import * as iam from "aws-cdk-lib/aws-iam";
import * as lambda from "aws-cdk-lib/aws-lambda";
import { DynamoEventSource } from "aws-cdk-lib/aws-lambda-event-sources";
import { NodejsFunction } from "aws-cdk-lib/aws-lambda-nodejs";
import * as s3 from "aws-cdk-lib/aws-s3";
import * as scheduler from "aws-cdk-lib/aws-scheduler";
import * as schedulerTargets from "aws-cdk-lib/aws-scheduler-targets";
import * as sfn from "aws-cdk-lib/aws-stepfunctions";
import * as tasks from "aws-cdk-lib/aws-stepfunctions-tasks";
import type { Construct } from "constructs";
import {
  API_ROUTES,
  IDEMPOTENCY_HEADER,
  type HttpMethod,
  type ParserMode,
  type RouteName,
} from "../shared/contract";
import {
  DECISION_TIMEOUT_SECONDS,
  HOLD_SECONDS as DEFAULT_HOLD_SECONDS,
} from "../shared/scoring-constants";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, "..");
const HANDLERS_DIR = path.join(REPO_ROOT, "backend", "handlers");
const AI_HANDLERS_DIR = path.join(REPO_ROOT, "ai", "parse-request");
const LOCK_FILE = path.join(REPO_ROOT, "package-lock.json");

const DEFAULT_WEB_ORIGIN = "http://localhost:5173";
const DEFAULT_TIMEZONE = "Asia/Kolkata";
const PARSE_REQUEST_TIMEOUT_SECONDS = 29;
const PARSE_REQUEST_MEMORY_MB = 512;
const INFERENCE_PROFILE_PREFIX =
  /^(?:us|eu|ap|ca|sa|me|af|global|us-gov|us-iso|us-isob|cn)\./;

const HTTP_METHOD_MAP: Record<HttpMethod, apigwv2.HttpMethod> = {
  GET: apigwv2.HttpMethod.GET,
  POST: apigwv2.HttpMethod.POST,
  PUT: apigwv2.HttpMethod.PUT,
  PATCH: apigwv2.HttpMethod.PATCH,
  DELETE: apigwv2.HttpMethod.DELETE,
};

export interface BlanketRunCoreProps {
  readonly userPool: IUserPool;
  readonly userPoolClient: IUserPoolClient;
  readonly webOrigin?: string;
  readonly holdSeconds?: number;
}

export interface BlanketRunTableNames {
  readonly locations: string;
  readonly bundles: string;
  readonly needs: string;
  readonly offers: string;
  readonly allocations: string;
  readonly decisions: string;
  readonly events: string;
  readonly idempotency: string;
  readonly shelterStats: string;
}

export interface BlanketRunCoreResources {
  readonly stack: Stack;
  readonly apiUrl: string;
  readonly tableNames: BlanketRunTableNames;
  readonly offerHoldStateMachine: sfn.StateMachine;
  readonly rerouteStateMachine: sfn.StateMachine;
  readonly routeHandlers: Record<RouteName, NodejsFunction>;
}

function resolveOrigins(raw: string | undefined): string[] {
  const origins = (raw ?? DEFAULT_WEB_ORIGIN)
    .split(",")
    .map((origin) => origin.trim())
    .filter((origin) => origin.length > 0);
  return origins.length > 0 ? origins : [DEFAULT_WEB_ORIGIN];
}

function resolveHoldSeconds(override: number | undefined): number {
  if (override !== undefined) {
    if (!Number.isInteger(override) || override <= 0) {
      throw new Error(`holdSeconds must be a positive integer, got ${override}`);
    }
    return override;
  }
  const raw = process.env.HOLD_SECONDS;
  if (raw === undefined || raw.trim() === "") {
    return DEFAULT_HOLD_SECONDS;
  }
  const parsed = Number(raw);
  if (!Number.isInteger(parsed) || parsed <= 0) {
    throw new Error(`HOLD_SECONDS must be a positive integer, got ${JSON.stringify(raw)}`);
  }
  return parsed;
}

function createTable(
  scope: Construct,
  id: string,
  partitionKey: string,
  sortKey: string | undefined,
  options: { readonly stream?: boolean; readonly ttlAttribute?: string } = {},
): dynamodb.Table {
  return new dynamodb.Table(scope, id, {
    partitionKey: { name: partitionKey, type: dynamodb.AttributeType.STRING },
    ...(sortKey !== undefined
      ? { sortKey: { name: sortKey, type: dynamodb.AttributeType.STRING } }
      : {}),
    billingMode: dynamodb.BillingMode.PAY_PER_REQUEST,
    removalPolicy: RemovalPolicy.DESTROY,
    ...(options.stream === true
      ? { stream: dynamodb.StreamViewType.NEW_AND_OLD_IMAGES }
      : {}),
    ...(options.ttlAttribute !== undefined
      ? { timeToLiveAttribute: options.ttlAttribute }
      : {}),
  });
}

function createFunction(
  scope: Construct,
  id: string,
  handlerFile: string,
  environment: Record<string, string>,
  timeoutSeconds = 10,
  memorySize = 256,
): NodejsFunction {
  const entry = path.isAbsolute(handlerFile)
    ? handlerFile
    : path.join(HANDLERS_DIR, handlerFile);
  return new NodejsFunction(scope, id, {
    entry,
    handler: "handler",
    runtime: lambda.Runtime.NODEJS_20_X,
    architecture: lambda.Architecture.ARM_64,
    timeout: Duration.seconds(timeoutSeconds),
    memorySize,
    environment,
    depsLockFilePath: LOCK_FILE,
    projectRoot: REPO_ROOT,
    bundling: {
      minify: true,
      sourceMap: true,
      target: "node20",
      bundleAwsSDK: true,
    },
  });
}

function readRequiredEnv(name: string): string {
  const value = process.env[name]?.trim();
  if (value === undefined || value.length === 0) {
    throw new Error(
      `${name} is required to synthesize BlanketRunCore (see .env.example).`,
    );
  }
  return value;
}

function resolveParserMode(): ParserMode {
  const raw = process.env.PARSER_MODE?.trim() || "rules";
  if (raw === "rules" || raw === "bedrock" || raw === "auto") return raw;
  throw new Error(
    `PARSER_MODE must be one of rules, bedrock, auto (got ${JSON.stringify(raw)}).`,
  );
}

function resolveTimeZone(): string {
  const timeZone = process.env.TIMEZONE?.trim() || DEFAULT_TIMEZONE;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone }).format(0);
  } catch {
    throw new Error(`TIMEZONE is not a valid IANA time zone: ${JSON.stringify(timeZone)}.`);
  }
  return timeZone;
}

function resolveRouteEntry(routeName: RouteName): string {
  return routeName === "parseRequest"
    ? path.join(AI_HANDLERS_DIR, "handler.ts")
    : `${routeName}.ts`;
}

function grantTableAccess(
  fn: lambda.IFunction,
  tables: {
    readonly read?: readonly dynamodb.ITable[];
    readonly readWrite?: readonly dynamodb.ITable[];
  },
): void {
  for (const table of tables.read ?? []) {
    table.grantReadData(fn);
  }
  for (const table of tables.readWrite ?? []) {
    table.grantReadWriteData(fn);
  }
}

function capitalize(value: string): string {
  return value.length === 0 ? value : `${value[0]?.toUpperCase() ?? ""}${value.slice(1)}`;
}

function isInferenceProfileReference(modelId: string): boolean {
  return (
    modelId.includes(":inference-profile/") ||
    modelId.includes(":application-inference-profile/") ||
    INFERENCE_PROFILE_PREFIX.test(modelId)
  );
}

function stripInferenceProfilePrefix(modelId: string): string {
  return modelId.replace(INFERENCE_PROFILE_PREFIX, "");
}

function grantParseRequestVoiceAccess(
  fn: lambda.IFunction,
  bucket: s3.IBucket,
): void {
  fn.addToRolePolicy(
    new iam.PolicyStatement({
      actions: ["transcribe:StartTranscriptionJob", "transcribe:GetTranscriptionJob"],
      resources: ["*"],
    }),
  );
  fn.addToRolePolicy(
    new iam.PolicyStatement({
      actions: ["s3:PutObject", "s3:GetObject", "s3:DeleteObject"],
      resources: [
        bucket.arnForObjects("voice/*"),
        bucket.arnForObjects("transcripts/*"),
      ],
    }),
  );
}

function grantParseRequestBedrockAccess(
  fn: lambda.IFunction,
  config: {
    readonly region: string;
    readonly modelId: string;
    readonly partition: string;
    readonly account: string;
  },
): void {
  const modelResources: string[] = [];
  if (config.modelId.startsWith("arn:")) {
    modelResources.push(config.modelId);
    const foundationModel = /:foundation-model\/(.+)$/.exec(config.modelId);
    if (foundationModel?.[1] !== undefined) {
      modelResources.push(
        `arn:${config.partition}:bedrock:*::foundation-model/${foundationModel[1]}`,
      );
    } else if (isInferenceProfileReference(config.modelId)) {
      modelResources.push(`arn:${config.partition}:bedrock:*::foundation-model/*`);
    }
  } else {
    const baseFoundationModelId = stripInferenceProfilePrefix(config.modelId);
    modelResources.push(
      `arn:${config.partition}:bedrock:${config.region}:${config.account}:inference-profile/${config.modelId}`,
      `arn:${config.partition}:bedrock:*::foundation-model/${baseFoundationModelId}`,
    );
  }

  fn.addToRolePolicy(
    new iam.PolicyStatement({
      actions: ["bedrock:InvokeModel"],
      resources: modelResources,
    }),
  );
}

export function createBlanketRunCore(
  scope: Stack,
  props: BlanketRunCoreProps,
): BlanketRunCoreResources {
  const holdSeconds = resolveHoldSeconds(props.holdSeconds);
  const origins = resolveOrigins(props.webOrigin ?? process.env.WEB_ORIGIN);
  const parserMode = resolveParserMode();
  const timeZone = resolveTimeZone();
  const bedrockRequired = parserMode !== "rules";

  // Tables
  const locationsTable = createTable(scope, "LocationsTable", "id", undefined);
  const bundlesTable = createTable(scope, "BundlesTable", "bundleId", undefined);
  bundlesTable.addGlobalSecondaryIndex({
    indexName: "GSI1",
    partitionKey: { name: "pointId", type: dynamodb.AttributeType.STRING },
    sortKey: { name: "status", type: dynamodb.AttributeType.STRING },
    projectionType: dynamodb.ProjectionType.ALL,
  });
  const needsTable = createTable(scope, "NeedsTable", "shelterId", "itemKey", {
    stream: true,
  });
  const offersTable = createTable(scope, "OffersTable", "offerId", undefined);
  offersTable.addGlobalSecondaryIndex({
    indexName: "GSI1",
    partitionKey: { name: "volunteerId", type: dynamodb.AttributeType.STRING },
    sortKey: { name: "createdAt", type: dynamodb.AttributeType.NUMBER },
    projectionType: dynamodb.ProjectionType.ALL,
  });
  const allocationsTable = createTable(
    scope,
    "AllocationsTable",
    "allocationId",
    undefined,
    { stream: true },
  );
  allocationsTable.addGlobalSecondaryIndex({
    indexName: "GSI1",
    partitionKey: { name: "shelterId", type: dynamodb.AttributeType.STRING },
    sortKey: { name: "status", type: dynamodb.AttributeType.STRING },
    projectionType: dynamodb.ProjectionType.ALL,
  });
  const decisionsTable = createTable(scope, "DecisionsTable", "decisionId", undefined);
  const eventsTable = createTable(scope, "EventsTable", "entityId", "sk");
  eventsTable.addGlobalSecondaryIndex({
    indexName: "ledger",
    partitionKey: { name: "ledgerPk", type: dynamodb.AttributeType.STRING },
    sortKey: { name: "ts", type: dynamodb.AttributeType.NUMBER },
    projectionType: dynamodb.ProjectionType.ALL,
  });
  const idempotencyTable = createTable(scope, "IdempotencyTable", "key", undefined, {
    ttlAttribute: "ttl",
  });
  const shelterStatsTable = createTable(scope, "ShelterStatsTable", "shelterId", "date");

  const tableEnv: Record<string, string> = {
    TABLE_LOCATIONS: locationsTable.tableName,
    TABLE_BUNDLES: bundlesTable.tableName,
    TABLE_NEEDS: needsTable.tableName,
    TABLE_OFFERS: offersTable.tableName,
    TABLE_ALLOCATIONS: allocationsTable.tableName,
    TABLE_DECISIONS: decisionsTable.tableName,
    TABLE_EVENTS: eventsTable.tableName,
    TABLE_IDEMPOTENCY: idempotencyTable.tableName,
    TABLE_SHELTER_STATS: shelterStatsTable.tableName,
  };

  const tableNames: BlanketRunTableNames = {
    locations: locationsTable.tableName,
    bundles: bundlesTable.tableName,
    needs: needsTable.tableName,
    offers: offersTable.tableName,
    allocations: allocationsTable.tableName,
    decisions: decisionsTable.tableName,
    events: eventsTable.tableName,
    idempotency: idempotencyTable.tableName,
    shelterStats: shelterStatsTable.tableName,
  };

  const voiceBucket = new s3.Bucket(scope, "BlanketRunVoiceBucket", {
    blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL,
    encryption: s3.BucketEncryption.S3_MANAGED,
    enforceSSL: true,
    autoDeleteObjects: true,
    removalPolicy: RemovalPolicy.DESTROY,
    lifecycleRules: [
      {
        id: "ExpireVoiceNotes",
        enabled: true,
        prefix: "voice/",
        expiration: Duration.days(1),
      },
      {
        id: "ExpireTranscripts",
        enabled: true,
        prefix: "transcripts/",
        expiration: Duration.days(1),
      },
    ],
  });

  const bedrockRegion =
    process.env.BEDROCK_REGION?.trim() || process.env.AWS_REGION?.trim();
  if (bedrockRequired && (bedrockRegion === undefined || bedrockRegion.length === 0)) {
    throw new Error(
      "BEDROCK_REGION or AWS_REGION is required when PARSER_MODE is bedrock or auto (see .env.example).",
    );
  }
  const bedrockModelId = bedrockRequired
    ? readRequiredEnv("BEDROCK_MODEL_ID")
    : process.env.BEDROCK_MODEL_ID?.trim() || undefined;
  const transcribeRegion =
    process.env.TRANSCRIBE_REGION?.trim() ||
    process.env.AWS_REGION?.trim() ||
    bedrockRegion;
  const stackRegion = Stack.of(scope).region;
  const bucketRegion = Token.isUnresolved(stackRegion)
    ? process.env.AWS_REGION?.trim()
    : stackRegion;
  if (bucketRegion === undefined || bucketRegion.length === 0) {
    throw new Error(
      "AWS_REGION is required to verify TRANSCRIBE_REGION matches the voice bucket region.",
    );
  }
  if (transcribeRegion === undefined || transcribeRegion.length === 0) {
    throw new Error(
      "TRANSCRIBE_REGION or AWS_REGION is required to configure voice notes.",
    );
  }
  if (transcribeRegion !== bucketRegion) {
    throw new Error(
      `TRANSCRIBE_REGION (${transcribeRegion}) must match the voice bucket region (${bucketRegion}).`,
    );
  }

  // Workflow Lambdas (no state machine ARNs in env: avoids CloudFormation cycles)
  const workflowEnv: Record<string, string> = {
    ...tableEnv,
    HOLD_SECONDS: String(holdSeconds),
  };
  const releaseHoldFunction = createFunction(
    scope,
    "ReleaseHoldFunction",
    "releaseHold.ts",
    workflowEnv,
  );
  grantTableAccess(releaseHoldFunction, {
    readWrite: [offersTable, bundlesTable, needsTable, eventsTable],
  });
  const holdReleaseFailedFunction = createFunction(
    scope,
    "HoldReleaseFailedFunction",
    "holdReleaseFailed.ts",
    workflowEnv,
  );
  grantTableAccess(holdReleaseFailedFunction, {
    readWrite: [eventsTable],
  });
  const sweepExpiredHoldsFunction = createFunction(
    scope,
    "SweepExpiredHoldsFunction",
    "sweepExpiredHolds.ts",
    workflowEnv,
  );
  grantTableAccess(sweepExpiredHoldsFunction, {
    readWrite: [bundlesTable, offersTable, needsTable, eventsTable],
  });
  const computeOptionsFunction = createFunction(
    scope,
    "ComputeOptionsFunction",
    "computeOptions.ts",
    workflowEnv,
  );
  const createDecisionFunction = createFunction(
    scope,
    "CreateDecisionFunction",
    "createDecision.ts",
    workflowEnv,
    30,
  );
  const executeDefaultFunction = createFunction(
    scope,
    "ExecuteDefaultFunction",
    "executeDefault.ts",
    workflowEnv,
  );
  const executeDecisionFunction = createFunction(
    scope,
    "ExecuteDecisionFunction",
    "executeDecision.ts",
    workflowEnv,
  );

  // OfferHold state machine: Wait $.holdSeconds -> releaseHold
  const holdWait = new sfn.Wait(scope, "OfferHoldWait", {
    time: sfn.WaitTime.secondsPath("$.holdSeconds"),
    comment: "Wait for the offer hold to expire.",
  });
  const releaseHoldTask = new tasks.LambdaInvoke(scope, "ReleaseHoldTask", {
    lambdaFunction: releaseHoldFunction,
    payloadResponseOnly: true,
    retryOnServiceExceptions: false,
    comment: "Release the expired hold and return the bundle to AVAILABLE.",
  });
  const holdReleaseFailedTask = new tasks.LambdaInvoke(
    scope,
    "HoldReleaseFailedTask",
    {
      lambdaFunction: holdReleaseFailedFunction,
      payloadResponseOnly: true,
      comment: "Record a failed hold release in the Events ledger.",
    },
  );
  releaseHoldTask.addRetry({
    errors: [
      "Lambda.ServiceException",
      "Lambda.AWSLambdaException",
      "Lambda.SdkClientException",
      "Lambda.TooManyRequestsException",
      "States.TaskFailed",
    ],
    interval: Duration.seconds(1),
    maxAttempts: 3,
    backoffRate: 2,
  });
  releaseHoldTask.addCatch(holdReleaseFailedTask, {
    errors: ["States.ALL"],
    resultPath: "$.error",
  });
  const offerHoldStateMachine = new sfn.StateMachine(scope, "OfferHoldStateMachine", {
    definitionBody: sfn.DefinitionBody.fromChainable(holdWait.next(releaseHoldTask)),
    stateMachineType: sfn.StateMachineType.STANDARD,
    comment: "Expires an offer hold and releases the reserved stock.",
  });

  // Sweep expired holds every minute as a safety net for missed timers.
  new scheduler.Schedule(scope, "SweepExpiredHoldsSchedule", {
    schedule: scheduler.ScheduleExpression.rate(Duration.minutes(1)),
    target: new schedulerTargets.LambdaInvoke(sweepExpiredHoldsFunction),
    description: "Release expired offer holds every minute.",
  });

  const coldNightCheckFunction = createFunction(
    scope,
    "ColdNightCheckFunction",
    "coldNightCheck.ts",
    workflowEnv,
    60,
  );
  grantTableAccess(coldNightCheckFunction, {
    readWrite: [locationsTable, eventsTable],
  });
  new scheduler.Schedule(scope, "ColdNightCheckSchedule", {
    schedule: scheduler.ScheduleExpression.rate(Duration.hours(1)),
    target: new schedulerTargets.LambdaInvoke(coldNightCheckFunction),
    description: "Toggle shelter cold-night mode from the hourly forecast.",
  });

  const freshnessSweepFunction = createFunction(
    scope,
    "FreshnessSweepFunction",
    "freshnessSweep.ts",
    workflowEnv,
    30,
  );
  grantTableAccess(freshnessSweepFunction, {
    read: [bundlesTable],
    readWrite: [eventsTable],
  });
  new scheduler.Schedule(scope, "FreshnessSweepSchedule", {
    schedule: scheduler.ScheduleExpression.rate(Duration.hours(1)),
    target: new schedulerTargets.LambdaInvoke(freshnessSweepFunction),
    description: "Request recounts for bundles not confirmed in over 2 hours.",
  });

  // Reroute state machine: computeOptions -> createDecision (callback, 90s timeout)
  //   -> executeDecision; States.Timeout catches into executeDefault, which
  //   executes the recommended option and then flows through executeDecision
  //   as a terminal pass-through so both paths finish cleanly.
  const computeOptionsTask = new tasks.LambdaInvoke(scope, "ComputeOptionsTask", {
    lambdaFunction: computeOptionsFunction,
    payloadResponseOnly: true,
    resultPath: "$.options",
    comment: "Compute the 3 reroute options for the allocation.",
  });
  const executeDefaultTask = new tasks.LambdaInvoke(scope, "ExecuteDefaultTask", {
    lambdaFunction: executeDefaultFunction,
    payloadResponseOnly: true,
    resultPath: "$.defaultResult",
    comment: "Apply the default option when the driver does not answer in time.",
  });
  const executeDecisionTask = new tasks.LambdaInvoke(scope, "ExecuteDecisionTask", {
    lambdaFunction: executeDecisionFunction,
    payloadResponseOnly: true,
    resultPath: "$.decisionResult",
    comment: "Apply the option chosen by the driver.",
  });
  const createDecisionTask = new tasks.LambdaInvoke(scope, "CreateDecisionTask", {
    lambdaFunction: createDecisionFunction,
    integrationPattern: sfn.IntegrationPattern.WAIT_FOR_TASK_TOKEN,
    payload: sfn.TaskInput.fromObject({
      taskToken: sfn.JsonPath.taskToken,
      input: sfn.JsonPath.entirePayload,
    }),
    taskTimeout: sfn.Timeout.duration(Duration.seconds(DECISION_TIMEOUT_SECONDS)),
    resultPath: "$.decision",
    comment: "Persist the decision card and wait for the driver's answer or timeout.",
  });
  createDecisionTask.addCatch(executeDefaultTask, {
    errors: ["States.Timeout"],
    resultPath: "$.error",
  });
  const rerouteDefinition = computeOptionsTask
    .next(createDecisionTask)
    .next(executeDecisionTask);
  executeDefaultTask.next(executeDecisionTask);
  const rerouteStateMachine = new sfn.StateMachine(scope, "RerouteStateMachine", {
    definitionBody: sfn.DefinitionBody.fromChainable(rerouteDefinition),
    stateMachineType: sfn.StateMachineType.STANDARD,
    comment: "Reroutes an in-transit allocation when a shelter reduces its need.",
  });

  // DynamoDB Streams -> needsChanged (MODIFY only)
  const needsChangedFunction = createFunction(
    scope,
    "NeedsChangedFunction",
    "needsChanged.ts",
    {
      ...workflowEnv,
      REROUTE_STATE_MACHINE_ARN: rerouteStateMachine.stateMachineArn,
    },
    30,
  );
  needsChangedFunction.addEventSource(
    new DynamoEventSource(needsTable, {
      startingPosition: lambda.StartingPosition.LATEST,
      filters: [lambda.FilterCriteria.filter({ eventName: ["MODIFY"] })],
      bisectBatchOnError: true,
      retryAttempts: 2,
    }),
  );
  rerouteStateMachine.grantStartExecution(needsChangedFunction);
  grantTableAccess(needsChangedFunction, {
    readWrite: [allocationsTable, bundlesTable, needsTable, eventsTable],
  });
  grantTableAccess(computeOptionsFunction, {
    read: [allocationsTable, locationsTable, needsTable],
  });
  grantTableAccess(createDecisionFunction, {
    readWrite: [decisionsTable, eventsTable],
    read: [allocationsTable],
  });
  const rerouteExecutionTables = {
    readWrite: [
      allocationsTable,
      bundlesTable,
      needsTable,
      decisionsTable,
      eventsTable,
      idempotencyTable,
    ],
    read: [locationsTable],
  };
  grantTableAccess(executeDefaultFunction, rerouteExecutionTables);
  grantTableAccess(executeDecisionFunction, rerouteExecutionTables);

  // HTTP API with Cognito JWT authorizer
  const authorizer = new HttpUserPoolAuthorizer(
    "BlanketRunUserPoolAuthorizer",
    props.userPool,
    {
      userPoolClients: [props.userPoolClient],
      authorizerName: "BlanketRunUserPoolAuthorizer",
    },
  );
  const httpApi = new apigwv2.HttpApi(scope, "BlanketRunHttpApi", {
    apiName: "blanket-run-api",
    description: "Blanket Run HTTP API",
    corsPreflight: {
      allowOrigins: origins,
      allowHeaders: ["Authorization", "Content-Type", IDEMPOTENCY_HEADER],
      allowMethods: [
        apigwv2.CorsHttpMethod.GET,
        apigwv2.CorsHttpMethod.POST,
        apigwv2.CorsHttpMethod.PUT,
        apigwv2.CorsHttpMethod.PATCH,
        apigwv2.CorsHttpMethod.DELETE,
        apigwv2.CorsHttpMethod.OPTIONS,
      ],
      maxAge: Duration.hours(1),
    },
  });

  const routeEnv: Record<string, string> = {
    ...workflowEnv,
    OFFER_HOLD_STATE_MACHINE_ARN: offerHoldStateMachine.stateMachineArn,
    REROUTE_STATE_MACHINE_ARN: rerouteStateMachine.stateMachineArn,
  };
  const parseRequestEnv: Record<string, string> = {
    ...routeEnv,
    PARSER_MODE: parserMode,
    TIMEZONE: timeZone,
    ...(bedrockRegion !== undefined ? { BEDROCK_REGION: bedrockRegion } : {}),
    ...(bedrockModelId !== undefined ? { BEDROCK_MODEL_ID: bedrockModelId } : {}),
    TRANSCRIBE_REGION: transcribeRegion,
    TRANSCRIBE_VOICE_BUCKET: voiceBucket.bucketName,
  };
  const routeHandlers = {} as Record<RouteName, NodejsFunction>;
  for (const route of Object.values(API_ROUTES)) {
    const functionId = `RouteHandler${capitalize(route.name)}`;
    const isParseRequest = route.name === "parseRequest";
    const handlerFunction = createFunction(
      scope,
      functionId,
      resolveRouteEntry(route.name),
      isParseRequest ? parseRequestEnv : routeEnv,
      isParseRequest
        ? PARSE_REQUEST_TIMEOUT_SECONDS
        : route.name === "getForecast"
          ? 30
          : 10,
      isParseRequest ? PARSE_REQUEST_MEMORY_MB : 256,
    );
    routeHandlers[route.name] = handlerFunction;
    httpApi.addRoutes({
      path: route.path,
      methods: [HTTP_METHOD_MAP[route.method]],
      integration: new HttpLambdaIntegration(
        `${functionId}Integration`,
        handlerFunction,
      ),
      authorizer,
    });
  }

  const routeGrants: Partial<
    Record<
      RouteName,
      {
        readonly read?: readonly dynamodb.ITable[];
        readonly readWrite?: readonly dynamodb.ITable[];
      }
    >
  > = {
    createBundle: {
      readWrite: [bundlesTable, eventsTable, idempotencyTable],
    },
    confirmBundle: {
      readWrite: [bundlesTable, eventsTable, idempotencyTable],
    },
    listBundles: { read: [bundlesTable] },
    listNeeds: { read: [needsTable] },
    parseRequest: {
      readWrite: [eventsTable, idempotencyTable],
    },
    updateNeed: {
      readWrite: [needsTable, eventsTable, idempotencyTable],
    },
    generateOffer: {
      readWrite: [
        bundlesTable,
        needsTable,
        offersTable,
        eventsTable,
        idempotencyTable,
      ],
      read: [locationsTable, shelterStatsTable],
    },
    getMeOffers: {
      read: [offersTable, allocationsTable, decisionsTable],
    },
    submitDecision: {
      readWrite: [
        allocationsTable,
        decisionsTable,
        eventsTable,
        idempotencyTable,
      ],
    },
    acceptOffer: {
      readWrite: [
        offersTable,
        bundlesTable,
        allocationsTable,
        eventsTable,
        idempotencyTable,
      ],
      read: [needsTable, locationsTable],
    },
    declineOffer: {
      readWrite: [
        offersTable,
        bundlesTable,
        needsTable,
        eventsTable,
        idempotencyTable,
      ],
      read: [locationsTable],
    },
    pickupAllocation: {
      readWrite: [
        allocationsTable,
        bundlesTable,
        eventsTable,
        idempotencyTable,
      ],
    },
    deliverAllocation: {
      readWrite: [
        allocationsTable,
        bundlesTable,
        needsTable,
        shelterStatsTable,
        eventsTable,
        idempotencyTable,
      ],
    },
    getLedger: { read: [eventsTable] },
    getForecast: {
      readWrite: [locationsTable],
      read: [needsTable, bundlesTable, shelterStatsTable],
    },
    getImpactStats: { read: [allocationsTable, eventsTable] },
  };
  for (const [name, tables] of Object.entries(routeGrants)) {
    const handlerFunction = routeHandlers[name as RouteName];
    if (handlerFunction !== undefined && tables !== undefined) {
      grantTableAccess(handlerFunction, tables);
    }
  }
  const stack = Stack.of(scope);
  grantParseRequestVoiceAccess(routeHandlers.parseRequest, voiceBucket);
  if (bedrockRequired && bedrockRegion !== undefined && bedrockModelId !== undefined) {
    grantParseRequestBedrockAccess(routeHandlers.parseRequest, {
      region: bedrockRegion,
      modelId: bedrockModelId,
      partition: stack.partition,
      account: stack.account,
    });
  }
  offerHoldStateMachine.grantStartExecution(routeHandlers.generateOffer);
  rerouteStateMachine.grantTaskResponse(routeHandlers.submitDecision);

  // CfnOutputs
  new CfnOutput(scope, "ApiUrlOutput", {
    value: httpApi.apiEndpoint,
    description: "Blanket Run HTTP API base URL",
  });
  new CfnOutput(scope, "VoiceBucketNameOutput", {
    value: voiceBucket.bucketName,
    description: "Private S3 bucket for voice notes and transcripts",
  });
  new CfnOutput(scope, "UserPoolIdOutput", {
    value: props.userPool.userPoolId,
    description: "Cognito user pool id",
  });
  new CfnOutput(scope, "UserPoolClientIdOutput", {
    value: props.userPoolClient.userPoolClientId,
    description: "Cognito user pool client id",
  });
  new CfnOutput(scope, "LocationsTableNameOutput", {
    value: locationsTable.tableName,
    description: "DynamoDB table name: Locations",
  });
  new CfnOutput(scope, "BundlesTableNameOutput", {
    value: bundlesTable.tableName,
    description: "DynamoDB table name: Bundles",
  });
  new CfnOutput(scope, "NeedsTableNameOutput", {
    value: needsTable.tableName,
    description: "DynamoDB table name: Needs",
  });
  new CfnOutput(scope, "OffersTableNameOutput", {
    value: offersTable.tableName,
    description: "DynamoDB table name: Offers",
  });
  new CfnOutput(scope, "AllocationsTableNameOutput", {
    value: allocationsTable.tableName,
    description: "DynamoDB table name: Allocations",
  });
  new CfnOutput(scope, "DecisionsTableNameOutput", {
    value: decisionsTable.tableName,
    description: "DynamoDB table name: Decisions",
  });
  new CfnOutput(scope, "EventsTableNameOutput", {
    value: eventsTable.tableName,
    description: "DynamoDB table name: Events",
  });
  new CfnOutput(scope, "IdempotencyTableNameOutput", {
    value: idempotencyTable.tableName,
    description: "DynamoDB table name: Idempotency",
  });
  new CfnOutput(scope, "ShelterStatsTableNameOutput", {
    value: shelterStatsTable.tableName,
    description: "DynamoDB table name: ShelterStats",
  });

  return {
    stack: scope,
    apiUrl: httpApi.apiEndpoint,
    tableNames,
    offerHoldStateMachine,
    rerouteStateMachine,
    routeHandlers,
  };
}
