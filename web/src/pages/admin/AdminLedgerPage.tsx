import { useEffect, useMemo, useState } from "react";
import { Card } from "../../components/Card";
import { Spinner } from "../../components/Spinner";
import { ErrorState } from "../../components/ErrorState";
import { EmptyState } from "../../components/EmptyState";
import { api } from "../../api";
import type { Event } from "@shared/contract";
import { eventSentence, isEventToday, shortId } from "../../lib/ledger";
import { formatDateTime } from "../../lib/time";
import { useToast } from "../../components/ToastProvider";
import { isDemoMode } from "../../lib/demo";

type LoadState = "idle" | "loading" | "refreshing" | "error";

function diffJson(value: unknown): string {
  return JSON.stringify(value ?? null, null, 2);
}

function Counter({ label, value, tone = "brand" }: { label: string; value: number; tone?: "brand" | "warm" | "green" }) {
  const toneCls =
    tone === "warm"
      ? "text-warm-700 bg-warm-50 ring-warm-200"
      : tone === "green"
        ? "text-emerald-700 bg-emerald-50 ring-emerald-200"
        : "text-brand-700 bg-brand-50 ring-brand-200";
  return (
    <div className="rounded-2xl border border-sand-200 bg-white p-4 shadow-card">
      <div className={`inline-flex rounded-lg px-2 py-1 text-[11px] font-semibold uppercase tracking-wide ring-1 ring-inset ${toneCls}`}>
        {label}
      </div>
      <p className="mt-3 text-3xl font-bold tracking-tight text-brand-900">{value}</p>
    </div>
  );
}

export function AdminLedgerPage() {
  const { notifyError } = useToast();
  const [events, setEvents] = useState<Event[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [state, setState] = useState<LoadState>("idle");
  const [error, setError] = useState<string | null>(null);
  const [autoRefresh, setAutoRefresh] = useState(true);
  const [typeFilter, setTypeFilter] = useState("ALL");
  const [entityFilter, setEntityFilter] = useState("ALL");
  const [query, setQuery] = useState("");

  async function loadFirstPage(mode: "loading" | "refreshing" = "loading") {
    setState(mode);
    setError(null);
    try {
      const res = await api.getLedger({ limit: 50 });
      setEvents(res.events);
      setNextCursor(res.nextCursor);
      setState("idle");
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Failed to load ledger";
      setError(msg);
      setState("error");
      if (mode === "refreshing") notifyError(err);
    }
  }

  async function loadMore() {
    if (!nextCursor) return;
    try {
      const res = await api.getLedger({ limit: 50, cursor: nextCursor });
      setEvents((prev) => {
        const seen = new Set(prev.map((e) => e.id));
        return [...prev, ...res.events.filter((e) => !seen.has(e.id))];
      });
      setNextCursor(res.nextCursor);
    } catch (err) {
      notifyError(err);
    }
  }

  useEffect(() => {
    void loadFirstPage("loading");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!autoRefresh) return;
    const id = window.setInterval(() => {
      void loadFirstPage("refreshing");
    }, 10000);
    return () => window.clearInterval(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoRefresh]);

  const eventTypes = useMemo(() => {
    const set = new Set<string>();
    for (const e of events) set.add(e.type);
    return Array.from(set).sort();
  }, [events]);

  const entityIds = useMemo(() => {
    const set = new Set<string>();
    for (const e of events) set.add(e.entityId);
    return Array.from(set).sort().slice(0, 80);
  }, [events]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return events.filter((e) => {
      if (typeFilter !== "ALL" && e.type !== typeFilter) return false;
      if (entityFilter !== "ALL" && e.entityId !== entityFilter) return false;
      if (!q) return true;
      const hay = `${e.type} ${e.actor} ${e.entityId} ${eventSentence(e)}`.toLowerCase();
      return hay.includes(q);
    });
  }, [events, typeFilter, entityFilter, query]);

  const counters = useMemo(() => {
    const eventsToday = events.filter((e) => isEventToday(e.ts)).length;
    const conflictsPrevented = events.filter((e) => e.type === "CONFLICT_PREVENTED").length;
    const holdsExpired = events.filter((e) => e.type === "HOLD_EXPIRED" || e.type === "OFFER_EXPIRED").length;
    return { eventsToday, conflictsPrevented, holdsExpired };
  }, [events]);

  return (
    <div className="space-y-4">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div>
          <h1 className="page-title">Ledger</h1>
          <p className="muted mt-1">Append-only audit trail. Newest first. Counters reflect loaded events.</p>
        </div>
        <div className="flex items-center gap-2">
          <label className="flex min-h-[44px] items-center gap-2 rounded-xl border border-sand-200 bg-white px-3 text-sm text-slate-700">
            <input
              type="checkbox"
              checked={autoRefresh}
              onChange={(e) => setAutoRefresh(e.target.checked)}
              aria-label="Auto-refresh ledger"
            />
            Auto-refresh
          </label>
          <button className="btn-secondary" onClick={() => void loadFirstPage("refreshing")} aria-label="Refresh ledger now">
            Refresh
          </button>
        </div>
      </div>

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        <Counter label="Events today" value={counters.eventsToday} tone="brand" />
        <Counter label="Conflicts prevented" value={counters.conflictsPrevented} tone="warm" />
        <Counter label="Holds expired" value={counters.holdsExpired} tone="green" />
      </div>

      <div data-tour="ledger">
      <Card
        title="Event timeline"
        subtitle="Human-readable actions, with raw before/after for audit."
        action={
          <div className="text-xs text-slate-600">
            {autoRefresh ? "Auto-refreshing every 10s" : "Auto-refresh off"}
          </div>
        }
      >
        <div className="mb-4 grid gap-3 md:grid-cols-[minmax(0,220px)_minmax(0,220px)_minmax(0,1fr)_auto]">
          <div>
            <label className="label" htmlFor="event-type-filter">Event type</label>
            <select
              id="event-type-filter"
              className="input"
              value={typeFilter}
              onChange={(e) => setTypeFilter(e.target.value)}
            >
              <option value="ALL">All event types</option>
              {eventTypes.map((t) => (
                <option key={t} value={t}>{t.replace(/_/g, " ")}</option>
              ))}
            </select>
          </div>
          <div>
            <label className="label" htmlFor="entity-filter">Entity</label>
            <select
              id="entity-filter"
              className="input"
              value={entityFilter}
              onChange={(e) => setEntityFilter(e.target.value)}
            >
              <option value="ALL">All entities</option>
              {entityIds.map((id) => (
                <option key={id} value={id}>{shortId(id)}</option>
              ))}
            </select>
          </div>
          <div>
            <label className="label" htmlFor="ledger-search">Search</label>
            <input
              id="ledger-search"
              className="input"
              type="search"
              placeholder="Search actor, type, entity, text..."
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
          </div>
          <div className="flex items-end">
            <button
              type="button"
              className="btn-secondary w-full md:w-auto"
              onClick={() => { setTypeFilter("ALL"); setEntityFilter("ALL"); setQuery(""); }}
            >
              Clear filters
            </button>
          </div>
        </div>

        {state === "loading" && events.length === 0 ? (
          <Spinner label="Loading ledger..." />
        ) : state === "error" && events.length === 0 ? (
          <ErrorState message={error ?? "Could not load ledger"} onRetry={() => void loadFirstPage("loading")} />
        ) : filtered.length === 0 ? (
          <EmptyState
            title="No events match"
            body={events.length === 0 ? "No ledger events yet." : "Try clearing filters to see more events."}
            action={events.length > 0 ? <button className="btn-secondary" onClick={() => { setTypeFilter("ALL"); setEntityFilter("ALL"); setQuery(""); }}>Clear filters</button> : undefined}
          />
        ) : (
          <div className="space-y-3">
            <p className="text-xs text-slate-600">
              Showing {filtered.length} of {events.length} loaded event{events.length === 1 ? "" : "s"}.
            </p>
            <ol className="space-y-3" aria-label="Ledger events">
              {filtered.map((e, index) => (
                <li key={e.id} className="relative rounded-xl border border-sand-200 bg-sand-50 px-4 py-3">
                  <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                    <div className="flex min-w-0 gap-3">
                      <div className="flex flex-col items-center">
                        <span className="mt-1 h-2.5 w-2.5 rounded-full bg-brand-600" aria-hidden="true" />
                        {index < filtered.length - 1 && <span className="mt-1 w-px flex-1 bg-sand-200" aria-hidden="true" />}
                      </div>
                      <div className="min-w-0">
                        <p className="text-sm font-semibold text-brand-900">{eventSentence(e)}</p>
                        <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-slate-600">
                          <span className="inline-flex items-center rounded-full bg-white px-2 py-0.5 font-medium text-slate-700 ring-1 ring-inset ring-sand-200">
                            {e.type.replace(/_/g, " ")}
                          </span>
                          <span>Actor: {e.actor}</span>
                          <span className="text-slate-400" aria-hidden="true">•</span>
                          <span title={e.entityId}>Entity: {shortId(e.entityId)}</span>
                        </div>
                      </div>
                    </div>
                    <div className="shrink-0 pl-5 text-xs text-slate-600 sm:pl-0 sm:text-right">
                      <time dateTime={new Date(e.ts).toISOString()}>{formatDateTime(e.ts)}</time>
                    </div>
                  </div>

                  {!isDemoMode() && (
                  <details className="mt-3 rounded-lg border border-sand-200 bg-white">
                    <summary className="flex min-h-[44px] cursor-pointer list-none items-center justify-between gap-2 px-3 py-2 text-sm font-medium text-brand-800">
                      <span>View before/after JSON</span>
                      <span className="text-xs text-slate-600">Tap to expand</span>
                    </summary>
                    <div className="grid gap-3 border-t border-sand-200 p-3 md:grid-cols-2">
                      <div>
                        <p className="mb-1 text-[11px] font-semibold uppercase tracking-wide text-slate-600">Before</p>
                        <pre className="overflow-x-auto rounded-lg bg-sand-50 p-3 text-xs text-slate-700 ring-1 ring-inset ring-sand-200">{diffJson(e.before)}</pre>
                      </div>
                      <div>
                        <p className="mb-1 text-[11px] font-semibold uppercase tracking-wide text-slate-600">After</p>
                        <pre className="overflow-x-auto rounded-lg bg-sand-50 p-3 text-xs text-slate-700 ring-1 ring-inset ring-sand-200">{diffJson(e.after)}</pre>
                      </div>
                    </div>
                  </details>
                  )}
                </li>
              ))}
            </ol>

            {nextCursor && (
              <div className="pt-2">
                <button className="btn-secondary w-full sm:w-auto" onClick={() => void loadMore()}>
                  Load more events
                </button>
              </div>
            )}
          </div>
        )}
      </Card>
      </div>
    </div>
  );
}
