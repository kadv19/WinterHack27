import { useMemo } from "react";
import { Link } from "react-router-dom";
import { Card } from "../../components/Card";
import { LazyMapView as MapView, type MapMarker } from "../../components/LazyMapView";
import { Spinner } from "../../components/Spinner";
import { ErrorState } from "../../components/ErrorState";
import { EmptyState } from "../../components/EmptyState";
import { ForecastPanel } from "../../components/ForecastPanel";
import { StatusPill } from "../../components/StatusPill";
import { FreshnessBadge } from "../../components/FreshnessBadge";
import { usePoll } from "../../hooks/usePoll";
import { api } from "../../api";
import { buildFixtures } from "@shared/fixtures";
import { formatDateTime } from "../../lib/time";
import { itemTypeIcon, itemTypeLabel, sizeLabel } from "../../lib/bundles";
import type { Bundle, Need } from "@shared/contract";

function getFixtures() {
  return buildFixtures({
    centerLat: Number(import.meta.env.VITE_SEED_CENTER_LAT || 12.9716),
    centerLng: Number(import.meta.env.VITE_SEED_CENTER_LNG || 77.5946),
    now: Date.now(),
  });
}

function Stat({ label, value, tone = "brand" }: { label: string; value: number | string; tone?: "brand" | "warm" | "green" }) {
  const toneCls = tone === "warm" ? "text-warm-700 bg-warm-50" : tone === "green" ? "text-emerald-700 bg-emerald-50" : "text-brand-700 bg-brand-50";
  return (
    <div className="card">
      <div className={`inline-flex rounded-lg px-2 py-1 text-[11px] font-semibold uppercase tracking-wide ${toneCls}`}>{label}</div>
      <p className="mt-3 text-3xl font-bold tracking-tight text-brand-900">{value}</p>
    </div>
  );
}

function stockColor(totalQty: number): string {
  if (totalQty <= 0) return "#dc2626"; // red
  if (totalQty < 30) return "#d97706"; // amber
  return "#059669"; // green
}

function needColor(unmet: number): string {
  if (unmet <= 0) return "#059669"; // covered
  if (unmet < 20) return "#d97706"; // moderate
  return "#dc2626"; // urgent/unmet
}

function groupByPoint(bundles: Bundle[]) {
  const map = new Map<string, Bundle[]>();
  for (const b of bundles) {
    const arr = map.get(b.pointId) ?? [];
    arr.push(b);
    map.set(b.pointId, arr);
  }
  return map;
}

function unmetForShelter(needs: Need[], shelterId: string): number {
  return needs
    .filter((n) => n.shelterId === shelterId)
    .reduce((sum, n) => sum + Math.max(0, n.qtyNeeded - n.qtyAllocated), 0);
}

export function AdminHomePage() {
  const fixtures = useMemo(() => getFixtures(), []);
  const statsQ = usePoll(() => api.getImpactStats(), 20000);
  const bundlesQ = usePoll(() => api.listBundles({}), 15000);
  const needsQ = usePoll(() => api.listNeeds({}), 15000);

  const bundles = bundlesQ.data?.bundles ?? [];
  const needs = needsQ.data?.needs ?? [];
  const byPoint = useMemo(() => groupByPoint(bundles), [bundles]);

  const markers: MapMarker[] = useMemo(() => {
    const maxUnmet = Math.max(
      1,
      ...fixtures.locations.filter((l) => l.type === "SHELTER").map((l) => unmetForShelter(needs, l.id)),
    );
    return fixtures.locations.map((l) => {
      if (l.type === "SHELTER") {
        const unmet = unmetForShelter(needs, l.id);
        return {
          id: l.id,
          kind: "shelter" as const,
          lat: l.lat,
          lng: l.lng,
          label: l.name,
          color: needColor(unmet),
          badge: unmet > 0 ? `${unmet} unmet` : "covered",
          weight: Math.min(1, unmet / maxUnmet),
        };
      }
      if (l.type === "HUB") {
        const total = (byPoint.get(l.id) ?? []).reduce((s, b) => s + b.qty, 0);
        return {
          id: l.id,
          kind: "hub" as const,
          lat: l.lat,
          lng: l.lng,
          label: l.name,
          color: stockColor(total),
          badge: `${total} in stock`,
        };
      }
      const pointBundles = byPoint.get(l.id) ?? [];
      const total = pointBundles.reduce((s, b) => s + b.qty, 0);
      return {
        id: l.id,
        kind: "point" as const,
        lat: l.lat,
        lng: l.lng,
        label: l.name,
        color: stockColor(total),
        badge: `${total} in stock`,
      };
    });
  }, [fixtures.locations, needs, byPoint]);

  const pointLocations = fixtures.locations.filter((l) => l.type === "POINT" || l.type === "HUB");

  return (
    <div className="space-y-4">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div>
          <h1 className="page-title">Operations overview</h1>
          <p className="muted mt-1">Live view of stock, unmet need, and dispatch activity.</p>
        </div>
        <div className="flex flex-wrap gap-2 self-start">
          <Link className="btn-secondary" to="/admin/impact">
            Impact
          </Link>
          <Link className="btn-secondary" to="/admin/ledger">
            Open ledger
          </Link>
        </div>
      </div>

      {statsQ.loading && !statsQ.data ? (
        <Spinner label="Loading stats..." />
      ) : statsQ.error && !statsQ.data ? (
        <ErrorState message={statsQ.error.message} onRetry={() => void statsQ.refresh()} />
      ) : statsQ.data ? (
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-5">
          <Stat label="Items delivered" value={statsQ.data.itemsDelivered} tone="green" />
          <Stat label="Shelters served" value={statsQ.data.sheltersServed} tone="brand" />
          <Stat label="Double-claims prevented" value={statsQ.data.conflictsPrevented} tone="warm" />
          <Stat label="Reroutes handled" value={statsQ.data.reroutesHandled} tone="brand" />
          <Stat label="Holds expired" value={statsQ.data.holdsExpired} tone="warm" />
        </div>
      ) : null}

      <div className="grid gap-4 xl:grid-cols-[1.35fr_1fr]">
        <Card title="Network map" subtitle="All collection points and shelters, color-coded by stock / unmet need.">
          <MapView markers={markers} height={360} />
          <div className="mt-3 flex flex-wrap gap-x-4 gap-y-2 text-xs text-slate-600">
            <span className="inline-flex items-center gap-1.5"><span className="h-2.5 w-2.5 rounded-sm bg-[#059669]" />Stock/covered (healthy)</span>
            <span className="inline-flex items-center gap-1.5"><span className="h-2.5 w-2.5 rounded-sm bg-[#d97706]" />Low stock / moderate unmet need</span>
            <span className="inline-flex items-center gap-1.5"><span className="h-2.5 w-2.5 rounded-sm bg-[#dc2626]" />No stock / high unmet need</span>
            <span className="inline-flex items-center gap-1.5"><span className="h-2.5 w-2.5 rounded-sm bg-[#0f8f83]" />Hub / distribution center</span>
          </div>
          <p className="mt-2 text-xs text-slate-600">Tap markers for name and stock/unmet summary.</p>
        </Card>

        <Card title="Inventory by collection point" subtitle="Live bundle counts grouped by point.">
          {bundlesQ.loading && !bundlesQ.data ? (
            <Spinner label="Loading inventory..." />
          ) : bundlesQ.error && !bundlesQ.data ? (
            <ErrorState message={bundlesQ.error.message} onRetry={() => void bundlesQ.refresh()} />
          ) : bundles.length === 0 ? (
            <EmptyState title="No inventory yet" body="Bundles logged by leads will appear here." />
          ) : (
            <div className="space-y-4">
              {pointLocations.map((point) => {
                const pointBundles = (byPoint.get(point.id) ?? []).slice().sort((a, b) => {
                  if (a.status !== b.status) return a.status.localeCompare(b.status);
                  return a.lastConfirmedAt - b.lastConfirmedAt;
                });
                const total = pointBundles.reduce((s, b) => s + b.qty, 0);
                return (
                  <section key={point.id} aria-label={`${point.name} inventory`}>
                    <div className="mb-2 flex items-center justify-between gap-2">
                      <div>
                        <h3 className="text-sm font-semibold text-brand-900">{point.name}</h3>
                        <p className="text-xs text-slate-600">{point.type === "HUB" ? "Hub / distribution center" : "Collection point"}</p>
                      </div>
                      <span className="inline-flex items-center rounded-full bg-sand-100 px-2.5 py-1 text-xs font-semibold text-slate-700 ring-1 ring-inset ring-sand-200">
                        {total} items
                      </span>
                    </div>
                    {pointBundles.length === 0 ? (
                      <p className="rounded-xl border border-dashed border-sand-200 bg-sand-50 px-3 py-3 text-sm text-slate-600">No bundles at this point.</p>
                    ) : (
                      <div className="overflow-x-auto rounded-xl border border-sand-200">
                        <table className="min-w-full divide-y divide-sand-200 text-left text-sm">
                          <thead className="bg-sand-50 text-xs uppercase tracking-wide text-slate-600">
                            <tr>
                              <th className="px-3 py-2 font-semibold">Item</th>
                              <th className="px-3 py-2 font-semibold">Size</th>
                              <th className="px-3 py-2 font-semibold">Qty</th>
                              <th className="px-3 py-2 font-semibold">Status</th>
                              <th className="px-3 py-2 font-semibold">Freshness</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-sand-100 bg-white">
                            {pointBundles.map((b) => (
                              <tr key={b.bundleId}>
                                <td className="px-3 py-2 font-medium text-brand-900">
                                  <span className="mr-2" aria-hidden="true">{itemTypeIcon(b.itemType)}</span>
                                  {itemTypeLabel(b.itemType)}
                                </td>
                                <td className="px-3 py-2 text-slate-700">{sizeLabel(b.size)}</td>
                                <td className="px-3 py-2 font-semibold text-brand-900">{b.qty}</td>
                                <td className="px-3 py-2"><StatusPill status={b.status} /></td>
                                <td className="px-3 py-2"><FreshnessBadge lastConfirmedAt={b.lastConfirmedAt} /></td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    )}
                  </section>
                );
              })}
            </div>
          )}
        </Card>
      </div>

      <ForecastPanel />

      <Card title="Recent activity" subtitle="Latest ledger events. Open full ledger for filters and JSON diff.">
        {/* Lightweight inline preview via ledger hook-free fetch through poll */}
        <RecentLedgerPreview />
      </Card>

      {statsQ.data?.summary && (
        <Card>
          <p className="text-sm text-brand-900"><span className="font-semibold">Impact:</span> {statsQ.data.summary}</p>
        </Card>
      )}
    </div>
  );
}

function RecentLedgerPreview() {
  const ledgerQ = usePoll(() => api.getLedger({ limit: 6 }), 12000);
  if (ledgerQ.loading && !ledgerQ.data) return <Spinner label="Loading recent events..." />;
  if (ledgerQ.error && !ledgerQ.data) return <ErrorState message={ledgerQ.error.message} onRetry={() => void ledgerQ.refresh()} />;
  const events = ledgerQ.data?.events ?? [];
  if (events.length === 0) return <p className="text-sm text-slate-600">No events yet.</p>;
  return (
    <div className="space-y-2">
      {events.map((e) => (
        <div key={e.id} className="flex flex-col gap-1 rounded-xl border border-sand-200 bg-sand-50 px-3 py-2.5 sm:flex-row sm:items-start sm:justify-between">
          <div className="min-w-0">
            <p className="text-sm font-semibold text-brand-900">{e.type.replace(/_/g, " ")}</p>
            <p className="mt-0.5 text-xs text-slate-600">Actor: {e.actor}</p>
          </div>
          <span className="shrink-0 text-[11px] text-slate-600">{formatDateTime(e.ts)}</span>
        </div>
      ))}
      <div className="pt-1">
        <Link className="inline-flex min-h-[44px] items-center text-sm font-semibold text-brand-700 underline decoration-brand-200 underline-offset-4" to="/admin/ledger">
          View full ledger
        </Link>
      </div>
    </div>
  );
}
