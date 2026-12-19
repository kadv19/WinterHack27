import { resolveContext } from "../domain/context";
import { recordHoldReleaseFailure } from "../domain/holdTimer";

interface HoldReleaseFailedEvent {
  readonly offerId?: unknown;
  readonly holdSeconds?: unknown;
  readonly error?: unknown;
  readonly input?: {
    readonly offerId?: unknown;
    readonly holdSeconds?: unknown;
  };
}

export const handler = async (
  event: HoldReleaseFailedEvent,
): Promise<{ ok: true; offerId: string }> => {
  const offerId =
    typeof event.offerId === "string"
      ? event.offerId
      : typeof event.input?.offerId === "string"
        ? event.input.offerId
        : "unknown";
  const { ddb, env, now } = resolveContext();
  await recordHoldReleaseFailure({
    offerId,
    error: event.error ?? "releaseHold failed",
    stage: "RELEASE_HOLD",
    ddb,
    env,
    now,
  });
  return { ok: true, offerId };
};
