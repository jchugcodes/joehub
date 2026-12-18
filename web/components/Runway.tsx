import { moneyParts } from "../lib/design-system.mjs";

export type RunwayLine = {
  start: string;
  points: number[];
  low: { at: number; date: string; cents: number };
  paydays: number[];
  bills: { at: number; big: boolean }[];
};

function dollars(cents: number) {
  const parts = moneyParts(Math.floor(cents / 100));
  return `${parts.sign}$${parts.digits}`;
}

function dayName(ymd: string) {
  const [year, month, day] = ymd.split("-").map(Number);
  return new Intl.DateTimeFormat("en-US", { timeZone: "UTC", weekday: "short", month: "short", day: "numeric" }).format(Date.UTC(year, month - 1, day));
}

/**
 * Cash for the next 30 days, as steps: bills and paydays only, so the low point is a best case. Dots are bills (the
 * large dot is the biggest), triangles are paydays; the low point is marked, and the card names it. A line that goes
 * below the floor (zero, or the set-asides on the forecast) is warn.
 *
 * FY's forecast adds three things, all optional: `lows`, each day's balance before its paydays (drawn as a dip on a
 * day when a bill lands before the deposit), `base`, the line without the purchase (dashed, behind), and `floor`.
 */
export function Runway({ line, wide = false, lows, base, floor = 0, label }: { line: RunwayLine; wide?: boolean; lows?: number[]; base?: number[]; floor?: number; label?: string }) {
  const W = wide ? 560 : 318;
  const H = wide ? 170 : 150;
  const padT = 16;
  const padB = 22;
  const days = line.points.length - 1;
  const top = Math.max(...line.points, ...(base || []), 1) * 1.05;
  const bottom = Math.min(0, ...line.points, ...(lows || []));
  const span = top - bottom || 1;
  const x = (i: number) => (i / days) * (W - 2) + 1;
  const y = (v: number) => padT + (1 - (v - bottom) / span) * (H - padT - padB);
  const steps = (points: number[], dips?: number[]) =>
    points
      .map((v, i) => {
        if (!i) return `M${x(0)} ${y(v).toFixed(1)}`;
        const dip = dips && dips[i] != null && dips[i] < v ? `V${y(dips[i]).toFixed(1)}` : "";
        return `H${x(i).toFixed(1)}${dip}V${y(v).toFixed(1)}`;
      })
      .join("");
  const path = steps(line.points, lows);
  const below = line.points.some((v) => v < floor) || (lows || []).some((v) => v < floor);
  const lowX = x(line.low.at);
  const lowY = y(line.low.cents);
  return (
    <svg
      viewBox={`0 0 ${W} ${H}`}
      width="100%"
      className="block overflow-visible"
      role="img"
      aria-label={label || `Cash for the next ${days} days from checking and wallet, bills and paydays only. Now ${dollars(line.points[0])}, lowest ${dollars(line.low.cents)} on ${dayName(line.low.date)}.`}
      data-runway={line.points.length}
    >
      <path d={`${steps(line.points)}V${y(bottom)}H1Z`} fill="color-mix(in srgb, var(--ink) 8%, transparent)" />
      <line x1="0" x2={W} y1={y(0)} y2={y(0)} stroke="var(--line-strong)" strokeWidth="1" />
      {floor > 0 ? <line x1="0" x2={W} y1={y(floor)} y2={y(floor)} stroke="var(--muted)" strokeWidth="1" strokeDasharray="2 4" data-runway-floor={floor} /> : null}
      {base ? <path d={steps(base)} fill="none" stroke="var(--line-strong)" strokeWidth="1.5" strokeDasharray="3 4" data-runway-base="true" /> : null}
      <path d={path} fill="none" stroke={below ? "var(--warn)" : "var(--ink)"} strokeWidth="2.5" strokeLinejoin="round" data-runway-line={below ? "below" : "ok"} />
      {line.paydays.map((at) => (
        <path key={`p${at}`} d={`M${x(at) - 6} ${H - 8}h12l-6 -9z`} fill="var(--gain)" data-runway-payday={at} />
      ))}
      {line.bills.map((bill) => (
        <circle key={`b${bill.at}`} cx={x(bill.at)} cy={H - 12} r={bill.big ? 5 : 3.2} fill="var(--ink)" data-runway-bill={bill.at} />
      ))}
      <circle cx={lowX} cy={lowY} r="5.5" fill={line.low.cents < floor ? "var(--warn)" : "var(--ink)"} stroke="var(--surface)" strokeWidth="2" data-runway-low-dot={line.low.at} />
    </svg>
  );
}
