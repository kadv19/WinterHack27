import { executeDefaultReroute } from "../domain/reroute";

interface ExecuteDefaultEvent {
  readonly allocationId?: unknown;
  readonly decisionId?: unknown;
  readonly actor?: unknown;
  readonly decision?: {
    readonly decisionId?: unknown;
    readonly allocationId?: unknown;
  };
  readonly options?: {
    readonly decisionId?: unknown;
  };
  readonly input?: {
    readonly allocationId?: unknown;
    readonly decisionId?: unknown;
  };
}

export const handler = async (event: ExecuteDefaultEvent) => {
  const source = event.input ?? event;
  const decisionId =
    typeof event.decision?.decisionId === "string"
      ? event.decision.decisionId
      : typeof event.decisionId === "string"
        ? event.decisionId
        : typeof event.options?.decisionId === "string"
          ? event.options.decisionId
          : typeof source.decisionId === "string"
            ? source.decisionId
            : undefined;
  const allocationId =
    typeof event.decision?.allocationId === "string"
      ? event.decision.allocationId
      : typeof event.allocationId === "string"
        ? event.allocationId
        : typeof source.allocationId === "string"
          ? source.allocationId
          : undefined;
  if (decisionId === undefined || allocationId === undefined) {
    throw new Error(
      "executeDefault requires allocationId and decisionId",
    );
  }
  const result = await executeDefaultReroute({
    allocationId,
    decisionId,
    ...(typeof event.actor === "string" ? { actor: event.actor } : {}),
  });
  return result.result;
};
