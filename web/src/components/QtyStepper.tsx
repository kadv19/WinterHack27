interface QtyStepperProps {
  id: string;
  label: string;
  value: number;
  onChange: (next: number) => void;
  min?: number;
  max?: number;
  helperText?: string;
}

export function QtyStepper({ id, label, value, onChange, min = 0, max = 9999, helperText }: QtyStepperProps) {
  function clamp(n: number) {
    if (Number.isNaN(n)) return min;
    return Math.min(max, Math.max(min, Math.round(n)));
  }
  return (
    <div>
      <label className="label" htmlFor={id}>
        {label}
      </label>
      <div className="flex items-center gap-2">
        <button
          type="button"
          className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-xl border border-sand-200 bg-white text-lg font-semibold text-brand-800 hover:bg-sand-50 active:translate-y-px disabled:opacity-50"
          aria-label={`Decrease ${label.toLowerCase()}`}
          onClick={() => onChange(clamp(value - 1))}
          disabled={value <= min}
        >
          −
        </button>
        <input
          id={id}
          className="input text-center text-base font-semibold"
          type="number"
          inputMode="numeric"
          min={min}
          max={max}
          value={value}
          onChange={(e) => onChange(clamp(e.target.value === "" ? min : Number(e.target.value)))}
          aria-label={label}
        />
        <button
          type="button"
          className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-xl border border-sand-200 bg-white text-lg font-semibold text-brand-800 hover:bg-sand-50 active:translate-y-px disabled:opacity-50"
          aria-label={`Increase ${label.toLowerCase()}`}
          onClick={() => onChange(clamp(value + 1))}
          disabled={value >= max}
        >
          +
        </button>
      </div>
      {helperText && <p className="mt-2 text-xs text-slate-600">{helperText}</p>}
    </div>
  );
}
