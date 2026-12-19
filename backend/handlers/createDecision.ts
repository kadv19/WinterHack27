import {
  createRerouteDecision,
  type ComputeOptionsResult,
} from "../domain/reroute";

interface CreateDecisionEvent {
  readonly taskToken?: unknown;
  readonly input?: {
    readonly allocationId?: unknown;
    readonly surplusQty?: unknown;
    readonly shelterId?: unknown;
    readonly itemKey?: unknown;
    readonly needVersion?: unknown;
    readonly decisionId?: unknown;
    readonly options?: unknown;
  };
  readonly allocationId?: unknown;
  readonly surplusQty?: unknown;
  readonly shelterId?: unknown;
  readonly itemKey?: unknown;
  readonly needVersion?: unknown;
  readonly decisionId?: unknown;
  readonly options?: unknown;
}

function isComputeOptionsResult(value: unknown): value is ComputeOptionsResult {
  if (typeof value !== "object" || value === null) {
    return false;
  }
  const candidate = value as {
    readonly options?: unknown;
    readonly recommendation?: unknown;
  };
  return (
    Array.isArray(candidate.options) &&
    candidate.options.length === 3 &&
    (candidate.recommendation === "A" ||
      candidate.recommendation === "B" ||
      candidate.recommendation === "C")
  );
}

export const handler = async (event: CreateDecisionEvent) => {
  const source = event.input ?? event;
  if (typeof event.taskToken !== "string" || event.taskToken === "") {
    throw new Error("createDecision requires taskToken");
  }
  if (
    typeof source.allocationId !== "string" ||
    typeof source.shelterId !== "string" ||
    typeof source.itemKey !== "string" ||
    typeof source.surplusQty !== "number"
  ) {
    throw new Error(
      "createDecision requires allocationId, surplusQty, shelterId and itemKey",
    );
  }
  if (!isComputeOptionsResult(source.options)) {
    throw new Error("createDecision requires computed options");
  }
  const optionsDecisionId = (
    source.options as { readonly decisionId?: unknown }
  ).decisionId;
  const decisionId =
    typeof source.decisionId === "string"
      ? source.decisionId
      : typeof optionsDecisionId === "string"
        ? optionsDecisionId
        : undefined;
  return createRerouteDecision({
    allocationId: source.allocationId,
    surplusQty: source.surplusQty,
    shelterId: source.shelterId,
    itemKey: source.itemKey,
    ...(typeof source.needVersion === "string"
      ? { needVersion: source.needVersion }
      : {}),
    ...(decisionId !== undefined ? { decisionId } : {}),
    taskToken: event.taskToken,
    options: source.options,
  });
};
