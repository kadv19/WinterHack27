import type { AllocationStatus } from "@shared/contract";

const STEPS = [
  { key: "picked-up", label: "Picked up" },
  { key: "on-the-way", label: "On the way" },
  { key: "delivered", label: "Delivered" },
] as const;

function activeIndex(status: AllocationStatus): number {
  if (status === "CLAIMED") return 0;
  if (status === "IN_TRANSIT") return 1;
  if (status === "DELIVERED") return 2;
  return 0;
}

export function StatusSteps({ status }: { status: AllocationStatus }) {
  const active = activeIndex(status);
  return (
    <ol className="grid grid-cols-3 gap-2" aria-label="Delivery progress">
      {STEPS.map((step, index) => {
        const done = index < active || (index === active && status === "DELIVERED");
        const current = index === active && status !== "DELIVERED";
        return (
          <li key={step.key} className="flex flex-col items-center text-center">
            <span
              className={`inline-flex h-9 w-9 items-center justify-center rounded-full text-sm font-bold ring-2 ${
                done
                  ? "bg-emerald-700 text-white ring-emerald-600"
                  : current
                    ? "bg-brand-700 text-white ring-brand-700"
                    : "bg-white text-slate-600 ring-sand-200"
              }`}
              aria-current={current ? "step" : undefined}
            >
              {done ? "✓" : index + 1}
            </span>
            <span className={`mt-1 text-[11px] font-semibold ${done || current ? "text-brand-900" : "text-slate-600"}`}>
              {step.label}
            </span>
          </li>
        );
      })}
    </ol>
  );
}
