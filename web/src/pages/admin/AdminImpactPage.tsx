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

const TONE_STYLES: Record<ImpactCounterDef["tone"], { icon: string; bar: string }> = {
  green: { icon: "bg-emerald-50 text-emerald-700 ring-emerald-200", bar: "bg-emerald-500" },
  brand: { icon: "bg-brand-50 text-brand-700 ring-brand-200", bar: "bg-brand-500" },
  warm: { icon: "bg-warm-50 text-warm-700 ring-warm-200", bar: "bg-warm-500" },
};

function CounterGlyph({ kind }: { kind: ImpactCounterDef["key"] }) {
  const common = {
    width: 20,
    height: 20,
    viewBox: "0 0 24 24",
    fill: "none",
    stroke: "currentColor",
    strokeWidth: 1.9,
    strokeLinecap: "round" as const,
    strokeLinejoin: "round" as const,
    "aria-hidden": true,
  };
  switch (kind) {
    case "itemsDelivered":
      return (
        <svg {...common}>
          <path d="M3 9.5 12 4l9 5.5v5L12 20l-9-5.5v-5z" />
          <path d="m3 9.5 9 5.5 9-5.5M12 15v5" />
        </svg>
      );
    case "sheltersServed":
      return (
        <svg {...common}>
          <path d="M3 11.5 12 4l9 7.5" />
          <path d="M5.5 10v10h13V10" />
          <path d="M10 20v-5h4v5" />
        </svg>
      );
    case "conflictsPrevented":
      return (
        <svg {...common}>
          <path d="M12 3 5 6v5c0 4.5 3 8.4 7 10 4-1.6 7-5.5 7-10V6l-7-3z" />
          <path d="m9 12 2 2 4-4" />
        </svg>
      );
    case "reroutesHandled":
      return (
        <svg {...common}>
          <path d="M4 7h7a5 5 0 0 1 0 10H8" />
          <path d="M11 14l-3 3 3 3" />
          <path d="M20 7h-4" />
        </svg>
      );
  }
}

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
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4" aria-label="Impact counters" data-tour="impact-stats">
            {COUNTERS.map((counter) => {
              const tone = TONE_STYLES[counter.tone];
              return (
                <section
                  key={counter.key}
                  className="stat-card"
                  aria-label={counter.label}
                  data-impact-counter={counter.key}
                >
                  <span className={`absolute inset-x-0 top-0 h-1 ${tone.bar} opacity-80`} aria-hidden="true" />
                  <span
                    className={`inline-flex h-10 w-10 items-center justify-center rounded-xl ring-1 ring-inset ${tone.icon}`}
                    aria-hidden="true"
                  >
                    <CounterGlyph kind={counter.key} />
                  </span>
                  <p className="mt-3 font-display text-4xl font-extrabold tracking-tight text-brand-900 lg:text-5xl">
                    <CountUp value={stats[counter.key]} />
                  </p>
                  <p className="mt-1 text-sm font-semibold text-brand-900">{counter.label}</p>
                  <p className="mt-0.5 text-xs leading-relaxed text-slate-600">{counter.helper}</p>
                </section>
              );
            })}
          </div>

          <div data-tour="impact-summary">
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
          </div>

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
