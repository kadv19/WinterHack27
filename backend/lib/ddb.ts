import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import { DynamoDBDocumentClient } from "@aws-sdk/lib-dynamodb";
import { getBaseEnv } from "./env";

export interface DdbConfig {
  readonly region?: string;
  readonly endpoint?: string;
}

export function createDdbClient(config: DdbConfig = {}): DynamoDBDocumentClient {
  const base = getBaseEnv();
  const region = config.region ?? base.AWS_REGION ?? base.AWS_DEFAULT_REGION;
  const endpoint = config.endpoint ?? base.DYNAMODB_ENDPOINT;

  const client = new DynamoDBClient({
    ...(region !== undefined ? { region } : {}),
    ...(endpoint !== undefined ? { endpoint } : {}),
  });

  return DynamoDBDocumentClient.from(client, {
    marshallOptions: {
      removeUndefinedValues: true,
    },
  });
}

let documentClient: DynamoDBDocumentClient | undefined;

export function getDdb(): DynamoDBDocumentClient {
  if (!documentClient) {
    documentClient = createDdbClient();
  }
  return documentClient;
}

export function resetDdb(): void {
  documentClient = undefined;
}
