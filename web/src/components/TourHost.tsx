import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { GuidedTour, type TourCloseReason, type TourStep } from "./GuidedTour";
import { TOUR_STEPS, type TourRole } from "../tour/tours";
import { TOUR_START_EVENT, hasSeenTour, markTourSeen, tourAutoStartDisabled } from "../tour/tourStorage";

/** Start the tour for the current role from anywhere (used by the header button). */
export function startTour(): void {
  window.dispatchEvent(new CustomEvent(TOUR_START_EVENT));
}

function isTourRole(role: unknown): role is TourRole {
  return role === "shelter" || role === "volunteer" || role === "lead" || role === "admin";
}

/**
 * Mount once inside the router, for example in AppShell: <TourHost role={user.role} />.
 * Starts automatically the first time a role opens its home screen, and whenever the Tour
 * button is pressed. Closing the tour returns the user to the screen they started on.
 */
export function TourHost({ role, autoStartDelayMs = 700 }: { role: string | undefined; autoStartDelayMs?: number }) {
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const [open, setOpen] = useState(false);
  const pathRef = useRef(pathname);
  pathRef.current = pathname;
  const startPathRef = useRef(pathname);
  const roleRef = useRef(role);
  roleRef.current = role;

  const homePath = isTourRole(role) ? `/${role}` : "/";

  const steps = useMemo<TourStep[]>(() => {
    if (!isTourRole(role)) return [];
    return TOUR_STEPS[role].map((s) => ({ ...s, path: s.path ?? homePath }));
  }, [role, homePath]);

  const start = useCallback(() => {
    const r = roleRef.current;
    if (!isTourRole(r)) return;
    startPathRef.current = pathRef.current;
    markTourSeen(r);
    setOpen(true);
  }, []);

  useEffect(() => {
    window.addEventListener(TOUR_START_EVENT, start);
    return () => window.removeEventListener(TOUR_START_EVENT, start);
  }, [start]);

  // First visit to the role's home screen: start once, unless disabled for this load.
  useEffect(() => {
    if (!isTourRole(role) || steps.length === 0) return;
    if (tourAutoStartDisabled() || hasSeenTour(role)) return;
    if (pathname !== homePath) return;
    const id = window.setTimeout(start, autoStartDelayMs);
    return () => window.clearTimeout(id);
    // Only re-evaluate when the role or the screen changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [role, pathname]);

  const handleClose = useCallback(
    (_reason: TourCloseReason) => {
      setOpen(false);
      const back = startPathRef.current;
      if (back && pathRef.current !== back) navigate(back);
    },
    [navigate],
  );

  if (steps.length === 0) return null;
  return <GuidedTour steps={steps} open={open} onClose={handleClose} currentPath={pathname} onNavigate={(p) => navigate(p)} />;
}

/** Header button that replays the tour. Drop it next to the other header actions. */
export function TourButton({ className }: { className?: string }) {
  return (
    <button
      type="button"
      onClick={startTour}
      className={className ?? "btn-secondary gap-1.5 px-3 py-2 text-sm"}
      aria-label="Take the app tour"
      data-testid="tour-button"
    >
      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" aria-hidden="true">
        <circle cx="12" cy="12" r="9" stroke="currentColor" strokeWidth="1.8" />
        <path d="M9.6 9.4a2.5 2.5 0 1 1 3.6 2.2c-.8.4-1.2.9-1.2 1.7M12 16.8h.01" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
      </svg>
      Tour
    </button>
  );
}
