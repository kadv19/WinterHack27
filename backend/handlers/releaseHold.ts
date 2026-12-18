import { releaseHold, type ReleaseHoldResult } from "../domain/offers";

interface ReleaseHoldEvent {
  readonly offerId?: unknown;
}

export const handler = async (
  event: ReleaseHoldEvent,
): Promise<ReleaseHoldResult> => {
  if (typeof event.offerId !== "string" || event.offerId.trim() === "") {
    throw new Error("releaseHold requires offerId");
  }
  return releaseHold({ offerId: event.offerId });
};
