export function ErrorState({
  title = "Something went wrong",
  message,
  onRetry,
}: {
  title?: string;
  message?: string;
  onRetry?: () => void;
}) {
  return (
    <div className="rounded-xl border border-red-100 bg-red-50 px-4 py-5 text-red-900">
      <div className="flex items-start gap-3">
        <div className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-red-100 text-red-700">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" aria-hidden="true">
            <path d="M12 8v5m0 3h.01M10.3 4.5l-7.4 12.8A2 2 0 004.6 20h14.8a2 2 0 001.7-2.7l-7.4-12.8a2 2 0 00-3.4 0z" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round"/>
          </svg>
        </div>
        <div className="min-w-0 flex-1">
          <h3 className="text-sm font-semibold">{title}</h3>
          {message && <p className="mt-1 text-sm text-red-800">{message}</p>}
          {onRetry && (
            <button onClick={onRetry} className="mt-3 inline-flex min-h-[44px] items-center rounded-lg bg-white px-3 py-2 text-sm font-semibold text-red-800 ring-1 ring-red-200 hover:bg-red-100">
              Try again
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
