/**
 * Demo-mode helpers.
 *
 * VITE_DEMO=true is purely a presentation aid: it never fabricates data or
 * pre-fills fake values. It adds larger fonts, hides developer/debug controls
 * and shows the floating presenter panel whose buttons call the real API
 * routes (in mock mode those calls hit the local mock backend).
 */
export const DATA_REFRESH_EVENT = "blanket-run:refresh";

export function isDemoMode(): boolean {
  return import.meta.env.VITE_DEMO === "true";
}

/** Ask every polling hook on the page to refresh immediately. */
export function notifyDataChanged(): void {
  if (typeof window !== "undefined") {
    window.dispatchEvent(new Event(DATA_REFRESH_EVENT));
  }
}

/** Larger rem base + lets Tailwind's arbitrary 11px text scale with it. */
export function applyDemoModeClass(): void {
  if (typeof document !== "undefined" && isDemoMode()) {
    document.documentElement.classList.add("demo-mode");
  }
}
