import { useMemo, useState } from "react";
import type { ForecastItem } from "@shared/contract";
import { parseItemKey } from "@shared/contract";
import { api } from "../api";
import { usePoll } from "../hooks/usePoll";
import { Card } from "./Card";
import { Spinner } from "./Spinner";
import { ErrorState } from "./ErrorState";
import { EmptyState } from "./EmptyState";
import { itemTypeIcon, itemTypeLabel, sizeLabel } from "../lib/bundles";
import { locationName, shortLocationId } from "../lib/locations";

function itemLabel(itemKey: string): string {
  const parsed = parseItemKey(itemKey);
  if (!parsed) return itemKey;
  return `${itemTypeIcon(parsed.itemType)} ${itemTypeLabel(parsed.itemType)} · ${sizeLabel(parsed.size)}`;
}

function ForecastRow({ item, prepositionTourId }: { item: ForecastItem; prepositionTourId?: string }) {
  const [showSuggestion, setShowSuggestion] = useState(false);
  const shelterName = locationName(item.shelterId, `Shelter ${shortLocationId(item.shelterId)}`);
  const suggestion = item.prePosition;

  return (
    <li className="rounded-xl border border-sand-200 bg-sand-50 p-3">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="text-sm font-semibold text-brand-900">
            {itemLabel(item.itemKey)}
            <span className="font-normal text-slate-600"> · {shelterName}</span>
          </p>
          <p className="mt-1 text-sm text-slate-700">
            Predicted need: <span className="font-bold text-brand-900">{item.predictedQty}</span>{" "}
            <span className="text-xs uppercase tracking-wide text-slate-600">· {item.confidence} confidence</span>
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {item.simulated && (
            <span className="inline-flex items-center rounded-full bg-amber-50 px-2.5 py-1 text-[11px] font-semibold uppercase tracking-wide text-amber-900 ring-1 ring-inset ring-amber-200">
              simulated history
            </span>
          )}
          <button
            type="button"
            data-tour={prepositionTourId}
            className="btn-secondary min-h-[40px] px-3 py-1.5 text-xs"
            onClick={() => setShowSuggestion((prev) => !prev)}
            aria-expanded={showSuggestion}
          >
            {showSuggestion ? "Hide suggestion" : "Pre-position"}
          </button>
        </div>
      </div>
      <p className="mt-2 text-sm text-slate-700">{item.why}</p>
      {showSuggestion && (
        <div className="mt-2 rounded-lg border border-brand-200 bg-white px-3 py-2 text-sm text-brand-900" role="status">
          {suggestion ? suggestion.text : "No pre-position suggestion for this item."}
          <p className="mt-1 text-xs text-slate-600">Suggestion only — nothing is moved automatically.</p>
        </div>
      )}
    </li>
  );
}

export function ForecastPanel({
  shelterId,
  tourId,
  prepositionTourId,
}: {
  shelterId?: string;
  tourId?: string;
  prepositionTourId?: string;
}) {
  const query = useMemo(() => (shelterId ? { shelterId } : undefined), [shelterId]);
  const forecastQ = usePoll(() => api.getForecast(query), 30000);
  const items = forecastQ.data ?? [];

  return (
    <div data-tour={tourId}>
    <Card
      title="Forecast"
      subtitle="Predicted need for the next cold period. Suggestions only — pre-positioning never mutates stock or needs."
    >
      {forecastQ.loading && !forecastQ.data ? (
        <Spinner label="Loading forecast..." />
      ) : forecastQ.error && !forecastQ.data ? (
        <ErrorState message={forecastQ.error.message} onRetry={() => void forecastQ.refresh()} />
      ) : items.length === 0 ? (
        <EmptyState
          title="No forecast yet"
          body="Forecast predictions will appear once needs and shelter history are available."
        />
      ) : (
        <ul className="space-y-3">
          {items.map((item, index) => (
            <ForecastRow
              key={`${item.shelterId}-${item.itemKey}`}
              item={item}
              prepositionTourId={index === 0 ? prepositionTourId : undefined}
            />
          ))}
        </ul>
      )}
    </Card>
    </div>
  );
}
