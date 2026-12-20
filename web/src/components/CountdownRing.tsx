import { useCountdown } from "../hooks/useCountdown";

export function CountdownRing({
  expiresAt,
  totalMs = 120_000,
  size = 76,
}: {
  expiresAt: number;
  totalMs?: number;
  size?: number;
}) {
  const { remainingMs, label, expired } = useCountdown(expiresAt);
  const total = Math.max(1, totalMs);
  const progress = Math.max(0, Math.min(1, remainingMs / total));
  const radius = (size - 10) / 2;
  const circumference = 2 * Math.PI * radius;
  const stroke = expired ? "#b91c1c" : remainingMs <= 20_000 ? "#dc2626" : remainingMs <= 60_000 ? "#d97706" : "#14364d";

  return (
    <div
      className="relative inline-flex shrink-0 items-center justify-center"
      style={{ width: size, height: size }}
      role="timer"
      aria-label={expired ? "Offer expired" : `Offer expires in ${label}`}
    >
      <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} aria-hidden="true">
        <circle cx={size / 2} cy={size / 2} r={radius} fill="none" stroke="#e8e1d7" strokeWidth="6" />
        <circle
          cx={size / 2}
          cy={size / 2}
          r={radius}
          fill="none"
          stroke={stroke}
          strokeWidth="6"
          strokeLinecap="round"
          strokeDasharray={circumference}
          strokeDashoffset={circumference * (1 - progress)}
          transform={`rotate(-90 ${size / 2} ${size / 2})`}
        />
      </svg>
      <span className={`absolute text-sm font-bold tabular-nums ${expired ? "text-red-700" : "text-brand-900"}`}>
        {expired ? "0:00" : label}
      </span>
    </div>
  );
}
