import type { DecisionOptionId } from "../../shared/contract";
import { executeRerouteDecision } from "../domain/reroute";

interface ExecuteDecisionEvent {
  readonly allocationId?: unknown;
  readonly decisionId?: unknown;
  readonly option?: unknown;
  readonly shelterId?: unknown;
  readonly qty?: unknown;
  readonly actor?: unknown;
  readonly defaultResult?: unknown;
  readonly decision?: {
    readonly decisionId?: unknown;
    readonly allocationId?: unknown;
    readonly volunteerId?: unknown;
    readonly chosenOption?: unknown;
    readonly chosenShelterId?: unknown;
    readonly chosenQty?: unknown;
  };
}

function isOptionId(value: unknown): value is DecisionOptionId {
  return value === "A" || value === "B" || value === "C";
}

export const handler = async (event: ExecuteDecisionEvent) => {
  if (event.defaultResult !== undefined) {
    return event.defaultResult;
  }
  const decision = event.decision;
  const decisionId =
    typeof decision?.decisionId === "string"
      ? decision.decisionId
      : typeof event.decisionId === "string"
        ? event.decisionId
        : undefined;
  const allocationId =
    typeof decision?.allocationId === "string"
      ? decision.allocationId
      : typeof event.allocationId === "string"
        ? event.allocationId
        : undefined;
  const option = isOptionId(decision?.chosenOption)
    ? decision.chosenOption
    : isOptionId(event.option)
      ? event.option
      : undefined;
  if (decisionId === undefined || allocationId === undefined || option === undefined) {
    throw new Error(
      "executeDecision requires allocationId, decisionId and chosen option",
    );
  }
  const shelterId =
    typeof decision?.chosenShelterId === "string"
      ? decision.chosenShelterId
      : typeof event.shelterId === "string"
        ? event.shelterId
        : undefined;
  const qty =
    typeof decision?.chosenQty === "number"
      ? decision.chosenQty
      : typeof event.qty === "number"
        ? event.qty
        : undefined;
  const actor =
    typeof event.actor === "string"
      ? event.actor
      : typeof decision?.volunteerId === "string"
        ? decision.volunteerId
        : "system";
  const result = await executeRerouteDecision({
    allocationId,
    decisionId,
    option,
    ...(shelterId !== undefined ? { shelterId } : {}),
    ...(qty !== undefined ? { qty } : {}),
    actor,
  });
  return result.result;
};
