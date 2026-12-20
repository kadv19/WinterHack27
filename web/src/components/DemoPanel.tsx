import { useMemo, useState } from "react";
import { api } from "../api";
import { useAuth } from "../auth/AuthContext";
import { isDemoMode, notifyDataChanged } from "../lib/demo";
import { actionsForRole, type DemoActionDef } from "../lib/demoDriver";
import { resetMockState } from "../mock/mockApi";
import { useToast } from "./ToastProvider";

/**
 * VITE_DEMO=true presenter panel. Buttons call the real API routes (through the
 * API client); nothing is pre-filled or mutated directly.
 */
export function DemoPanel() {
  const { user, isMock } = useAuth();
  const { push } = useToast();
  // Phones start collapsed to a small floating button so the panel never hides
  // the cards underneath; desktop starts expanded for the presenter.
  const [open, setOpen] = useState(() =>
    typeof window === "undefined" || typeof window.matchMedia !== "function"
      ? true
      : window.matchMedia("(min-width: 768px)").matches,
  );
  const [busyId, setBusyId] = useState<string | null>(null);
  const [status, setStatus] = useState<string | null>(null);
  const actions = useMemo(() => actionsForRole(user?.role, isMock), [user?.role, isMock]);

  if (!isDemoMode() || !user || actions.length === 0) return null;

  async function runAction(action: DemoActionDef) {
    if (busyId) return;
    setBusyId(action.id);
    setStatus(null);
    try {
      const message = await action.run(api);
      setStatus(message);
      push({ tone: "success", title: action.label, message });
      notifyDataChanged();
    } catch (err) {
      const message = err instanceof Error ? err.message : "Action failed";
      setStatus(message);
      push({ tone: "error", title: `${action.label} failed`, message });
    } finally {
      setBusyId(null);
    }
  }

  function resetDemo() {
    resetMockState();
    setStatus("Demo data reset.");
    notifyDataChanged();
  }

  if (!open) {
    return (
      <button
        type="button"
        data-demo-panel
        aria-label="Open demo driver controls"
        className="fixed bottom-20 right-3 z-40 inline-flex min-h-[44px] items-center gap-1.5 rounded-full border border-brand-200 bg-white px-3 text-xs font-bold uppercase tracking-wide text-brand-800 shadow-lg md:bottom-4 md:right-4"
        onClick={() => setOpen(true)}
      >
        <span aria-hidden="true">▸</span> Demo
      </button>
    );
  }

  return (
    <aside
      aria-label="Demo driver controls"
      data-demo-panel
      className="fixed bottom-20 right-3 z-40 w-[min(19rem,calc(100vw-1.5rem))] md:bottom-4 md:right-4"
    >
      <div className="rounded-2xl border border-brand-200 bg-white shadow-xl">
        <div className="flex items-center justify-between gap-2 px-3 py-2">
          <p className="text-xs font-bold uppercase tracking-wide text-brand-800">
            Demo driver
          </p>
          <button
            type="button"
            className="inline-flex min-h-[44px] items-center rounded-lg border border-sand-200 px-3 text-xs font-semibold text-brand-800 hover:bg-sand-50"
            aria-controls="demo-panel-body"
            onClick={() => setOpen(false)}
          >
            Hide
          </button>
        </div>

        <div
          id="demo-panel-body"
          className="max-h-[calc(100dvh-9rem)] space-y-2 overflow-y-auto border-t border-sand-200 px-3 py-2.5"
        >
            <div className="grid grid-cols-2 gap-1.5">
              {actions.map((action) => (
                <button
                  key={action.id}
                  type="button"
                  title={action.description}
                  className="min-h-[44px] rounded-xl bg-brand-700 px-2 py-1.5 text-xs font-semibold text-white transition hover:bg-brand-800 disabled:cursor-not-allowed disabled:opacity-60"
                  onClick={() => void runAction(action)}
                  disabled={!!busyId}
                >
                  {busyId === action.id ? "Working…" : action.label}
                </button>
              ))}
            </div>
            {isMock && (
              <button
                type="button"
                className="min-h-[44px] w-full rounded-xl border border-sand-200 bg-white px-2 py-1.5 text-xs font-semibold text-brand-800 hover:bg-sand-50 disabled:opacity-60"
                onClick={resetDemo}
                disabled={!!busyId}
              >
                Reset demo data
              </button>
            )}
            {status && (
              <p className="rounded-lg bg-sand-50 px-2 py-1.5 text-xs text-slate-700" role="status" aria-live="polite">
                {status}
              </p>
            )}
            <p className="text-[11px] leading-snug text-slate-600">
              Calls the same API as the buttons on screen. {isMock ? "Mock backend is shared across tabs on this browser." : "Actions match your signed-in role."}
            </p>
        </div>
      </div>
    </aside>
  );
}
