import type { ToastItem } from "./ToastProvider";

const toneStyles: Record<ToastItem["tone"], string> = {
  success: "border-emerald-200 bg-emerald-50 text-emerald-900",
  error: "border-red-200 bg-red-50 text-red-900",
  info: "border-brand-200 bg-white text-brand-900",
  warning: "border-amber-200 bg-amber-50 text-amber-900",
};

export function ToastViewport({
  toasts,
  onDismiss,
}: {
  toasts: ToastItem[];
  onDismiss: (id: string) => void;
}) {
  return (
    <div className="pointer-events-none fixed inset-x-0 top-3 z-[60] mx-auto flex w-full max-w-md flex-col gap-2 px-4">
      {toasts.map((t) => (
        <div
          key={t.id}
          className={`pointer-events-auto rounded-xl border px-4 py-3 shadow-lg ${toneStyles[t.tone]}`}
          role="status"
          aria-live="polite"
        >
          <div className="flex items-start gap-3">
            <div className="min-w-0 flex-1">
              <p className="text-sm font-semibold">{t.title}</p>
              {t.message && <p className="mt-0.5 text-sm opacity-90">{t.message}</p>}
            </div>
            <button
              onClick={() => onDismiss(t.id)}
              className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-md text-lg hover:bg-black/5"
              aria-label="Dismiss"
            >
              ×
            </button>
          </div>
        </div>
      ))}
    </div>
  );
}
