import { execFileSync } from "node:child_process";
import net from "node:net";
import {
  DynamoDBClient,
  ListTablesCommand,
} from "@aws-sdk/client-dynamodb";

const DEFAULT_PORT = 8000;
const PORT = Number(process.env.DYNAMODB_TEST_PORT ?? String(DEFAULT_PORT));
const CONTAINER_NAME = `blanket-run-dynamodb-${process.pid}`;

function isPortOpen(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = net.connect({ host: "127.0.0.1", port });
    let settled = false;
    const finish = (open: boolean): void => {
      if (settled) {
        return;
      }
      settled = true;
      socket.removeAllListeners();
      socket.destroy();
      resolve(open);
    };
    socket.setTimeout(500);
    socket.once("connect", () => finish(true));
    socket.once("timeout", () => finish(false));
    socket.once("error", () => finish(false));
  });
}

async function waitForPort(port: number, timeoutMs = 60000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await isPortOpen(port)) {
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  throw new Error(
    `DynamoDB Local did not open port ${port} within ${timeoutMs}ms`,
  );
}

async function waitForReady(
  endpoint: string,
  timeoutMs = 60000,
): Promise<void> {
  const client = new DynamoDBClient({
    region: "us-east-1",
    endpoint,
    credentials: { accessKeyId: "test", secretAccessKey: "test" },
  });
  const deadline = Date.now() + timeoutMs;
  let lastError: unknown;
  try {
    while (Date.now() < deadline) {
      try {
        await client.send(new ListTablesCommand({}));
        return;
      } catch (error) {
        lastError = error;
        await new Promise((resolve) => setTimeout(resolve, 200));
      }
    }
  } finally {
    client.destroy();
  }
  throw new Error(
    `DynamoDB Local at ${endpoint} did not become ready within ${timeoutMs}ms: ${
      lastError instanceof Error ? lastError.message : String(lastError)
    }`,
  );
}

export default async function setup(): Promise<
  (() => Promise<void>) | undefined
> {
  const configuredEndpoint = process.env.DYNAMODB_TEST_ENDPOINT;
  if (configuredEndpoint !== undefined) {
    const url = new URL(configuredEndpoint);
    const port = Number(
      url.port || (url.protocol === "https:" ? "443" : "80"),
    );
    if (!(await isPortOpen(port))) {
      throw new Error(
        `DYNAMODB_TEST_ENDPOINT ${configuredEndpoint} is not reachable; start DynamoDB Local or unset it`,
      );
    }
    await waitForReady(configuredEndpoint);
    return undefined;
  }

  if (await isPortOpen(PORT)) {
    const endpoint = `http://127.0.0.1:${PORT}`;
    await waitForReady(endpoint);
    process.env.DYNAMODB_TEST_ENDPOINT = endpoint;
    return undefined;
  }

  try {
    execFileSync(
      "docker",
      [
        "run",
        "-d",
        "--rm",
        "--name",
        CONTAINER_NAME,
        "-p",
        `127.0.0.1:${PORT}:8000`,
        "amazon/dynamodb-local",
      ],
      { stdio: "pipe" },
    );
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(
      `Failed to start DynamoDB Local via Docker (amazon/dynamodb-local). Is Docker running? ${message}`,
    );
  }

  await waitForPort(PORT);
  const endpoint = `http://127.0.0.1:${PORT}`;
  await waitForReady(endpoint);
  process.env.DYNAMODB_TEST_ENDPOINT = endpoint;

  return async () => {
    try {
      execFileSync("docker", ["rm", "-f", CONTAINER_NAME], {
        stdio: "ignore",
      });
    } catch {
      // container already gone
    }
  };
}
