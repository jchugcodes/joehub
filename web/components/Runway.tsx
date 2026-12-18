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
 * large dot is the biggest), triangles are paydays; the low point is marked, and the card names it. A line that goes below zero is warn.
 */
export function Runway({ line, wide = false }: { line: RunwayLine; wide?: boolean }) {
  const W = wide ? 560 : 318;
  const H = wide ? 170 : 150;
  const padT = 16;
  const padB = 22;
  const days = line.points.length - 1;
  const top = Math.max(...line.points, 1) * 1.05;
  const bottom = Math.min(0, ...line.points);
  const span = top - bottom || 1;
  const x = (i: number) => (i / days) * (W - 2) + 1;
  const y = (v: number) => padT + (1 - (v - bottom) / span) * (H - padT - padB);
  const path = line.points.map((v, i) => (i ? `H${x(i).toFixed(1)}V${y(v).toFixed(1)}` : `M${x(0)} ${y(v).toFixed(1)}`)).join("");
  const below = line.points.some((v) => v < 0);
  const lowX = x(line.low.at);
  const lowY = y(line.low.cents);
  return (
    <svg
      viewBox={`0 0 ${W} ${H}`}
      width="100%"
      className="block overflow-visible"
      role="img"
      aria-label={`Cash for the next ${days} days from checking and wallet, bills and paydays only. Now ${dollars(line.points[0])}, lowest ${dollars(line.low.cents)} on ${dayName(line.low.date)}.`}
      data-runway={line.points.length}
    >
      <path d={`${path}V${y(bottom)}H1Z`} fill="color-mix(in srgb, var(--ink) 8%, transparent)" />
      <line x1="0" x2={W} y1={y(0)} y2={y(0)} stroke="var(--line-strong)" strokeWidth="1" />
      <path d={path} fill="none" stroke={below ? "var(--warn)" : "var(--ink)"} strokeWidth="2.5" strokeLinejoin="round" />
      {line.paydays.map((at) => (
        <path key={`p${at}`} d={`M${x(at) - 6} ${H - 8}h12l-6 -9z`} fill="var(--gain)" data-runway-payday={at} />
      ))}
      {line.bills.map((bill) => (
        <circle key={`b${bill.at}`} cx={x(bill.at)} cy={H - 12} r={bill.big ? 5 : 3.2} fill="var(--ink)" data-runway-bill={bill.at} />
      ))}
      <circle cx={lowX} cy={lowY} r="5.5" fill={line.low.cents < 0 ? "var(--warn)" : "var(--ink)"} stroke="var(--surface)" strokeWidth="2" data-runway-low-dot={line.low.at} />
    </svg>
  );
}
