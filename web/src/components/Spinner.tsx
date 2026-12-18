export function Spinner({ label = "Loading" }: { label?: string }) {
  return (
    <div className="flex items-center gap-3 text-brand-800" role="status" aria-live="polite">
      <div className="h-5 w-5 animate-spin rounded-full border-2 border-brand-200 border-t-brand-700" />
      <span className="text-sm font-medium">{label}</span>
    </div>
  );
}
