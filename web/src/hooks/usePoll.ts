import { useCallback, useEffect, useRef, useState } from "react";
import { DATA_REFRESH_EVENT } from "../lib/demo";

export interface UsePollResult<T> {
  data: T | null;
  error: Error | null;
  loading: boolean;
  refresh: () => Promise<void>;
}

export function usePoll<T>(fn: () => Promise<T>, intervalMs: number): UsePollResult<T> {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<Error | null>(null);
  const [loading, setLoading] = useState(true);
  const fnRef = useRef(fn);
  const timerRef = useRef<number | null>(null);
  const backoffRef = useRef(intervalMs);
  const mountedRef = useRef(true);

  fnRef.current = fn;

  const clear = () => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  };

  const schedule = useCallback((ms: number) => {
    clear();
    timerRef.current = window.setTimeout(() => void tick(), ms);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const tick = useCallback(async () => {
    if (!mountedRef.current) return;
    if (document.visibilityState === "hidden") {
      schedule(intervalMs);
      return;
    }
    try {
      const result = await fnRef.current();
      if (!mountedRef.current) return;
      setData(result);
      setError(null);
      setLoading(false);
      backoffRef.current = intervalMs;
      schedule(intervalMs);
    } catch (e) {
      if (!mountedRef.current) return;
      setError(e instanceof Error ? e : new Error(String(e)));
      setLoading(false);
      backoffRef.current = Math.min(backoffRef.current * 2, 30000);
      schedule(backoffRef.current);
    }
  }, [intervalMs, schedule]);

  const refresh = useCallback(async () => {
    clear();
    backoffRef.current = intervalMs;
    setLoading((prev) => prev && data === null);
    try {
      const result = await fnRef.current();
      if (!mountedRef.current) return;
      setData(result);
      setError(null);
    } catch (e) {
      if (!mountedRef.current) return;
      setError(e instanceof Error ? e : new Error(String(e)));
    } finally {
      if (mountedRef.current) {
        setLoading(false);
        schedule(intervalMs);
      }
    }
  }, [data, intervalMs, schedule]);

  const refreshRef = useRef(refresh);
  refreshRef.current = refresh;

  useEffect(() => {
    mountedRef.current = true;
    void tick();
    const onVis = () => {
      if (document.visibilityState === "visible") {
        backoffRef.current = intervalMs;
        void refreshRef.current();
      }
    };
    const onDataRefresh = () => {
      if (document.visibilityState === "hidden") return;
      backoffRef.current = intervalMs;
      void refreshRef.current();
    };
    document.addEventListener("visibilitychange", onVis);
    window.addEventListener(DATA_REFRESH_EVENT, onDataRefresh);
    return () => {
      mountedRef.current = false;
      clear();
      document.removeEventListener("visibilitychange", onVis);
      window.removeEventListener(DATA_REFRESH_EVENT, onDataRefresh);
    };
  }, [intervalMs]); // eslint-disable-line react-hooks/exhaustive-deps

  return { data, error, loading, refresh };
}
