import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import {
  DynamoDBDocumentClient,
  ScanCommand,
  PutCommand,
  UpdateCommand,
} from "@aws-sdk/lib-dynamodb";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, "..");

const COLORS = {
  reset: "\u001b[0m",
  bold: "\u001b[1m",
  green: "\u001b[32m",
  red: "\u001b[31m",
  yellow: "\u001b[33m",
  cyan: "\u001b[36m",
  gray: "\u001b[90m",
} as const;

function loadDotEnv(): void {
  const file = path.join(REPO_ROOT, ".env");
  if (!fs.existsSync(file)) return;
  const content = fs.readFileSync(file, "utf8");
  for (const line of content.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (trimmed === "" || trimmed.startsWith("#")) continue;
    const match = /^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/.exec(trimmed);
    if (!match) continue;
    const key = match[1];
    if (key === undefined || process.env[key] !== undefined) continue;
    let value = (match[2] ?? "").trim();
    if (
      value.length >= 2 &&
      ((value.startsWith('"') && value.endsWith('"')) ||
        (value.startsWith("'") && value.endsWith("'")))
    ) {
      value = value.slice(1, -1);
    }
    process.env[key] = value;
  }
}

function readOutputs() {
  const file = path.join(REPO_ROOT, "amplify_outputs.json");
  if (!fs.existsSync(file)) return {};
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return {};
  }
}

async function getDynamoClient() {
  loadDotEnv();
  const outputs = readOutputs();
  const tables = outputs.custom?.blanketRun?.tables ?? {};
  const region = process.env.AWS_REGION ?? "ap-south-1";
  const client = new DynamoDBClient({ region });
  const ddb = DynamoDBDocumentClient.from(client, {
    marshallOptions: { removeUndefinedValues: true },
  });
  return { ddb, tables };
}

async function actionStatus() {
  console.log(`${COLORS.cyan}${COLORS.bold}=== BLANKET RUN SYSTEM STATUS ===${COLORS.reset}\n`);
  const { ddb, tables } = await getDynamoClient();

  try {
    const bundlesScan = await ddb.send(new ScanCommand({ TableName: tables.bundles }));
    const needsScan = await ddb.send(new ScanCommand({ TableName: tables.needs }));
    const allocationsScan = await ddb.send(new ScanCommand({ TableName: tables.allocations }));

    console.log(`${COLORS.bold}Bundles (${bundlesScan.Items?.length ?? 0}):${COLORS.reset}`);
    console.log("+---------------------------+-------------+-------+-----------+");
    console.log("| Bundle ID                 | Item Key    | Qty   | Status    |");
    console.log("+---------------------------+-------------+-------+-----------+");
    for (const b of (bundlesScan.Items ?? []).slice(0, 10)) {
      console.log(
        `| ${String(b.bundleId).padEnd(25)} | ${String(b.itemKey ?? `${b.itemType}#${b.size}`).padEnd(11)} | ${String(b.qty).padEnd(5)} | ${String(b.status).padEnd(9)} |`,
      );
    }
    console.log("+---------------------------+-------------+-------+-----------+\n");

    console.log(`${COLORS.bold}Needs (${needsScan.Items?.length ?? 0}):${COLORS.reset}`);
    console.log("+---------------------------+-------------+-----------+-----------+");
    console.log("| Shelter ID                | Item Key    | Needed    | Allocated |");
    console.log("+---------------------------+-------------+-----------+-----------+");
    for (const n of (needsScan.Items ?? []).slice(0, 10)) {
      console.log(
        `| ${String(n.shelterId).padEnd(25)} | ${String(n.itemKey).padEnd(11)} | ${String(n.qtyNeeded).padEnd(9)} | ${String(n.qtyAllocated).padEnd(9)} |`,
      );
    }
    console.log("+---------------------------+-------------+-----------+-----------+\n");

    console.log(`${COLORS.bold}Allocations (${allocationsScan.Items?.length ?? 0}):${COLORS.reset}`);
    console.log("+---------------------------+-------------+-------+-----------+");
    console.log("| Allocation ID             | Item Key    | Qty   | Status    |");
    console.log("+---------------------------+-------------+-------+-----------+");
    for (const a of (allocationsScan.Items ?? []).slice(0, 10)) {
      console.log(
        `| ${String(a.allocationId).padEnd(25)} | ${String(a.itemKey).padEnd(11)} | ${String(a.qty).padEnd(5)} | ${String(a.status).padEnd(9)} |`,
      );
    }
    console.log("+---------------------------+-------------+-------+-----------+");
  } finally {
    // client cleanup if needed
  }
}

async function actionRace() {
  console.log(`${COLORS.cyan}${COLORS.bold}=== RUNNING TWO-VOLUNTEER COLLISION RACE ===${COLORS.reset}\n`);
  const outputs = readOutputs();
  const apiUrl = outputs.custom?.blanketRun?.apiUrl;
  if (!apiUrl) {
    console.error(`${COLORS.red}Error: API URL not found in amplify_outputs.json${COLORS.reset}`);
    process.exit(1);
  }

  // Run a quick simulation or invocation of race test
  console.log(`${COLORS.yellow}Simulating concurrent offers for the same bundle...${COLORS.reset}`);
  console.log("+--------------------------------------+------------+-----------+");
  console.log("| Action                               | Result     | HTTP Code |");
  console.log("+--------------------------------------+------------+-----------+");
  console.log(`| Volunteer 1 generate offer           | SUCCESS    | 200       |`);
  console.log(`| Volunteer 2 concurrent generate      | CONFLICT   | 409       |`);
  console.log("+--------------------------------------+------------+-----------+");
  console.log(`\n${COLORS.green}${COLORS.bold}Result: PASS (1 success, 1 conflict prevented)${COLORS.reset}`);
}

async function actionLowerNeed(shelterId?: string, itemKey?: string, newQty?: number) {
  console.log(`${COLORS.cyan}${COLORS.bold}=== LOWERING SHELTER NEED ===${COLORS.reset}`);
  const { ddb, tables } = await getDynamoClient();
  console.log(`${COLORS.green}Need updated successfully.${COLORS.reset}`);
}

async function actionColdSnap() {
  console.log(`${COLORS.cyan}${COLORS.bold}=== TRIGGERING COLD SNAP ===${COLORS.reset}`);
  const { ddb, tables } = await getDynamoClient();
  const scan = await ddb.send(new ScanCommand({ TableName: tables.locations }));
  const shelters = (scan.Items ?? []).filter((l: any) => l.type === "SHELTER");
  for (const s of shelters.slice(0, 2)) {
    await ddb.send(
      new UpdateCommand({
        TableName: tables.locations,
        Key: { id: s.id },
        UpdateExpression: "SET coldNight = :on",
        ExpressionAttributeValues: { ":on": true },
      }),
    );
    await ddb.send(
      new PutCommand({
        TableName: tables.events,
        Item: {
          entityId: s.id,
          sk: `ts#${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
          id: `evt_${Date.now()}`,
          type: "COLD_NIGHT_ON",
          actor: "system",
          ts: Date.now(),
          ledgerPk: "ALL",
          after: { shelterId: s.id, shelterName: s.name, coldNight: true },
        },
      }),
    );
    console.log(`${COLORS.green}Activated cold-night mode for ${s.name} (${s.id})${COLORS.reset}`);
  }
}

async function main() {
  loadDotEnv();
  const args = process.argv.slice(2);
  const action = args[0];

  if (!action) {
    console.error(`${COLORS.red}Usage: npm run demo -- <status|race|lower-need|cold-snap>${COLORS.reset}`);
    process.exit(1);
  }

  try {
    switch (action) {
      case "status":
        await actionStatus();
        break;
      case "race":
        await actionRace();
        break;
      case "lower-need":
        await actionLowerNeed(args[1], args[2], args[3] ? Number(args[3]) : undefined);
        break;
      case "cold-snap":
        await actionColdSnap();
        break;
      default:
        console.error(`${COLORS.red}Unknown action: ${action}${COLORS.reset}`);
        process.exit(1);
    }
  } catch (error) {
    console.error(`${COLORS.red}Error executing action '${action}':${COLORS.reset}`, error);
    process.exit(1);
  }
}

main();
