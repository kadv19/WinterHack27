import { useEffect, useRef, useState } from "react";

function prefersReducedMotion(): boolean {
  return (
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches
  );
}

/**
 * Animates a non-negative integer from its previous value to `value`.
 * Screen readers read the final value once (the animated glyphs are hidden).
 */
export function CountUp({
  value,
  durationMs = 900,
  className = "",
}: {
  value: number;
  durationMs?: number;
  className?: string;
}) {
  const target = Math.max(0, Math.round(Number.isFinite(value) ? value : 0));
  const [display, setDisplay] = useState(0);
  const fromRef = useRef(0);
  const displayRef = useRef(0);
  const rafRef = useRef<number | null>(null);

  useEffect(() => {
    const from = fromRef.current;
    if (prefersReducedMotion() || from === target || durationMs <= 0) {
      fromRef.current = target;
      displayRef.current = target;
      setDisplay(target);
      return;
    }

    const start = performance.now();
    const step = (now: number) => {
      const progress = Math.min(1, (now - start) / durationMs);
      const eased = 1 - Math.pow(1 - progress, 3);
      const current = Math.round(from + (target - from) * eased);
      displayRef.current = current;
      setDisplay(current);
      if (progress < 1) {
        rafRef.current = requestAnimationFrame(step);
      } else {
        fromRef.current = target;
        displayRef.current = target;
        setDisplay(target);
      }
    };
    rafRef.current = requestAnimationFrame(step);
    return () => {
      if (rafRef.current !== null) cancelAnimationFrame(rafRef.current);
      fromRef.current = displayRef.current;
    };
  }, [target, durationMs]);

  return (
    <span className={className}>
      <span aria-hidden="true" className="tabular-nums">
        {display.toLocaleString("en-IN")}
      </span>
      <span className="sr-only">{target.toLocaleString("en-IN")}</span>
    </span>
  );
}
