import { useEffect, useMemo, useRef, useState } from "react";
import { getRoute, type Pt, type RouteResult } from "./routing";
import type { MapRouteLine } from "../components/MapView";

export interface RouteLeg {
  id: string;
  from?: Pt | null;
  to?: Pt | null;
  color?: string;
  highlight?: boolean;
}

export interface UseRoutesResult {
  /** Ready-to-draw lines for <MapView routes=...>. Only legs that have resolved. */
  lines: MapRouteLine[];
  /** Raw results by leg id (distance, ETA, approximate flag). */
  results: Record<string, RouteResult | undefined>;
  /** True while at least one leg is still being fetched. */
  loading: boolean;
}

/**
 * Resolve routes for several legs without ever blocking the UI. Show your markers first;
 * lines appear as each leg resolves.
 */
export function useRoutes(legs: RouteLeg[]): UseRoutesResult {
  const [results, setResults] = useState<Record<string, RouteResult | undefined>>({});
  const [pending, setPending] = useState(0);
  const runRef = useRef(0);

  const signature = useMemo(
    () =>
      legs
        .map((l) =>
          l.from && l.to
            ? `${l.id}:${l.from.lat.toFixed(4)},${l.from.lng.toFixed(4)}>${l.to.lat.toFixed(4)},${l.to.lng.toFixed(4)}`
            : `${l.id}:-`,
        )
        .join("|"),
    [legs],
  );

  useEffect(() => {
    const run = ++runRef.current;
    const active = legs.filter((l): l is RouteLeg & { from: Pt; to: Pt } => !!l.from && !!l.to);
    setResults((prev) => {
      const keep: Record<string, RouteResult | undefined> = {};
      for (const l of active) if (prev[l.id]) keep[l.id] = prev[l.id];
      return keep;
    });
    setPending(active.length);
    active.forEach((l) => {
      void getRoute(l.from, l.to).then((r) => {
        if (runRef.current !== run) return;
        setResults((prev) => ({ ...prev, [l.id]: r }));
        setPending((n) => Math.max(0, n - 1));
      });
    });
    // `signature` captures every input that matters, so `legs` identity changes do not refetch.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [signature]);

  const lines = useMemo<MapRouteLine[]>(() => {
    const out: MapRouteLine[] = [];
    for (const l of legs) {
      const r = results[l.id];
      if (!r) continue;
      out.push({ id: l.id, coordinates: r.coordinates, color: l.color, highlight: l.highlight, approximate: r.approximate });
    }
    return out;
  }, [legs, results]);

  return { lines, results, loading: pending > 0 };
}

/** Convenience for the common single-leg case. */
export function useRoute(from?: Pt | null, to?: Pt | null, opts?: { color?: string; highlight?: boolean }) {
  const legs = useMemo<RouteLeg[]>(() => [{ id: "route", from, to, color: opts?.color, highlight: opts?.highlight }], [from, to, opts?.color, opts?.highlight]);
  const { lines, results, loading } = useRoutes(legs);
  return { line: lines[0], result: results.route, loading };
}
