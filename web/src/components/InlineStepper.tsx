export function InlineStepper({
  id,
  label,
  value,
  onChange,
  min = 0,
  max = 9999,
}: {
  id: string;
  label: string;
  value: number;
  onChange: (next: number) => void;
  min?: number;
  max?: number;
}) {
  const clamp = (n: number) => {
    if (Number.isNaN(n)) return min;
    return Math.min(max, Math.max(min, Math.round(n)));
  };
  return (
    <div className="flex items-center gap-1">
      <button
        type="button"
        className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-lg border border-sand-200 bg-white text-lg font-bold text-brand-800 active:translate-y-px disabled:opacity-50"
        aria-label={`Decrease ${label}`}
        onClick={() => onChange(clamp(value - 1))}
        disabled={value <= min}
      >
        −
      </button>
      <input
        id={id}
        type="number"
        inputMode="numeric"
        min={min}
        max={max}
        value={value}
        onChange={(e) => onChange(clamp(e.target.value === "" ? min : Number(e.target.value)))}
        className="h-11 w-16 rounded-lg border border-sand-200 bg-white px-1 text-center text-sm font-semibold text-brand-900 outline-none focus:border-brand-400 focus:ring-2 focus:ring-brand-200"
        aria-label={label}
      />
      <button
        type="button"
        className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-lg border border-sand-200 bg-white text-lg font-bold text-brand-800 active:translate-y-px disabled:opacity-50"
        aria-label={`Increase ${label}`}
        onClick={() => onChange(clamp(value + 1))}
        disabled={value >= max}
      >
        +
      </button>
    </div>
  );
}
