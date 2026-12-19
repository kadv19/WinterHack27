import { fileURLToPath } from "node:url";
import path from "node:path";
import { CfnOutput, Duration, RemovalPolicy, Stack } from "aws-cdk-lib";
import * as apigwv2 from "aws-cdk-lib/aws-apigatewayv2";
import { HttpUserPoolAuthorizer } from "aws-cdk-lib/aws-apigatewayv2-authorizers";
import { HttpLambdaIntegration } from "aws-cdk-lib/aws-apigatewayv2-integrations";
import type { IUserPool, IUserPoolClient } from "aws-cdk-lib/aws-cognito";
import * as dynamodb from "aws-cdk-lib/aws-dynamodb";
import * as lambda from "aws-cdk-lib/aws-lambda";
import { DynamoEventSource } from "aws-cdk-lib/aws-lambda-event-sources";
import { NodejsFunction } from "aws-cdk-lib/aws-lambda-nodejs";
import * as scheduler from "aws-cdk-lib/aws-scheduler";
import * as schedulerTargets from "aws-cdk-lib/aws-scheduler-targets";
import * as sfn from "aws-cdk-lib/aws-stepfunctions";
import * as tasks from "aws-cdk-lib/aws-stepfunctions-tasks";
import type { Construct } from "constructs";
import {
  API_ROUTES,
  IDEMPOTENCY_HEADER,
  type HttpMethod,
  type RouteName,
} from "../shared/contract";
import {
  DECISION_TIMEOUT_SECONDS,
  HOLD_SECONDS as DEFAULT_HOLD_SECONDS,
} from "../shared/scoring-constants";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, "..");
const HANDLERS_DIR = path.join(REPO_ROOT, "backend", "handlers");
const LOCK_FILE = path.join(REPO_ROOT, "package-lock.json");

const DEFAULT_WEB_ORIGIN = "http://localhost:5173";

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
): NodejsFunction {
  return new NodejsFunction(scope, id, {
    entry: path.join(HANDLERS_DIR, handlerFile),
    handler: "handler",
    runtime: lambda.Runtime.NODEJS_20_X,
    architecture: lambda.Architecture.ARM_64,
    timeout: Duration.seconds(timeoutSeconds),
    memorySize: 256,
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

export function createBlanketRunCore(
  scope: Stack,
  props: BlanketRunCoreProps,
): BlanketRunCoreResources {
  const holdSeconds = resolveHoldSeconds(props.holdSeconds);
  const origins = resolveOrigins(props.webOrigin ?? process.env.WEB_ORIGIN);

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
  const routeHandlers = {} as Record<RouteName, NodejsFunction>;
  for (const route of Object.values(API_ROUTES)) {
    const functionId = `RouteHandler${capitalize(route.name)}`;
    const handlerFunction = createFunction(
      scope,
      functionId,
      `${route.name}.ts`,
      routeEnv,
      route.name === "getForecast" ? 30 : 10,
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
  offerHoldStateMachine.grantStartExecution(routeHandlers.generateOffer);
  rerouteStateMachine.grantTaskResponse(routeHandlers.submitDecision);

  // CfnOutputs
  new CfnOutput(scope, "ApiUrlOutput", {
    value: httpApi.apiEndpoint,
    description: "Blanket Run HTTP API base URL",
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
