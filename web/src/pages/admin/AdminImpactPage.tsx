import { Link } from "react-router-dom";
import { api } from "../../api";
import { usePoll } from "../../hooks/usePoll";
import { Card } from "../../components/Card";
import { CountUp } from "../../components/CountUp";
import { Spinner } from "../../components/Spinner";
import { ErrorState } from "../../components/ErrorState";
import { EmptyState } from "../../components/EmptyState";
import { impactHasActivity, impactSummary } from "../../lib/impactSummary";

interface ImpactCounterDef {
  key: "itemsDelivered" | "sheltersServed" | "conflictsPrevented" | "reroutesHandled";
  label: string;
  helper: string;
  tone: "green" | "brand" | "warm";
}

const COUNTERS: readonly ImpactCounterDef[] = [
  {
    key: "itemsDelivered",
    label: "Items delivered",
    helper: "Blankets and jackets handed over to shelters.",
    tone: "green",
  },
  {
    key: "sheltersServed",
    label: "Shelters served",
    helper: "Shelters that received at least one delivery.",
    tone: "brand",
  },
  {
    key: "conflictsPrevented",
    label: "Double-claims prevented",
    helper: "Stale holds and duplicate claims rejected by the ledger.",
    tone: "warm",
  },
  {
    key: "reroutesHandled",
    label: "Reroutes handled",
    helper: "Driver decisions executed when a need changed mid-route.",
    tone: "brand",
  },
];

const TONE_LABEL: Record<ImpactCounterDef["tone"], string> = {
  green: "bg-emerald-50 text-emerald-800 ring-emerald-200",
  brand: "bg-brand-50 text-brand-800 ring-brand-200",
  warm: "bg-warm-50 text-warm-800 ring-warm-200",
};

export function AdminImpactPage() {
  const statsQ = usePoll(() => api.getImpactStats(), 15000);
  const stats = statsQ.data;
  const hasActivity = stats ? impactHasActivity(stats) : false;


  return (
    <div className="space-y-4">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div>
          <h1 className="page-title">Impact</h1>
          <p className="muted mt-1">
            Live counters from the ledger: what reached shelters, what the dispatcher prevented,
            and what it repaired on the road.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            className="btn-secondary"
            onClick={() => void statsQ.refresh()}
            disabled={statsQ.loading && !statsQ.data}
          >
            Refresh
          </button>
          <Link className="btn-secondary" to="/admin/ledger">
            Open ledger
          </Link>
        </div>
      </div>

      {statsQ.loading && !stats ? (
        <Card>
          <Spinner label="Loading impact statistics..." />
        </Card>
      ) : statsQ.error && !stats ? (
        <Card>
          <ErrorState
            title="Impact statistics unavailable"
            message={statsQ.error.message}
            onRetry={() => void statsQ.refresh()}
          />
        </Card>
      ) : stats ? (
        <>
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4" aria-label="Impact counters">
            {COUNTERS.map((counter) => (
              <section
                key={counter.key}
                className="card"
                aria-label={counter.label}
                data-impact-counter={counter.key}
              >
                <div
                  className={`inline-flex rounded-lg px-2 py-1 text-[11px] font-semibold uppercase tracking-wide ring-1 ring-inset ${TONE_LABEL[counter.tone]}`}
                >
                  {counter.label}
                </div>
                <p className="mt-3 text-4xl font-bold tracking-tight text-brand-900 lg:text-5xl">
                  <CountUp value={stats[counter.key]} />
                </p>
                <p className="mt-1 text-xs text-slate-600">{counter.helper}</p>
              </section>
            ))}
          </div>

          <Card title="Summary" subtitle="A plain-language read of the counters above.">
            <p className="text-base leading-relaxed text-brand-900" data-impact-summary>
              {impactSummary(stats)}
            </p>
            {stats.holdsExpired > 0 && (
              <p className="mt-3 text-xs text-slate-600">
                Holds expired without a wasted trip: {stats.holdsExpired.toLocaleString("en-IN")}.
              </p>
            )}
            <p className="mt-3 text-xs text-slate-600">
              Counters refresh automatically every 15 seconds, or tap Refresh now.
            </p>
          </Card>

          {!hasActivity && (
            <EmptyState
              title="No impact recorded yet"
              body="Once a volunteer accepts an offer and delivers items, these counters start moving. Double-claim rejections and reroute decisions are counted from the audit ledger."
              action={
                <Link className="btn-secondary" to="/admin">
                  Back to operations
                </Link>
              }
            />
          )}
        </>
      ) : null}
    </div>
  );
}
