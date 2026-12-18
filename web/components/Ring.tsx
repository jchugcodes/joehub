import { clampPct } from "../lib/design-system.mjs";

/** Progress toward a goal: a ring in the goal's color with the percent inside. Goals only; three across fits a phone. */
export function Ring({ pct, color, size = 88, label }: { pct: number; color: string; size?: number; label?: string }) {
  const p = clampPct(pct);
  const width = 10;
  const radius = (size - width) / 2;
  const around = 2 * Math.PI * radius;
  return (
    <div className="ds-ring font-outfit tabular-nums" role="img" aria-label={label || `${Math.round(p)}%`} style={{ width: size, height: size }}>
      <svg width={size} height={size} aria-hidden="true">
        <circle cx={size / 2} cy={size / 2} r={radius} stroke="var(--well)" strokeWidth={width} />
        <circle className="ds-ring-v" cx={size / 2} cy={size / 2} r={radius} stroke={color} strokeWidth={width} strokeDasharray={around} strokeDashoffset={around * (1 - p / 100)} />
      </svg>
      <span aria-hidden="true">{Math.round(p)}%</span>
    </div>
  );
}
