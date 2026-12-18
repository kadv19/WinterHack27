import { useEffect, useState } from "react";

export function useCountdown(targetMs: number | null | undefined) {
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    if (!targetMs) return;
    const id = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [targetMs]);

  const remainingMs = targetMs ? Math.max(0, targetMs - now) : 0;
  const totalSec = Math.ceil(remainingMs / 1000);
  const m = Math.floor(totalSec / 60);
  const s = totalSec % 60;
  const label = `${m}:${String(s).padStart(2, "0")}`;
  const expired = !!targetMs && remainingMs <= 0;

  return { remainingMs, label, expired, now };
}
