import {
  SFNClient,
  SendTaskSuccessCommand,
  StartExecutionCommand,
} from "@aws-sdk/client-sfn";
import { getBaseEnv } from "./env";

export type SfnCommand = StartExecutionCommand | SendTaskSuccessCommand;

export interface SfnSender {
  send(command: SfnCommand): Promise<unknown>;
}

let sfnClient: SfnSender | undefined;

export function getSfnClient(): SfnSender {
  if (sfnClient === undefined) {
    const base = getBaseEnv();
    const region = base.AWS_REGION ?? base.AWS_DEFAULT_REGION;
    sfnClient = new SFNClient({
      ...(region !== undefined ? { region } : {}),
    });
  }
  return sfnClient;
}

export async function sendTaskSuccess(
  taskToken: string,
  output: unknown,
  sender?: SfnSender,
): Promise<void> {
  await (sender ?? getSfnClient()).send(
    new SendTaskSuccessCommand({
      taskToken,
      output: JSON.stringify(output),
    }),
  );
}

export function setSfnClient(client: SfnSender | undefined): void {
  sfnClient = client;
}

export function resetSfnClient(): void {
  sfnClient = undefined;
}
