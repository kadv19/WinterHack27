import {
  computeRerouteOptions,
  type ComputeOptionsInput,
} from "../domain/reroute";
import { ulid } from "../lib/ids";

interface ComputeOptionsEvent {
  readonly allocationId?: unknown;
  readonly surplusQty?: unknown;
  readonly shelterId?: unknown;
  readonly itemKey?: unknown;
  readonly needVersion?: unknown;
  readonly decisionId?: unknown;
  readonly input?: {
    readonly allocationId?: unknown;
    readonly surplusQty?: unknown;
    readonly shelterId?: unknown;
    readonly itemKey?: unknown;
    readonly needVersion?: unknown;
    readonly decisionId?: unknown;
  };
}

export const handler = async (event: ComputeOptionsEvent) => {
  const source = event.input ?? event;
  if (
    typeof source.allocationId !== "string" ||
    typeof source.shelterId !== "string" ||
    typeof source.itemKey !== "string" ||
    typeof source.surplusQty !== "number"
  ) {
    throw new Error(
      "computeOptions requires allocationId, surplusQty, shelterId and itemKey",
    );
  }
  const input: ComputeOptionsInput = {
    allocationId: source.allocationId,
    surplusQty: source.surplusQty,
    shelterId: source.shelterId,
    itemKey: source.itemKey,
    ...(typeof source.needVersion === "string"
      ? { needVersion: source.needVersion }
      : {}),
    ...(typeof source.decisionId === "string"
      ? { decisionId: source.decisionId }
      : {}),
  };
  const result = await computeRerouteOptions(input);
  const decisionId =
    input.decisionId ?? `decision-${input.allocationId}-${ulid()}`;
  return { ...result, decisionId };
};
