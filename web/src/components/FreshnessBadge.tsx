import { FRESHNESS_AMBER_MAX_MS, FRESHNESS_GREEN_MAX_MS } from "@shared/scoring-constants";
import { formatAge } from "../lib/time";

export function FreshnessBadge({
  lastConfirmedAt,
  now = Date.now(),
}: {
  lastConfirmedAt: number;
  now?: number;
}) {
  const age = Math.max(0, now - lastConfirmedAt);
  const tone =
    age <= FRESHNESS_GREEN_MAX_MS
      ? { wrap: "bg-emerald-50 text-emerald-800 ring-emerald-200", dot: "bg-emerald-500", label: "Fresh" }
      : age <= FRESHNESS_AMBER_MAX_MS
        ? { wrap: "bg-amber-50 text-amber-800 ring-amber-200", dot: "bg-amber-500", label: "Aging" }
        : { wrap: "bg-red-50 text-red-800 ring-red-200", dot: "bg-red-500", label: "Stale" };

  return (
    <span
      className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[11px] font-semibold ring-1 ring-inset ${tone.wrap}`}
      title={new Date(lastConfirmedAt).toLocaleString()}
    >
      <span className={`h-1.5 w-1.5 rounded-full ${tone.dot}`} aria-hidden="true" />
      <span className="sr-only">{tone.label}: </span>
      confirmed {formatAge(age)}
    </span>
  );
}
