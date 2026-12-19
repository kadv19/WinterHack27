import type { DynamoDBStreamEvent } from "aws-lambda";
import { handleNeedsChanged } from "../domain/reroute";

export const handler = async (
  event: DynamoDBStreamEvent,
): Promise<{ processed: number; released: number; started: number }> => {
  return handleNeedsChanged(event.Records);
};
