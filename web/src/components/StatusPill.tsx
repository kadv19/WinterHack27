import type { AllocationStatus, BundleStatus, DecisionStatus, OfferStatus } from "@shared/contract";

type Status = BundleStatus | OfferStatus | AllocationStatus | DecisionStatus | string;

const styles: Record<string, string> = {
  AVAILABLE: "bg-emerald-50 text-emerald-800 ring-emerald-200",
  HELD: "bg-amber-50 text-amber-800 ring-amber-200",
  CLAIMED: "bg-brand-50 text-brand-800 ring-brand-200",
  IN_TRANSIT: "bg-orange-50 text-orange-800 ring-orange-200",
  DELIVERED: "bg-emerald-100 text-emerald-900 ring-emerald-300",
  PENDING: "bg-amber-50 text-amber-800 ring-amber-200",
  ACCEPTED: "bg-brand-50 text-brand-800 ring-brand-200",
  DECLINED: "bg-slate-100 text-slate-700 ring-slate-200",
  EXPIRED: "bg-slate-100 text-slate-700 ring-slate-200",
  REROUTED: "bg-warm-50 text-warm-800 ring-warm-200",
  RETURNED: "bg-slate-100 text-slate-700 ring-slate-200",
  DECIDED: "bg-emerald-50 text-emerald-800 ring-emerald-200",
  TIMED_OUT: "bg-red-50 text-red-800 ring-red-200",
};

export function StatusPill({ status }: { status: Status }) {
  const cls = styles[status] ?? "bg-slate-100 text-slate-700 ring-slate-200";
  const label = String(status).replace(/_/g, " ");
  return (
    <span className={`inline-flex items-center rounded-full px-2.5 py-1 text-[11px] font-semibold uppercase tracking-wide ring-1 ring-inset ${cls}`}>
      {label}
    </span>
  );
}
