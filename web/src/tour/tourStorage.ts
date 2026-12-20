/** Per-role "seen" flag so the tour auto-starts once, plus opt-outs for recordings and tests. */

export const TOUR_KEY_PREFIX = "br_tour_seen_";
export const TOUR_START_EVENT = "br:tour:start";

export function tourSeenKey(role: string): string {
  return `${TOUR_KEY_PREFIX}${role}`;
}

export function hasSeenTour(role: string): boolean {
  try {
    return window.localStorage.getItem(tourSeenKey(role)) === "1";
  } catch {
    // Storage blocked (private mode): treat as seen so we never nag on every load.
    return true;
  }
}

export function markTourSeen(role: string): void {
  try {
    window.localStorage.setItem(tourSeenKey(role), "1");
  } catch {
    // ignore
  }
}

export function resetTour(role: string): void {
  try {
    window.localStorage.removeItem(tourSeenKey(role));
  } catch {
    // ignore
  }
}

/** True when auto-start must not happen: `?tour=off` in the URL or VITE_TOUR=off at build time. */
export function tourAutoStartDisabled(): boolean {
  try {
    if (new URLSearchParams(window.location.search).get("tour") === "off") return true;
  } catch {
    // ignore
  }
  const buildFlag = (import.meta as unknown as { env?: Record<string, string | undefined> }).env?.VITE_TOUR;
  return buildFlag === "off";
}
