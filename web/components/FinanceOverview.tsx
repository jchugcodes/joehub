"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { hasNetWorthHistory, periodChange } from "../lib/finance.mjs";
import { showMonthBudget, showNetWorthChart } from "../lib/live-pages.mjs";
import { createSkeletonGate, readSkeletonHold, SKELETON_DELAY_MS } from "../lib/skeleton-gate.mjs";
import { anyCents, billsDueParts, billsDueSummary, billsStale, monthCashFlow, weekCapsNote, weekCapsSummary } from "../lib/overview-rows.mjs";
import { FinanceTabs } from "./FinanceTabs";
import { IncomeSpent, type Flow } from "./IncomeSpent";
import { Icon } from "./Icon";
import { useProductionNav, useSkeletonHolds, useSkeletons } from "./LivePages";
import { OverlayPanel } from "./OverlayPanel";
import { LoadError, MonthSkeleton, OverviewSkeleton, RefreshBar } from "./Skeleton";
import { SettingsLink } from "./SettingsLink";
import { Wordmark } from "./Brand";

const RANGES = ["1W", "1M", "YTD", "1Y", "All"] as const;
type Range = (typeof RANGES)[number];
type Tone = "offline" | "reconnecting" | "back" | "";

type Cap = {
  slug: string;
  name: string;
  color: string;
  spentCents: number;
  capCents: number;
  state: string;
  percent: number | null;
  fill: number;
  tone: string;
  status: string;
};
type Recent = { id: string; payee: string; amountCents: number; meta: string; corrected: boolean; category: string | null; type: string };
type Overview = {
  asOf: string;
  weekStart: string;
  label: string;
  current: boolean;
  daysLeft: number | null;
  previousWeek: string;
  nextWeek: string | null;
  netWorthCents: number;
  chart: {
    range: string;
    kind: string;
    caption: string;
    points: number[];
    axis?: { min: number; max: number; zero: number | null };
    changeTone?: "up" | "down" | "flat";
    startCents?: number;
    endCents?: number;
  };
  month: { label: string; spentCents: number; planCents: number | null; percent: number | null; day: number; days: number };
  flow?: Flow;
  caps: Cap[];
  recent: Recent[];
  empty: boolean;
};

const CACHE = "joehub.finance.overview";

function dollars(cents: number) {
  const rounded = Math.round(cents);
  const whole = Math.trunc(Math.abs(rounded) / 100);
  return `${rounded < 0 ? "−" : ""}$${whole.toLocaleString("en-US")}`;
}

function centsPart(cents: number) {
  return String(Math.abs(Math.round(cents)) % 100).padStart(2, "0");
}

function money(cents: number, digits?: boolean, signed = false) {
  const sign = cents < 0 ? "−" : signed && cents > 0 ? "+" : "";
  const abs = Math.abs(cents);
  const show = digits ?? abs % 100 !== 0;
  const text = show ? (abs / 100).toFixed(2) : String(Math.round(abs / 100));
  const [whole, frac] = text.split(".");
  return `${sign}$${whole.replace(/\B(?=(\d{3})+(?!\d))/g, ",")}${frac ? `.${frac}` : ""}`;
}

function stamp(ms: number) {
  return new Intl.DateTimeFormat("en-US", {
    timeZone: "America/Detroit",
    month: "short",
    day: "numeric",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
  }).format(ms);
}

const CHART_W = 390;
const CHART_H = 148;
// Net worth above zero is drawn in gain green. Below zero is a fact, not an alarm (docs/FINANCE_DESIGN.md),
// so it is drawn in ink with a faint wash. Warn red stays for what needs attention: a fall, or over plan.
const ABOVE = "var(--chart-positive)";
const BELOW = "var(--ink)";
const ALERT = "var(--chart-negative)";
// The weekly-spend fallback chart is spending, not a gain, so it is ink too.
const SPEND = "var(--ink)";
// On a first load, the rows wait this long at most for the Bills figure, so the screen arrives together.
// While no skeleton is up, the wait also stops short of the skeleton's delay, so a slow Bills read never
// turns a fast load into a skeleton.
const BILLS_GRACE_MS = 300;
const BILLS_MARGIN_MS = 20;

type PlotPoint = { x: number; y: number; v: number };

function easeOut(t: number) {
  return 1 - (1 - t) ** 3;
}

function motionReduced() {
  return typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

function resample(values: number[], count = 48) {
  if (!values.length) return [];
  if (values.length === 1) return Array(count).fill(values[0]);
  const out: number[] = [];
  for (let index = 0; index < count; index += 1) {
    const t = (index / (count - 1)) * (values.length - 1);
    const left = Math.floor(t);
    const right = Math.min(values.length - 1, left + 1);
    const fraction = t - left;
    out.push(values[left] * (1 - fraction) + values[right] * fraction);
  }
  return out;
}

function useChartMotion(points: number[], startCents: number, endCents: number) {
  const fromPts = useRef<number[] | null>(null);
  const fromEnds = useRef<{ start: number; end: number } | null>(null);
  // `settled` is false while the chart is still moving from the last period to this one.
  const key = `${points.join(",")}|${startCents}|${endCents}`;
  const [frame, setFrame] = useState(() => ({ points: resample(points), start: startCents, end: endCents, settled: true, key }));
  useEffect(() => {
    const to = resample(points);
    const next = { start: startCents, end: endCents };
    const from = fromPts.current;
    const ends = fromEnds.current;
    fromPts.current = to;
    fromEnds.current = next;
    if (!from || !ends || motionReduced()) {
      setFrame({ points: to, start: next.start, end: next.end, settled: true, key });
      return undefined;
    }
    const t0 = performance.now();
    let raf = 0;
    const step = (now: number) => {
      const t = Math.min(1, (now - t0) / 300);
      const eased = easeOut(t);
      setFrame({
        points: from.map((value, index) => value + (to[index] - value) * eased),
        start: ends.start + (next.start - ends.start) * eased,
        end: ends.end + (next.end - ends.end) * eased,
        settled: t >= 1,
        key,
      });
      if (t < 1) raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [key]);
  // Until the effect has started moving toward new points, the frame still shows the old ones: not settled.
  return { ...frame, settled: frame.settled && frame.key === key };
}

function yDomain(values: number[]) {
  const low = Math.min(...values);
  const high = Math.max(...values);
  const span = high - low;
  const include = (low <= 0 && high >= 0) || span <= 0 || span >= 0.25 * Math.min(Math.abs(low), Math.abs(high));
  const lo = include ? Math.min(low, 0) : low;
  const hi = include ? Math.max(high, 0) : high;
  const pad = (hi - lo) * 0.12 || 1000;
  return { lo: lo - pad, hi: hi + pad, include };
}

function plotPoints(values: number[]) {
  const domain = yDomain(values);
  const yOf = (value: number) => ((domain.hi - value) / (domain.hi - domain.lo || 1)) * CHART_H;
  const pts: PlotPoint[] = values.map((value, index) => ({
    x: values.length === 1 ? CHART_W / 2 : (index / (values.length - 1)) * CHART_W,
    y: yOf(value),
    v: value,
  }));
  return { pts, y0: yOf(0), include: domain.include };
}

function crossings(pts: PlotPoint[]) {
  const out: PlotPoint[] = [pts[0]];
  for (let index = 1; index < pts.length; index += 1) {
    const left = pts[index - 1];
    const right = pts[index];
    if ((left.v > 0 && right.v < 0) || (left.v < 0 && right.v > 0)) {
      const t = left.v / (left.v - right.v);
      out.push({ x: left.x + t * (right.x - left.x), y: left.y + t * (right.y - left.y), v: 0 });
    }
    out.push(right);
  }
  return out;
}

function segments(pts: PlotPoint[]) {
  const above: PlotPoint[][] = [];
  const below: PlotPoint[][] = [];
  let current: PlotPoint[] = [];
  let sign = 0;
  const flush = () => {
    if (current.length >= 2) (sign > 0 ? above : below).push(current.slice());
    current = [];
  };
  for (const point of pts) {
    const next = point.v === 0 ? 0 : point.v > 0 ? 1 : -1;
    if (!current.length || next === 0 || next === sign || sign === 0) {
      current.push(point);
      if (next) sign = next;
    } else {
      current.push(point);
      flush();
      current.push(point);
      sign = next;
    }
  }
  if (current.length) flush();
  return { above, below };
}

function linePath(seg: PlotPoint[]) {
  return seg.map((point, index) => `${index ? "L" : "M"}${point.x.toFixed(2)},${point.y.toFixed(2)}`).join(" ");
}

function areaPath(seg: PlotPoint[], y0: number) {
  const last = seg[seg.length - 1];
  return `${linePath(seg)} L${last.x.toFixed(2)},${y0.toFixed(2)} L${seg[0].x.toFixed(2)},${y0.toFixed(2)} Z`;
}

function weeklyGeometry(points: number[], axis?: { min: number; max: number; zero: number | null }) {
  if (!points.length) return { line: "", fill: "", zeroY: null as number | null };
  const width = 360;
  const height = 120;
  const min = axis ? axis.min : Math.min(...points);
  const max = axis ? axis.max : Math.max(...points);
  const span = max - min || 1;
  const yOf = (value: number) => height - 8 - ((value - min) / span) * (height - 16);
  const coords = points.map((value, index) => {
    const x = points.length === 1 ? width / 2 : (index / (points.length - 1)) * width;
    return { x, y: yOf(value) };
  });
  const line = coords.map((point, index) => `${index === 0 ? "M" : "L"}${point.x.toFixed(1)} ${point.y.toFixed(1)}`).join(" ");
  const zeroY = axis && axis.zero != null ? yOf(axis.zero) : null;
  const base = zeroY == null ? height : zeroY;
  const fill = `${line} L${coords[coords.length - 1].x.toFixed(1)} ${base.toFixed(1)} L${coords[0].x.toFixed(1)} ${base.toFixed(1)} Z`;
  return { line, fill, zeroY };
}

function TrendMark({ tone, color }: { tone: string; color: string }) {
  if (tone !== "up" && tone !== "down") return null;
  const d = tone === "down" ? "M3 7l6 6 4-4 8 8M15 17h6v-6" : "M3 17l6-6 4 4 8-8M15 7h6v6";
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke={color} strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d={d} />
    </svg>
  );
}

function ChartPaths({ points }: { points: number[] }) {
  if (points.length < 2) return null;
  const { pts, y0, include } = plotPoints(points);
  const drawn = segments(crossings(pts));
  const labelY = y0 < 18 ? y0 + 14 : y0 - 6;
  return (
    <>
      {include ? (
        <>
          <line x1="0" x2={CHART_W} y1={y0} y2={y0} stroke="var(--zero-line)" strokeWidth="1" />
          <text x="8" y={labelY} fill="var(--muted)" fontSize="12" fontFamily="Outfit, sans-serif">
            0
          </text>
        </>
      ) : null}
      {drawn.above.map((seg, index) => (
        <g key={`above-${index}`}>
          <path d={areaPath(seg, y0)} fill={ABOVE} opacity="0.1" />
          <path d={linePath(seg)} fill="none" stroke={ABOVE} strokeWidth="2.2" strokeLinejoin="round" strokeLinecap="round" />
        </g>
      ))}
      {drawn.below.map((seg, index) => (
        <g key={`below-${index}`}>
          <path d={areaPath(seg, y0)} fill={BELOW} opacity="0.06" />
          <path d={linePath(seg)} fill="none" stroke={BELOW} strokeWidth="2.2" strokeLinejoin="round" strokeLinecap="round" />
        </g>
      ))}
    </>
  );
}

function WeeklySpendChart({
  netWorthCents,
  chart,
  showCaption,
  showChart,
  children,
}: {
  netWorthCents: number;
  chart: Overview["chart"];
  showCaption: boolean;
  showChart: boolean;
  children: ReactNode;
}) {
  const geometry = weeklyGeometry(chart.points, chart.axis);
  return (
    <>
      <p className="font-medium leading-none tabular-nums">
        <span className="text-title">{dollars(netWorthCents)}</span>
        <span className="text-section">.{centsPart(netWorthCents)}</span>
      </p>
      {showCaption ? <p className="mt-2 text-body text-finance-primary">{chart.caption}</p> : null}
      {showChart ? (
        <div className="mt-4" data-chart={chart.range} data-kind="weekly" data-settled="true" data-points={chart.points.join(",")} data-baseline={chart.axis?.zero != null ? "true" : "false"}>
          <svg viewBox="0 0 360 120" className="h-28 w-full" role="img" aria-label="Net worth chart">
            <path d={geometry.fill} fill={SPEND} opacity="0.06" />
            {geometry.zeroY != null ? <line x1="0" x2="360" y1={geometry.zeroY} y2={geometry.zeroY} stroke="var(--zero-line)" strokeWidth="1" /> : null}
            <path d={geometry.line} fill="none" stroke={SPEND} strokeWidth="2.2" />
          </svg>
          {chart.axis && chart.axis.min < 0 ? (
            <p className="mt-1 flex justify-between text-meta text-muted">
              <span>{money(chart.axis.min, true)}</span>
              <span>{money(chart.axis.max, true)}</span>
            </p>
          ) : null}
          {children}
        </div>
      ) : null}
    </>
  );
}

function NetWorthSeriesChart({
  netWorthCents,
  chart,
  showCaption,
  showChart,
  children,
}: {
  netWorthCents: number;
  chart: Overview["chart"];
  showCaption: boolean;
  showChart: boolean;
  children: ReactNode;
}) {
  const start = chart.startCents ?? chart.points[0] ?? 0;
  const end = chart.endCents ?? chart.points[chart.points.length - 1] ?? netWorthCents;
  const frame = useChartMotion(chart.points, start, end);
  const shownEnd = showChart ? frame.end : netWorthCents;
  const change = periodChange(frame.start, frame.end);
  const changeColor = change.tone === "down" ? ALERT : change.tone === "up" ? ABOVE : "var(--muted)";
  const settledTone = chart.changeTone || change.tone;
  return (
    <>
      <p className="font-medium leading-none tabular-nums">
        <span className="text-title">{dollars(shownEnd)}</span>
        <span className="text-section">.{centsPart(shownEnd)}</span>
      </p>
      {showCaption ? (
        <p className="mt-0.5 flex items-center gap-1 text-body" style={{ color: changeColor }} data-change={chart.caption} data-tone={settledTone}>
          <TrendMark tone={change.tone} color={changeColor} />
          <span>{change.text}</span>
          <span className="font-medium text-muted">{chart.range}</span>
        </p>
      ) : null}
      {showChart ? (
        <div
          className="mt-2"
          data-chart={chart.range}
          data-kind="net-worth"
          data-settled={frame.settled ? "true" : "false"}
          data-points={chart.points.join(",")}
          data-baseline={chart.axis?.zero != null ? "true" : "false"}
        >
          <svg viewBox={`0 0 ${CHART_W} ${CHART_H}`} className="h-[148px] w-full overflow-hidden" role="img" aria-label="Net worth chart">
            <ChartPaths points={frame.points} />
          </svg>
          {children}
        </div>
      ) : null}
    </>
  );
}

function NetWorthChart(props: {
  netWorthCents: number;
  chart: Overview["chart"];
  showCaption: boolean;
  showChart: boolean;
  children: ReactNode;
}) {
  if (props.chart.kind !== "net-worth") return <WeeklySpendChart {...props} />;
  return <NetWorthSeriesChart {...props} />;
}

type Panel = "" | "net-worth" | "flow";
type BillsDue = { dueCents: number; overdue: number; soon: number };

const NOTE_ALERT = { color: "var(--chart-negative)" };

/** One Overview row: a label and its figure, one quiet line under it, and a way in. */
function Row({
  label,
  value,
  note,
  alert = false,
  valueAlert = false,
  href,
  onOpen,
  open,
  name,
  late = false,
  children,
}: {
  label: string;
  value?: string;
  note?: ReactNode;
  alert?: boolean;
  valueAlert?: boolean;
  href?: string;
  onOpen?: () => void;
  open?: boolean;
  name: string;
  /** The figure and note come from a second read, after the row: they fade in without moving. */
  late?: boolean;
  children?: ReactNode;
}) {
  const fade = late ? "reveal-soft" : "";
  const body = (
    <>
      <span className="min-w-0 flex-1">
        <span className="flex items-baseline justify-between gap-3">
          <span className="min-w-0 truncate text-body text-ink">{label}</span>
          {value ? (
            <span className={`shrink-0 text-body font-medium tabular-nums text-ink ${fade}`} style={valueAlert ? NOTE_ALERT : undefined}>
              {value}
            </span>
          ) : null}
        </span>
        {note ? (
          <span className={`mt-0.5 block text-meta ${alert ? "" : "text-muted"} ${fade}`} style={alert ? NOTE_ALERT : undefined} data-row-note={alert ? "alert" : "plain"}>
            {note}
          </span>
        ) : null}
        {children}
      </span>
      <Icon name="chevron" size={16} className="shrink-0 text-inactive" />
    </>
  );
  const rowClass = `flex min-h-[64px] w-full items-center gap-3 py-3 text-left text-ink hover:text-ink focus:text-ink ${open ? "row-selected" : ""}`;
  return (
    <li className="border-b border-line" data-row={name}>
      {href ? (
        <Link href={href} className={rowClass}>
          {body}
        </Link>
      ) : (
        <button type="button" className={rowClass} aria-expanded={open} onClick={onOpen}>
          {body}
        </button>
      )}
    </li>
  );
}

export function FinanceOverview() {
  const production = useProductionNav();
  const search = useSearchParams();
  const skeletonOn = useSkeletons();
  const holdsOn = useSkeletonHolds();
  const hold = readSkeletonHold(search, holdsOn);
  const [overview, setOverview] = useState<Overview | null>(null);
  const [phase, setPhase] = useState("idle");
  const [refreshing, setRefreshing] = useState(false);
  const [sectionHold, setSectionHold] = useState(false);
  const [range, setRange] = useState<Range>("YTD");
  // Read the clock override straight from the URL during render, so links never render without it.
  const asOf = search.get("asOf") || "";
  const [tone, setTone] = useState<Tone>("");
  const [updated, setUpdated] = useState("");
  const [wide, setWide] = useState(false);
  const [message, setMessage] = useState("");
  const [panel, setPanel] = useState<Panel>("");
  const [bills, setBills] = useState<BillsDue | null>(null);
  // True when the Bills figure lands after the rows are already on screen (then it fades in on its own).
  const [billsLate, setBillsLate] = useState(false);
  const rowsShown = useRef(false);
  const overviewRef = useRef<Overview | null>(null);
  const bodyRef = useRef<Overview | null>(null);
  const gateRef = useRef<ReturnType<typeof createSkeletonGate> | null>(null);
  const billsRead = useRef<{ at: number; day: string } | null>(null);
  const billsFirst = useRef<Promise<void> | null>(null);
  const billsSeen = useRef(false);
  const graceTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const gateStarted = useRef(0);
  const rangeRef = useRef<Range>("YTD");
  const asOfRef = useRef(asOf);
  const failures = useRef(0);
  const loadedAt = useRef(0);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const backTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  overviewRef.current = overview;
  rowsShown.current = Boolean(overview);
  rangeRef.current = range;
  asOfRef.current = asOf;

  const remember = useCallback((body: Overview) => {
    bodyRef.current = body;
    overviewRef.current = body;
    setUpdated(stamp(Date.now()));
    try {
      sessionStorage.setItem(CACHE, JSON.stringify(body));
    } catch {
      /* snapshot is best-effort */
    }
    const gate = gateRef.current;
    const painting = Boolean(skeletonOn && gate && (gate.phase() === "pending" || gate.phase() === "skeleton"));
    if (!painting) setOverview(body);
    if (skeletonOn && hold === "section") setSectionHold(true);
    if (skeletonOn && hold === "refresh") setRefreshing(true);
    else if (skeletonOn) setRefreshing(false);
    // Arrive together: on a first load, give the Bills figure a moment to land with the rows.
    if (painting) {
      const bills = billsFirst.current;
      const beforeSkeleton = SKELETON_DELAY_MS - BILLS_MARGIN_MS - (performance.now() - gateStarted.current);
      const wait = gate?.phase() === "pending" ? Math.min(BILLS_GRACE_MS, beforeSkeleton) : BILLS_GRACE_MS;
      if (!bills || wait <= 0) gate?.resolve();
      else {
        if (graceTimer.current) clearTimeout(graceTimer.current);
        const grace = new Promise((done) => {
          graceTimer.current = setTimeout(done, wait);
        });
        void Promise.race([bills, grace]).then(() => gate?.resolve());
      }
    }
  }, [skeletonOn, hold]);

  // Overview is always the current week. A `week` in the URL (old links, Caps, Spending) is ignored on purpose:
  // the rows say "this week", and the week row opens Spending's current week.
  const load = useCallback(
    async (nextRange = rangeRef.current) => {
      const params = new URLSearchParams();
      if (nextRange) params.set("range", nextRange);
      if (asOfRef.current) params.set("asOf", asOfRef.current);
      if (skeletonOn && (overviewRef.current || bodyRef.current) && hold !== "refresh") setRefreshing(true);
      const response = await fetch(`/api/finance/overview?${params.toString()}`, { cache: "no-store" });
      if (!response.ok) throw new Error(String(response.status));
      const body = (await response.json()) as Overview;
      remember(body);
      failures.current = 0;
      loadedAt.current = Date.now();
      return body;
    },
    [remember],
  );

  // Bills is a second, optional read: on each visit, then on a refresh at most once a minute or when the day turns
  // (the API is rate limited). If it fails, the row still links to Bills; it just shows no figure.
  const loadBills = useCallback(async () => {
    // Record the attempt first, so a failing read is retried at most once a minute too.
    billsRead.current = { at: Date.now(), day: billsRead.current?.day || "" };
    try {
      const query = asOfRef.current ? `?asOf=${encodeURIComponent(asOfRef.current)}` : "";
      const response = await fetch(`/api/finance/bills${query}`, { cache: "no-store" });
      if (!response.ok) return;
      const body = (await response.json()) as { bills?: unknown[]; today?: string };
      billsRead.current = { at: billsRead.current.at, day: body.today || "" };
      // Only the first arrival decides: a background refresh must not replay the fade.
      if (!billsSeen.current) {
        billsSeen.current = true;
        setBillsLate(rowsShown.current);
      }
      setBills(billsDueSummary(body.bills || []));
    } catch {
      /* keep the last figure */
    }
  }, []);

  const refresh = useCallback(async () => {
    if (!navigator.onLine) {
      setTone("offline");
      return;
    }
    if (!overviewRef.current) setTone("");
    else if (tone === "offline" || tone === "reconnecting") setTone("reconnecting");
    try {
      const body = await load(rangeRef.current);
      if (billsStale(billsRead.current, Date.now(), body.asOf)) void loadBills();
      if (tone === "offline" || tone === "reconnecting") {
        setTone("back");
        if (backTimer.current) clearTimeout(backTimer.current);
        backTimer.current = setTimeout(() => setTone(""), 3000);
      } else setTone("");
    } catch {
      failures.current += 1;
      setTone(overviewRef.current ? (failures.current > 1 ? "reconnecting" : "offline") : "");
      if (!overviewRef.current) {
        if (skeletonOn) gateRef.current?.fail();
        else setMessage("Finance is unavailable.");
      } else if (skeletonOn) setRefreshing(false);
    }
  }, [load, loadBills, tone, skeletonOn]);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const initialRange = RANGES.includes(params.get("range") as Range) ? (params.get("range") as Range) : "YTD";
    setRange(initialRange);
    rangeRef.current = initialRange;
    let hadCache = false;
    try {
      const cached = sessionStorage.getItem(CACHE);
      if (cached && hold !== "skel" && hold !== "error") {
        const parsed = JSON.parse(cached) as Overview;
        hadCache = true;
        bodyRef.current = parsed;
        overviewRef.current = parsed;
        setOverview(parsed);
      }
    } catch {
      /* ignore a bad snapshot */
    }
    let unsub = () => {};
    if (skeletonOn) {
      const gate = createSkeletonGate();
      gateRef.current = gate;
      unsub = gate.subscribe((snap: { phase: string }) => {
        setPhase(snap.phase);
        if (snap.phase === "ready" && bodyRef.current) setOverview(bodyRef.current);
      });
      if (hold === "skel") gate.force("skeleton");
      else if (hold === "error") gate.force("error");
      else {
        gateStarted.current = performance.now();
        gate.start({ cached: hadCache || hold === "refresh" || hold === "section" });
      }
      if (hadCache && hold !== "refresh") setRefreshing(true);
    }
    if (!navigator.onLine) setTone("offline");
    if (!(skeletonOn && (hold === "skel" || hold === "error"))) {
      billsFirst.current = loadBills();
      void load(initialRange).catch(() => {
        if (skeletonOn && hold !== "refresh") setRefreshing(false);
        if (!navigator.onLine) setTone("offline");
        else if (skeletonOn) gateRef.current?.fail();
        else setMessage("Finance is unavailable.");
      });
    }
    return () => {
      unsub();
      gateRef.current?.stop();
      if (graceTimer.current) clearTimeout(graceTimer.current);
    };
  }, [load, loadBills, skeletonOn, hold]);

  // Same desktop test as Spending: a media query, so the layout follows width changes reliably.
  useEffect(() => {
    const media = window.matchMedia("(min-width: 1024px)");
    const apply = () => setWide(media.matches);
    apply();
    media.addEventListener("change", apply);
    return () => media.removeEventListener("change", apply);
  }, []);

  useEffect(() => {
    const poll = () => {
      if (timer.current) clearTimeout(timer.current);
      const wait = document.visibilityState === "hidden" ? 60_000 : failures.current ? Math.min(30_000, 1000 * 2 ** failures.current) : 15_000;
      timer.current = setTimeout(async () => {
        if (document.visibilityState !== "hidden") await refresh();
        poll();
      }, wait);
    };
    // Focus and visibility often fire together right after a load; skip a refresh that would repeat it.
    const fresh = () => Date.now() - loadedAt.current < 5000;
    const onFocus = () => {
      if (!fresh()) void refresh();
    };
    const onOffline = () => setTone("offline");
    const onOnline = () => void refresh();
    const onVisible = () => {
      if (document.visibilityState === "visible" && !fresh()) void refresh();
    };
    window.addEventListener("focus", onFocus);
    window.addEventListener("offline", onOffline);
    window.addEventListener("online", onOnline);
    document.addEventListener("visibilitychange", onVisible);
    poll();
    return () => {
      window.removeEventListener("focus", onFocus);
      window.removeEventListener("offline", onOffline);
      window.removeEventListener("online", onOnline);
      document.removeEventListener("visibilitychange", onVisible);
      if (timer.current) clearTimeout(timer.current);
      if (backTimer.current) clearTimeout(backTimer.current);
    };
  }, [refresh]);

  function retry() {
    setMessage("");
    const gate = gateRef.current;
    gateStarted.current = performance.now();
    gate?.start();
    setPhase("pending");
    billsFirst.current = loadBills();
    void load(rangeRef.current).catch(() => {
      if (!navigator.onLine) setTone("offline");
      else gateRef.current?.fail();
    });
  }

  function chooseRange(next: Range) {
    if (offline) return;
    setRange(next);
    rangeRef.current = next;
    const params = new URLSearchParams(window.location.search);
    params.set("range", next);
    window.history.replaceState(null, "", `/finance?${params.toString()}`);
    void load(next).catch(() => setMessage("Finance is unavailable."));
  }

  const offline = tone === "offline" || tone === "reconnecting";
  const clock = asOf ? `asOf=${encodeURIComponent(asOf)}` : "";
  const withClock = (path: string) => (clock ? `${path}${path.includes("?") ? "&" : "?"}${clock}` : path);
  const weekQuery = new URLSearchParams();
  if (overview) weekQuery.set("week", overview.weekStart);
  if (asOf) weekQuery.set("asOf", asOf);

  const chartOn = overview ? showNetWorthChart(production, hasNetWorthHistory(overview.chart.points)) && !offline : false;
  const captionOn =
    overview != null && chartOn && Boolean(overview.chart.caption) && !(production && /no history imported|\(7\.5%\)/.test(overview.chart.caption));
  const changeTone = overview?.chart.changeTone || "flat";
  const changeColor = changeTone === "down" ? ALERT : changeTone === "up" ? ABOVE : "var(--muted)";
  const planOn = overview ? showMonthBudget(production, overview.month) : false;
  const cashFlow = overview?.flow ? monthCashFlow(overview.flow) : null;
  // Income, spent and net share one format, so the three always add up as shown.
  const flowCents = cashFlow ? anyCents(cashFlow.incomeCents, cashFlow.spentCents, cashFlow.netCents) : false;
  const week = overview ? weekCapsSummary(overview.caps) : null;
  const txnCount = overview ? overview.recent.length : 0;
  const openPanel = panel && overview ? panel : "";

  const headline = overview ? (
    <>
      <span className="min-w-0 flex-1">
        <span className="block text-meta text-muted">Net worth</span>
        <span className="mt-2 block font-normal leading-none tabular-nums text-ink" data-net-worth={overview.netWorthCents}>
          <span className="text-ui-40 tracking-tight">{dollars(overview.netWorthCents)}</span>
          <span className="text-section text-muted">.{centsPart(overview.netWorthCents)}</span>
        </span>
        {captionOn ? (
          <span className="mt-2 flex items-center gap-1 text-body" style={{ color: changeColor }} data-change={overview.chart.caption} data-tone={changeTone}>
            <TrendMark tone={changeTone} color={changeColor} />
            <span>{overview.chart.caption}</span>
            <span className="text-muted">{overview.chart.range}</span>
          </span>
        ) : null}
      </span>
      {chartOn ? <Icon name="chevron" size={16} className="mb-1 shrink-0 text-inactive" /> : null}
    </>
  ) : null;

  const panelBody =
    openPanel === "net-worth" && overview ? (
      <div className="px-5 py-5" data-panel="net-worth">
        <NetWorthChart netWorthCents={overview.netWorthCents} chart={overview.chart} showCaption={captionOn} showChart>
          <div className="mt-3 flex gap-1" role="group" aria-label="Chart period">
            {RANGES.map((item) => (
              <button
                key={item}
                type="button"
                aria-pressed={range === item}
                disabled={offline}
                className={`min-h-11 flex-1 rounded-full text-meta disabled:opacity-40 ${range === item ? "bg-ink text-page" : "text-muted"}`}
                onClick={() => chooseRange(item)}
              >
                {item}
              </button>
            ))}
          </div>
          {offline ? (
            <p role="status" data-panel-offline="true" className="mt-2 text-meta text-muted">
              Offline. The period can change once you’re back online.
            </p>
          ) : null}
        </NetWorthChart>
        <Link href={withClock("/finance/accounts")} className="mt-6 flex min-h-11 items-center justify-between border-t border-line pt-3 text-body text-ink">
          <span>Accounts</span>
          <Icon name="chevron" size={16} className="shrink-0 text-inactive" />
        </Link>
      </div>
    ) : openPanel === "flow" && overview?.flow ? (
      <div className="px-5 py-5" data-panel="flow">
        <IncomeSpent flow={overview.flow} bare />
      </div>
    ) : null;

  const panelNode = (panelWide: boolean) =>
    panelBody ? (
      <OverlayPanel wide={panelWide} title={openPanel === "net-worth" ? "Net worth" : "Income and spending"} onClose={() => setPanel("")}>
        {panelBody}
      </OverlayPanel>
    ) : null;

  return (
    <main className="finance-type relative mx-auto w-full max-w-[1080px] text-ink" data-ready={overview ? "true" : "false"} data-layout="calm">
      <div className="pointer-events-none absolute inset-x-0 top-0 z-20">
        {tone === "offline" && updated ? (
          <p role="status" data-offline="true" data-link="offline" className="pointer-events-none mx-4 mt-3 rounded-2xl border border-line bg-surface px-3.5 py-3 text-body font-medium text-ink">
            Offline
            <span className="mt-0.5 block text-meta font-normal text-muted">Last updated {updated}</span>
            <span className="block text-meta font-normal text-muted">America/Detroit</span>
          </p>
        ) : null}
        {tone === "reconnecting" ? (
          <p role="status" data-offline="true" data-link="reconnecting" className="pointer-events-none mx-4 mt-3 rounded-2xl border border-[color-mix(in_srgb,var(--warn)_35%,transparent)] bg-[color-mix(in_srgb,var(--warn)_14%,var(--surface))] px-3.5 py-3 text-body font-medium text-ink">
            Reconnecting…
          </p>
        ) : null}
        {tone === "back" ? (
          <p role="status" data-link="back" className="pointer-events-none mx-4 mt-3 flex items-center justify-between gap-3 rounded-2xl border border-line bg-surface px-3.5 py-3 text-body font-medium text-ink">
            <span>Back online</span>
            <button type="button" className="pointer-events-auto min-h-11 px-2 text-meta font-medium text-muted" onClick={() => setTone("")}>
              Dismiss
            </button>
          </p>
        ) : null}
      </div>
      <div className="relative">
        <header className="flex items-center justify-between px-5 pb-1 pt-2">
          <p className="text-meta text-muted"><Wordmark /></p>
          <SettingsLink />
        </header>
        {skeletonOn && refreshing && overview ? <RefreshBar /> : null}
      </div>
      <div className="px-5">
        <h1 className="text-title font-medium">Finance</h1>
      </div>
      <div className="mt-3">
        <FinanceTabs />
      </div>
      {!skeletonOn && !overview ? <p className="px-5 py-8 text-body text-muted">{message || "Loading finance…"}</p> : null}
      {skeletonOn && phase === "skeleton" && !overview ? <OverviewSkeleton /> : null}
      {skeletonOn && phase === "error" && !overview ? <LoadError onRetry={retry} /> : null}
      {overview ? (
        <div className={wide && openPanel ? "flex min-w-0 items-start gap-6" : ""}>
          <div className="reveal min-w-0 flex-1 px-5 pb-10 lg:max-w-[600px]" data-reveal="overview">
            <section className="pt-7" data-headline="net-worth">
              {chartOn ? (
                <button type="button" data-open="net-worth" aria-expanded={openPanel === "net-worth"} className="flex w-full items-end gap-3 text-left text-ink" onClick={() => setPanel("net-worth")}>
                  {headline}
                </button>
              ) : (
                <div className="flex w-full items-end gap-3">{headline}</div>
              )}
            </section>
            {sectionHold ? (
              <MonthSkeleton />
            ) : (
              <ul className="mt-8 border-t border-line" aria-label="This month at a glance">
                <Row
                  name="month"
                  label="Spent this month"
                  value={money(overview.month.spentCents, false)}
                  note={
                    planOn && overview.month.planCents != null
                      ? `${overview.month.percent}% of ${money(overview.month.planCents, false)} plan · day ${overview.month.day} of ${overview.month.days}`
                      : `Day ${overview.month.day} of ${overview.month.days}`
                  }
                  href={withClock("/finance/spending?period=month")}
                >
                  {planOn && overview.month.percent != null ? (
                    <span className="relative mt-2 block h-1 rounded-full bg-line" data-month-bar={overview.month.percent}>
                      <span
                        className="block h-full rounded-full"
                        style={{ width: `${Math.max(0, Math.min(100, overview.month.percent))}%`, background: overview.month.percent > 100 ? ALERT : "var(--brand)" }}
                      />
                      <span className="absolute -top-1 h-3 w-px bg-ink" style={{ left: `${Math.min(100, Math.round((overview.month.day / overview.month.days) * 100))}%` }} />
                    </span>
                  ) : null}
                </Row>
                {cashFlow ? (
                  <Row
                    name="flow"
                    label="Income − spending"
                    value={money(cashFlow.netCents, flowCents, true)}
                    valueAlert={cashFlow.netCents < 0}
                    note={`${money(cashFlow.incomeCents, flowCents)} in · ${money(cashFlow.spentCents, flowCents)} spent`}
                    onOpen={() => setPanel("flow")}
                    open={openPanel === "flow"}
                  />
                ) : null}
                {week ? (
                  <Row
                    name="week"
                    label={overview.label}
                    value={week.capCents ? `${money(week.spentCents)} of ${money(week.capCents)}` : money(week.spentCents)}
                    note={weekCapsNote(week, overview.daysLeft)}
                    alert={week.over.length > 0}
                    href={withClock("/finance/spending?period=week")}
                  />
                ) : null}
                <Row
                  name="bills"
                  late={billsLate}
                  label="Bills"
                  value={bills && bills.dueCents ? money(bills.dueCents) : undefined}
                  note={
                    bills
                      ? billsDueParts(bills).map((part, index) => (
                          <span key={part.text} style={part.alert ? NOTE_ALERT : undefined} data-note-part={part.alert ? "alert" : "plain"}>
                            {index ? " · " : ""}
                            {part.text}
                          </span>
                        ))
                      : undefined
                  }
                  href={withClock("/finance/bills")}
                />
                <Row
                  name="transactions"
                  label="Transactions"
                  note={overview.empty ? "None this week" : `${txnCount} this week`}
                  href={`/finance/transactions${weekQuery.toString() ? `?${weekQuery.toString()}` : ""}`}
                />
              </ul>
            )}
          </div>
          {wide ? panelNode(true) : null}
        </div>
      ) : null}
      {!wide ? panelNode(false) : null}
    </main>
  );
}
