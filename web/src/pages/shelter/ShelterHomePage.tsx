import { useEffect, useMemo, useState } from "react";
import { Card } from "../../components/Card";
import { Spinner } from "../../components/Spinner";
import { ErrorState } from "../../components/ErrorState";
import { EmptyState } from "../../components/EmptyState";
import { BottomSheet } from "../../components/BottomSheet";
import { InlineStepper } from "../../components/InlineStepper";
import { StatusPill } from "../../components/StatusPill";
import { usePoll } from "../../hooks/usePoll";
import { api, ConflictError } from "../../api";
import { useAuth } from "../../auth/AuthContext";
import { useToast } from "../../components/ToastProvider";
import { NeedSchema, parseItemKey, type Allocation, type Need } from "@shared/contract";
import { itemTypeIcon, itemTypeLabel, sizeLabel } from "../../lib/bundles";
import { getShelterForSession } from "../../lib/locations";
import { firstNameFromVolunteerId } from "../../lib/names";
import { formatDeadline } from "../../lib/time";
import { getMockShelterDeliveries } from "../../mock/mockApi";

function needKey(need: Need): string {
  return `${need.shelterId}#${need.itemKey}`;
}

function needItemLabel(need: Need): string {
  const parsed = parseItemKey(need.itemKey);
  if (!parsed) return need.itemKey;
  return `${itemTypeIcon(parsed.itemType)} ${itemTypeLabel(parsed.itemType)}`;
}

function needSizeLabel(need: Need): string {
  const parsed = parseItemKey(need.itemKey);
  return parsed ? sizeLabel(parsed.size) : "—";
}

function allocationItemLabel(allocation: Allocation): string {
  const parsed = parseItemKey(allocation.itemKey);
  if (!parsed) return allocation.itemKey;
  return `${allocation.qty} × ${sizeLabel(parsed.size).toLowerCase()} ${itemTypeLabel(parsed.itemType).toLowerCase()}${allocation.qty === 1 ? "" : "s"}`;
}

export function ShelterHomePage() {
  const { push, notifyError } = useToast();
  const { isMock } = useAuth();
  const shelter = useMemo(() => getShelterForSession(), []);
  const [drafts, setDrafts] = useState<Record<string, number>>({});
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [simulateConflict, setSimulateConflict] = useState(false);
  const [confirm, setConfirm] = useState<{ need: Need; qty: number } | null>(null);

  const needsQ = usePoll(() => api.listNeeds({ shelterId: shelter.id }), 5000);
  const deliveriesQ = usePoll(
    async () => (isMock ? getMockShelterDeliveries(shelter.id) : []),
    5000,
  );

  const needs = needsQ.data?.needs ?? [];
  const now = Date.now();

  useEffect(() => {
    if (!needsQ.data) return;
    setDrafts((prev) => {
      const next: Record<string, number> = {};
      for (const need of needsQ.data!.needs) {
        const key = needKey(need);
        const draft = prev[key];
        if (draft !== undefined && draft !== need.qtyNeeded) next[key] = draft;
      }
      return next;
    });
  }, [needsQ.data]);

  function valueFor(need: Need): number {
    return drafts[needKey(need)] ?? need.qtyNeeded;
  }

  function setValueFor(need: Need, value: number) {
    const key = needKey(need);
    setDrafts((prev) => ({ ...prev, [key]: value }));
  }

  function isChanged(need: Need): boolean {
    return valueFor(need) !== need.qtyNeeded;
  }

  function reducesBelowAllocated(need: Need, qty: number): boolean {
    return qty < need.qtyAllocated;
  }

  const anyReductionWarning = needs.some((need) => reducesBelowAllocated(need, valueFor(need)));

  async function doUpdate(need: Need, qty: number) {
    const key = needKey(need);
    setBusyKey(key);
    try {
      const updated = await api.updateNeed(
        shelter.id,
        need.itemKey,
        { qtyNeeded: qty },
        { simulateConflict },
      );
      push({
        tone: "success",
        title: "Need updated",
        message: `${needItemLabel(need)} · ${needSizeLabel(need)} now needs ${updated.qtyNeeded}.`,
      });
      setDrafts((prev) => {
        const next = { ...prev };
        delete next[key];
        return next;
      });
      await needsQ.refresh();
    } catch (err) {
      if (err instanceof ConflictError) {
        const fresh = NeedSchema.safeParse(err.fresh);
        notifyError(err);
        if (fresh.success) setDrafts((prev) => ({ ...prev, [key]: fresh.data.qtyNeeded }));
        await needsQ.refresh();
      } else {
        notifyError(err);
      }
    } finally {
      setBusyKey(null);
      setConfirm(null);
    }
  }

  function onUpdateClick(need: Need) {
    const qty = valueFor(need);
    if (qty === need.qtyNeeded) return;
    if (reducesBelowAllocated(need, qty)) {
      setConfirm({ need, qty });
      return;
    }
    void doUpdate(need, qty);
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div>
          <h1 className="page-title">Shelter dashboard</h1>
          <p className="muted mt-1">
            {shelter.name} · update needs as easy as changing a number.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {isMock && (
            <label className="flex min-h-[44px] items-center gap-2 rounded-xl border border-sand-200 bg-white px-3 text-xs text-slate-700">
              <input
                type="checkbox"
                checked={simulateConflict}
                onChange={(e) => setSimulateConflict(e.target.checked)}
                aria-label="Simulate a 409 conflict on need update"
              />
              Simulate 409
            </label>
          )}
          <button
            type="button"
            className="btn-primary min-h-[48px]"
            onClick={() =>
              push({
                tone: "info",
                title: "Quick request",
                message: "The quick request flow is coming next (B4). For now, update needs in the table below.",
              })
            }
          >
            Quick request
          </button>
        </div>
      </div>

      {anyReductionWarning && (
        <div className="rounded-2xl border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-950" role="status" aria-live="polite">
          <p className="font-semibold">
            Reducing below what is already allocated will reroute drivers that are on the way
          </p>
          <p className="mt-1 text-amber-900">
            The highlighted row needs your confirmation before saving.
          </p>
        </div>
      )}

      <Card
        title="Today's needs"
        subtitle="Change the needed quantity, then tap Update. Reductions below allocated require a confirm step."
      >
        {needsQ.loading && !needsQ.data ? (
          <Spinner label="Loading needs..." />
        ) : needsQ.error && !needsQ.data ? (
          <ErrorState message={needsQ.error.message} onRetry={() => void needsQ.refresh()} />
        ) : needs.length === 0 ? (
          <EmptyState title="No needs posted" body="Needs will appear here so volunteers know what to bring." />
        ) : (
          <div className="overflow-x-auto rounded-xl border border-sand-200">
            <table className="min-w-[760px] w-full text-left text-sm">
              <thead className="bg-sand-50 text-xs uppercase tracking-wide text-slate-600">
                <tr>
                  <th className="px-3 py-3 font-semibold">Item</th>
                  <th className="px-3 py-3 font-semibold">Size</th>
                  <th className="px-3 py-3 font-semibold">Needed</th>
                  <th className="px-3 py-3 font-semibold">Allocated</th>
                  <th className="px-3 py-3 font-semibold">Delivered</th>
                  <th className="px-3 py-3 font-semibold">Deadline</th>
                  <th className="px-3 py-3 font-semibold"><span className="sr-only">Action</span></th>
                </tr>
              </thead>
              <tbody className="divide-y divide-sand-100 bg-white">
                {needs.map((need, index) => {
                  const key = needKey(need);
                  const qty = valueFor(need);
                  const changed = isChanged(need);
                  const warning = reducesBelowAllocated(need, qty);
                  const hoursLeft = (need.deadline - now) / 3_600_000;
                  const urgent = hoursLeft <= 6;
                  const busy = busyKey === key;
                  const itemText = needItemLabel(need);
                  const sizeText = needSizeLabel(need);
                  return (
                    <tr key={key} className={warning ? "bg-amber-50" : undefined}>
                      <td className="px-3 py-3 font-semibold text-brand-900">{itemText}</td>
                      <td className="px-3 py-3 text-slate-700">{sizeText}</td>
                      <td className="px-3 py-3">
                        <div className="flex flex-col gap-1">
                          <InlineStepper
                            id={`need-qty-${index}`}
                            label={`Needed quantity for ${itemText} ${sizeText}`}
                            value={qty}
                            onChange={(next) => setValueFor(need, next)}
                            min={0}
                            max={9999}
                          />
                          {warning && (
                            <span className="text-[11px] font-semibold text-amber-900">
                              Below allocated ({need.qtyAllocated})
                            </span>
                          )}
                        </div>
                      </td>
                      <td className="px-3 py-3 font-semibold text-brand-900">{need.qtyAllocated}</td>
                      <td className="px-3 py-3 text-slate-700">{need.qtyDelivered}</td>
                      <td className="px-3 py-3">
                        <span className={`text-sm font-semibold ${urgent ? "text-warm-700" : "text-brand-800"}`}>
                          {formatDeadline(need.deadline, now)}
                        </span>
                      </td>
                      <td className="px-3 py-3">
                        <button
                          type="button"
                          className="btn-primary min-h-[44px] px-3 py-2"
                          onClick={() => onUpdateClick(need)}
                          disabled={!changed || !!busyKey}
                          aria-label={`Update need for ${itemText} ${sizeText}`}
                        >
                          {busy ? "Saving..." : "Update"}
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      {isMock ? (
        <Card title="Incoming deliveries" subtitle="Volunteers currently on the way to this shelter.">
          {deliveriesQ.loading && !deliveriesQ.data ? (
            <Spinner label="Loading incoming deliveries..." />
          ) : deliveriesQ.error && !deliveriesQ.data ? (
            <ErrorState message={deliveriesQ.error.message} onRetry={() => void deliveriesQ.refresh()} />
          ) : (deliveriesQ.data ?? []).length === 0 ? (
            <EmptyState title="No incoming deliveries" body="Allocations in transit will show up here with the volunteer's first name." />
          ) : (
            <ul className="space-y-2">
              {(deliveriesQ.data ?? []).map((allocation) => (
                <li key={allocation.allocationId} className="flex min-h-[56px] items-center justify-between gap-3 rounded-xl border border-sand-200 bg-sand-50 px-3 py-3">
                  <div className="min-w-0">
                    <p className="font-semibold text-brand-900">
                      {firstNameFromVolunteerId(allocation.volunteerId)}
                    </p>
                    <p className="mt-0.5 text-sm text-slate-700">{allocationItemLabel(allocation)}</p>
                  </div>
                  <StatusPill status={allocation.status} />
                </li>
              ))}
            </ul>
          )}
        </Card>
      ) : (
        <Card title="Incoming deliveries" subtitle="Volunteers currently on the way to this shelter.">
          <div className="rounded-xl border border-dashed border-sand-200 bg-sand-50 px-4 py-5 text-sm text-slate-700">
            Live incoming deliveries need a shelter allocations endpoint. This panel will populate automatically once that route is available.
          </div>
        </Card>
      )}

      <BottomSheet
        open={!!confirm}
        title="Confirm need reduction"
        subtitle="This changes what drivers on the way are expecting."
        onClose={() => setConfirm(null)}
        footer={
          <div className="flex gap-3">
            <button type="button" className="btn-secondary flex-1" onClick={() => setConfirm(null)} disabled={!!busyKey}>
              Cancel
            </button>
            <button
              type="button"
              className="btn-warm flex-1"
              onClick={() => confirm && void doUpdate(confirm.need, confirm.qty)}
              disabled={!!busyKey}
            >
              {busyKey ? "Saving..." : "Confirm update"}
            </button>
          </div>
        }
      >
        {confirm && (
          <div className="space-y-4">
            <div className="rounded-xl border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-950">
              <p className="font-semibold">
                Reducing below what is already allocated will reroute drivers that are on the way
              </p>
              <p className="mt-1 text-amber-900">
                Review the change carefully before saving. A reroute may be triggered for allocations already in progress.
              </p>
            </div>
            <dl className="grid grid-cols-2 gap-3 text-sm">
              <div className="rounded-xl border border-sand-200 bg-sand-50 px-3 py-3">
                <dt className="text-xs font-semibold uppercase tracking-wide text-slate-600">Item</dt>
                <dd className="mt-1 font-semibold text-brand-900">
                  {needItemLabel(confirm.need)} · {needSizeLabel(confirm.need)}
                </dd>
              </div>
              <div className="rounded-xl border border-sand-200 bg-sand-50 px-3 py-3">
                <dt className="text-xs font-semibold uppercase tracking-wide text-slate-600">Currently allocated</dt>
                <dd className="mt-1 font-semibold text-brand-900">{confirm.need.qtyAllocated}</dd>
              </div>
              <div className="rounded-xl border border-sand-200 bg-sand-50 px-3 py-3">
                <dt className="text-xs font-semibold uppercase tracking-wide text-slate-600">Current needed</dt>
                <dd className="mt-1 font-semibold text-brand-900">{confirm.need.qtyNeeded}</dd>
              </div>
              <div className="rounded-xl border border-amber-200 bg-amber-50 px-3 py-3">
                <dt className="text-xs font-semibold uppercase tracking-wide text-amber-900">New needed</dt>
                <dd className="mt-1 font-bold text-amber-950">{confirm.qty}</dd>
              </div>
            </dl>
          </div>
        )}
      </BottomSheet>
    </div>
  );
}
