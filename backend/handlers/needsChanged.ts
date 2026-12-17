import type { DynamoDBStreamEvent } from "aws-lambda";

export const handler = async (
  event: DynamoDBStreamEvent,
): Promise<{ processed: number; error: string }> => {
  console.warn(
    `needsChanged: not implemented (stub); records=${event.Records.length}`,
  );
  return { processed: 0, error: "not implemented" };
};
