import { useEffect, useMemo, useState, type FormEvent } from "react";
import { Card } from "../../components/Card";
import { LazyMapView as MapView, type MapMarker } from "../../components/LazyMapView";
import { Spinner } from "../../components/Spinner";
import { ErrorState } from "../../components/ErrorState";
import { EmptyState } from "../../components/EmptyState";
import { StatusPill } from "../../components/StatusPill";
import { FreshnessBadge } from "../../components/FreshnessBadge";
import { BottomSheet } from "../../components/BottomSheet";
import { QtyStepper } from "../../components/QtyStepper";
import { ChipGroup, SegmentedControl } from "../../components/SegmentedControl";
import { ForecastPanel } from "../../components/ForecastPanel";
import { usePoll } from "../../hooks/usePoll";
import { useCountdown } from "../../hooks/useCountdown";
import { api, ConflictError } from "../../api";
import { buildFixtures } from "@shared/fixtures";
import { useToast } from "../../components/ToastProvider";
import type { Bundle, ItemType, Size } from "@shared/contract";
import {
  groupBundlesByStatus,
  isStaleBundle,
  itemTypeIcon,
  itemTypeLabel,
  sizeLabel,
} from "../../lib/bundles";
import { formatDateTime } from "../../lib/time";
import { isDemoMode } from "../../lib/demo";

function getFixtures() {
  return buildFixtures({
    centerLat: Number(import.meta.env.VITE_SEED_CENTER_LAT || 12.9716),
    centerLng: Number(import.meta.env.VITE_SEED_CENTER_LNG || 77.5946),
    now: Date.now(),
  });
}

const ITEM_TYPE_OPTIONS = [
  { value: "blanket" as const, label: "🛏️ Blanket" },
  { value: "jacket" as const, label: "🧥 Jacket" },
];
const SIZE_OPTIONS = [
  { value: "child" as const, label: "Child" },
  { value: "adult" as const, label: "Adult" },
  { value: "xl" as const, label: "XL" },
  { value: "one-size" as const, label: "One size" },
];

function HeldCountdown({ holdUntil }: { holdUntil?: number }) {
  const { label, expired } = useCountdown(holdUntil);
  if (!holdUntil) return null;
  return (
    <span
      className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[11px] font-semibold ring-1 ring-inset ${
        expired ? "bg-red-50 text-red-800 ring-red-200" : "bg-amber-50 text-amber-800 ring-amber-200"
      }`}
      aria-label={expired ? "Hold expired" : `Hold expires in ${label}`}
    >
      <span className={`h-1.5 w-1.5 rounded-full ${expired ? "bg-red-500" : "bg-amber-500"}`} aria-hidden="true" />
      {expired ? "Hold expired" : `Hold expires in ${label}`}
    </span>
  );
}

function isBundle(value: unknown): value is Bundle {
  if (!value || typeof value !== "object") return false;
  const v = value as Record<string, unknown>;
  return typeof v.bundleId === "string" && typeof v.qty === "number" && typeof v.lastConfirmedAt === "number";
}

export function LeadHomePage() {
  const { push, notifyError } = useToast();
  const fixtures = useMemo(() => getFixtures(), []);
  const point = fixtures.locations.find((l) => l.type === "POINT") ?? fixtures.locations[0]!;
  const [showAdd, setShowAdd] = useState(false);
  const [itemType, setItemType] = useState<ItemType>("blanket");
  const [size, setSize] = useState<Size>("adult");
  const [qty, setQty] = useState(10);
  const [addBusy, setAddBusy] = useState(false);
  const [confirming, setConfirming] = useState<Bundle | null>(null);
  const [confirmQty, setConfirmQty] = useState(0);
  const [confirmBusy, setConfirmBusy] = useState(false);
  const [confirmConflict, setConfirmConflict] = useState<{ message: string; suggestion?: string; freshQty?: number } | null>(null);
  const [simulateConflict, setSimulateConflict] = useState(false);
  const [optimisticBundles, setOptimisticBundles] = useState<Bundle[]>([]);
  const [now, setNow] = useState(Date.now());

  const bundlesQ = usePoll(() => api.listBundles({ pointId: point.id }), 3000);

  useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), 30000);
    return () => window.clearInterval(id);
  }, []);

  // Reconcile optimistic rows once server data is present.
  useEffect(() => {
    if (!bundlesQ.data) return;
    setOptimisticBundles((prev) =>
      prev.filter((o) => !bundlesQ.data!.bundles.some((b) => b.bundleId === o.bundleId)),
    );
  }, [bundlesQ.data]);

  const serverBundles = bundlesQ.data?.bundles ?? [];
  const bundles = useMemo(() => {
    const seen = new Set<string>();
    const merged: Bundle[] = [];
    for (const b of [...optimisticBundles, ...serverBundles]) {
      if (seen.has(b.bundleId)) continue;
      seen.add(b.bundleId);
      merged.push(b);
    }
    return merged;
  }, [optimisticBundles, serverBundles]);

  const grouped = useMemo(() => groupBundlesByStatus(bundles), [bundles]);
  const staleBundles = useMemo(() => bundles.filter((b) => isStaleBundle(b, now)), [bundles, now]);

  const markers: MapMarker[] = fixtures.locations
    .filter((l) => l.type === "POINT" || l.type === "HUB" || l.type === "SHELTER")
    .map((l) => ({
      id: l.id,
      kind: l.type === "HUB" ? "hub" : l.type === "SHELTER" ? "shelter" : "point",
      lat: l.lat,
      lng: l.lng,
      label: l.name,
    }));

  function openConfirm(bundle: Bundle) {
    setConfirming(bundle);
    setConfirmQty(bundle.qty);
    setConfirmConflict(null);
  }

  async function onCreate(e: FormEvent) {
    e.preventDefault();
    if (addBusy) return;
    const tempId = `temp-${Date.now()}-${Math.random().toString(16).slice(2)}`;
    const temp: Bundle = {
      bundleId: tempId,
      pointId: point.id,
      itemType,
      size,
      qty,
      status: "AVAILABLE",
      lastConfirmedAt: Date.now(),
      createdAt: Date.now(),
      simulated: true,
    };
    setAddBusy(true);
    setOptimisticBundles((prev) => [temp, ...prev]);
    setShowAdd(false);
    try {
      const created = await api.createBundle({ pointId: point.id, itemType, size, qty });
      setOptimisticBundles((prev) => prev.map((b) => (b.bundleId === tempId ? created : b)));
      push({
        tone: "success",
        title: "Bundle logged",
        message: `${created.qty} ${sizeLabel(created.size).toLowerCase()} ${created.itemType}(s) added to ${point.name}.`,
      });
      setQty(10);
      await bundlesQ.refresh();
    } catch (err) {
      setOptimisticBundles((prev) => prev.filter((b) => b.bundleId !== tempId));
      notifyError(err);
    } finally {
      setAddBusy(false);
    }
  }

  async function onConfirmSubmit(e: FormEvent) {
    e.preventDefault();
    if (!confirming || confirmBusy) return;
    setConfirmBusy(true);
    setConfirmConflict(null);
    try {
      const updated = await api.confirmBundle(
        confirming.bundleId,
        { qty: confirmQty },
        { simulateConflict },
      );
      push({
        tone: "success",
        title: "Count confirmed",
        message: `${updated.qty} ${updated.itemType}(s) confirmed. Freshness is now up to date.`,
      });
      setConfirming(null);
      await bundlesQ.refresh();
    } catch (err) {
      if (err instanceof ConflictError) {
        const freshQty = isBundle(err.fresh) ? err.fresh.qty : undefined;
        const suggestion = typeof err.suggestion === "string" ? err.suggestion : undefined;
        setConfirmConflict({
          message: err.message,
          suggestion,
          freshQty,
        });
        if (isBundle(err.fresh)) {
          setConfirming(err.fresh);
          setConfirmQty(err.fresh.qty);
        }
        notifyError(err);
        await bundlesQ.refresh();
      } else {
        notifyError(err);
      }
    } finally {
      setConfirmBusy(false);
    }
  }

  const diff = confirming ? confirmQty - confirming.qty : 0;

  return (
    <div className="space-y-4 pb-20 sm:pb-0">
      <div className="flex items-start justify-between gap-3">
        <div>
          <h1 className="page-title">Collection point</h1>
          <p className="muted mt-1">
            {point.name} · log incoming bundles and confirm counts. Updates every 3s.
          </p>
        </div>
        {!isDemoMode() && (
          <label className="flex min-h-[44px] items-center gap-2 rounded-xl border border-sand-200 bg-white px-3 text-xs text-slate-600">
            <input
              type="checkbox"
              checked={simulateConflict}
              onChange={(e) => setSimulateConflict(e.target.checked)}
              aria-label="Simulate 409 conflict on confirm"
            />
            Simulate 409
          </label>
        )}
      </div>

      {staleBundles.length > 0 && (
        <div className="rounded-2xl border border-red-200 bg-red-50 px-4 py-3 text-red-900">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
            <div>
              <p className="text-sm font-semibold">
                Needs re-count: {staleBundles.length} bundle{staleBundles.length === 1 ? "" : "s"}
              </p>
              <p className="mt-1 text-sm text-red-800">
                These counts are stale. A quick physical re-count keeps volunteers from driving for nothing.
              </p>
            </div>
            <span className="inline-flex h-8 min-w-8 items-center justify-center self-start rounded-full bg-red-100 px-2 text-xs font-bold text-red-800">
              {staleBundles.length}
            </span>
          </div>
          <div className="mt-3 flex flex-wrap gap-2">
            {staleBundles.slice(0, 6).map((b) => (
              <button
                key={b.bundleId}
                type="button"
                onClick={() => openConfirm(b)}
                className="inline-flex min-h-[44px] items-center gap-2 rounded-xl border border-red-200 bg-white px-3 py-2 text-left text-sm font-medium text-red-900 hover:bg-red-100"
              >
                <span aria-hidden="true">{itemTypeIcon(b.itemType)}</span>
                <span>
                  {b.qty} {b.size} {b.itemType}
                </span>
              </button>
            ))}
          </div>
        </div>
      )}

      <ForecastPanel tourId="cold-night" />

      <div className="grid gap-4 lg:grid-cols-[1.45fr_1fr]">
        <Card
          title="Bundles at your point"
          subtitle="Grouped by status. Tap a row to confirm the physical count."
          action={
            <button data-tour="bundle-create" className="btn-primary inline-flex" onClick={() => setShowAdd(true)}>
              Add bundle
            </button>
          }
        >
          {bundlesQ.loading && !bundlesQ.data ? (
            <Spinner label="Loading bundles..." />
          ) : bundlesQ.error && !bundlesQ.data ? (
            <ErrorState message={bundlesQ.error.message} onRetry={() => void bundlesQ.refresh()} />
          ) : bundles.length === 0 ? (
            <EmptyState
              title="No bundles yet"
              body="Log incoming donated items to make them available for matching."
              action={
                <button className="btn-primary" onClick={() => setShowAdd(true)}>
                  Add bundle
                </button>
              }
            />
          ) : (
            <div className="space-y-5" data-tour="bundle-controls">
              {grouped.map((group) => (
                <section key={group.status} aria-label={`${group.status} bundles`}>
                  <div className="mb-2 flex items-center justify-between gap-2">
                    <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-600">
                      {group.status.replace(/_/g, " ")}
                    </h3>
                    <span className="text-xs text-slate-600">{group.items.length}</span>
                  </div>
                  <div className="space-y-2">
                    {group.items.map((b) => (
                      <button
                        key={b.bundleId}
                        type="button"
                        onClick={() => openConfirm(b)}
                        className="flex min-h-[72px] w-full flex-col gap-3 rounded-xl border border-sand-200 bg-sand-50 px-3 py-3 text-left transition hover:bg-sand-100 sm:flex-row sm:items-center sm:justify-between"
                        aria-label={`Confirm count for ${b.qty} ${b.size} ${b.itemType}, status ${b.status}`}
                      >
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="inline-flex h-9 w-9 items-center justify-center rounded-lg bg-white text-lg ring-1 ring-sand-200" aria-hidden="true">
                              {itemTypeIcon(b.itemType)}
                            </span>
                            <div className="min-w-0">
                              <p className="font-semibold text-brand-900">
                                {itemTypeLabel(b.itemType)} <span className="text-slate-600">·</span> {sizeLabel(b.size)}
                              </p>
                              <p className="text-sm text-slate-600">Quantity: <span className="font-semibold text-brand-900">{b.qty}</span></p>
                            </div>
                            <StatusPill status={b.status} />
                            {b.bundleId.startsWith("temp-") && (
                              <span className="inline-flex items-center rounded-full bg-brand-50 px-2.5 py-1 text-[11px] font-semibold text-brand-700 ring-1 ring-inset ring-brand-200">
                                Saving…
                              </span>
                            )}
                          </div>
                          <div className="mt-2 flex flex-wrap items-center gap-2">
                            <FreshnessBadge lastConfirmedAt={b.lastConfirmedAt} />
                            {b.status === "HELD" && <HeldCountdown holdUntil={b.holdUntil} />}
                          </div>
                        </div>
                        <span className="inline-flex min-h-[44px] items-center justify-center self-start rounded-xl border border-brand-200 bg-white px-3 py-2 text-sm font-semibold text-brand-800 sm:self-center">
                          Confirm count
                        </span>
                      </button>
                    ))}
                  </div>
                </section>
              ))}
            </div>
          )}
        </Card>

        <div className="space-y-4">
          <Card title="Point location" subtitle={`${point.name}. Nearby locations shown for context.`}>
            <MapView markers={markers} height={240} />
          </Card>
          <Card title="Quick tips" subtitle="For accurate dispatch">
            <ul className="space-y-2 text-sm text-slate-700">
              <li className="flex gap-2"><span className="mt-0.5 text-emerald-600">●</span><span>Confirm counts when you physically check stock.</span></li>
              <li className="flex gap-2"><span className="mt-0.5 text-amber-500">●</span><span>Held bundles are reserved for a volunteer — the countdown shows when the hold expires.</span></li>
              <li className="flex gap-2"><span className="mt-0.5 text-red-500">●</span><span>Red/stale means volunteers may be sent on bad info. Re-count it.</span></li>
            </ul>
            {bundlesQ.data && (
              <p className="mt-4 text-xs text-slate-600">
                Last updated {formatDateTime(Date.now())}. {bundles.length} bundle{bundles.length === 1 ? "" : "s"} shown.
              </p>
            )}
          </Card>
        </div>
      </div>

      <div className="fixed inset-x-0 bottom-0 z-20 border-t border-sand-200 bg-white/95 p-4 pb-[max(1rem,env(safe-area-inset-bottom))] backdrop-blur sm:hidden">
        <button className="btn-primary w-full" onClick={() => setShowAdd(true)}>
          + Add bundle
        </button>
      </div>

      <BottomSheet
        open={showAdd}
        title="Add bundle"
        subtitle={`Log donated items at ${point.name}.`}
        onClose={() => setShowAdd(false)}
        footer={
          <div className="flex gap-3">
            <button type="button" className="btn-secondary flex-1" onClick={() => setShowAdd(false)}>
              Cancel
            </button>
            <button type="submit" form="add-bundle-form" className="btn-warm flex-1" disabled={addBusy}>
              {addBusy ? "Saving..." : "Add bundle"}
            </button>
          </div>
        }
      >
        <form id="add-bundle-form" onSubmit={onCreate} className="space-y-4">
          <SegmentedControl
            legend="Item type"
            name="itemType"
            value={itemType}
            onChange={setItemType}
            options={ITEM_TYPE_OPTIONS}
          />
          <ChipGroup legend="Size" name="size" value={size} onChange={setSize} options={SIZE_OPTIONS} />
          <QtyStepper
            id="bundle-qty"
            label="Quantity"
            value={qty}
            onChange={setQty}
            min={1}
            max={500}
            helperText="Count the physical items before adding."
          />
          <div className="rounded-xl bg-sand-50 px-3 py-3 text-sm text-slate-700 ring-1 ring-inset ring-sand-200">
            <span className="font-semibold text-brand-900">Adding:</span> {qty} {sizeLabel(size).toLowerCase()} {itemType}
            {qty === 1 ? "" : "s"}
          </div>
        </form>
      </BottomSheet>

      <BottomSheet
        open={!!confirming}
        title="Confirm count"
        subtitle={confirming ? `${itemTypeLabel(confirming.itemType)} · ${sizeLabel(confirming.size)} · ${confirming.status.replace(/_/g, " ")}` : undefined}
        onClose={() => { setConfirming(null); setConfirmConflict(null); }}
        footer={
          <div className="flex gap-3">
            <button type="button" className="btn-secondary flex-1" onClick={() => { setConfirming(null); setConfirmConflict(null); }}>
              Cancel
            </button>
            <button type="submit" form="confirm-count-form" className="btn-primary flex-1" disabled={confirmBusy || !confirming}>
              {confirmBusy ? "Confirming..." : "Confirm count"}
            </button>
          </div>
        }
      >
        {confirming && (
          <form id="confirm-count-form" onSubmit={onConfirmSubmit} className="space-y-4">
            <div className="rounded-xl border border-sand-200 bg-sand-50 px-4 py-3">
              <p className="text-sm text-slate-600">Expected quantity</p>
              <p className="mt-1 text-2xl font-bold text-brand-900">{confirming.qty}</p>
              <p className="mt-1 text-xs text-slate-600">Last confirmed {formatDateTime(confirming.lastConfirmedAt)}</p>
            </div>

            <QtyStepper
              id="confirm-qty"
              label="Counted quantity"
              value={confirmQty}
              onChange={setConfirmQty}
              min={0}
              max={9999}
              helperText="Enter the number you physically counted."
            />

            {diff !== 0 && (
              <div
                className={`rounded-xl px-4 py-3 text-sm font-semibold ${
                  diff < 0 ? "bg-amber-50 text-amber-900 ring-1 ring-inset ring-amber-200" : "bg-brand-50 text-brand-900 ring-1 ring-inset ring-brand-200"
                }`}
                role="status"
                aria-live="polite"
              >
                Difference: {diff > 0 ? `+${diff}` : diff}
                <span className="ml-2 font-normal">
                  {diff < 0 ? "(fewer items than expected)" : "(more items than expected)"}
                </span>
              </div>
            )}

            {confirmConflict && (
              <div className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-900" role="alert">
                <p className="font-semibold">Conflict: this bundle changed on another device.</p>
                <p className="mt-1">{confirmConflict.message}</p>
                {confirmConflict.suggestion && <p className="mt-1">{confirmConflict.suggestion}</p>}
                {typeof confirmConflict.freshQty === "number" && (
                  <p className="mt-2 font-medium">Latest count from server: {confirmConflict.freshQty}</p>
                )}
                <p className="mt-2 text-red-800">The form was refreshed with the latest count. Review it, then confirm again.</p>
              </div>
            )}
          </form>
        )}
      </BottomSheet>
    </div>
  );
}
