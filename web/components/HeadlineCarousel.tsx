"use client";

import Link from "next/link";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent as ReactPointerEvent } from "react";
import { cardView, chartXs, daysInMonth, shownRange, toneClass, visibleRanges } from "../lib/headline.mjs";
import { easingFor, MOTION, prefersReducedMotion } from "../lib/motion.mjs";
import { Icon } from "./Icon";

export const RANGES = ["1W", "1M", "YTD", "1Y", "All"] as const;
export type Range = (typeof RANGES)[number];

export type HeadlinePoint = { date: string | null; cents: number; label: string };
export type HeadlineCard = {
  key: "netWorth" | "cash" | "debt" | "spent" | "income";
  label: string;
  valueCents: number | null;
  source: "daily" | "series" | "transactions" | "none";
  points: HeadlinePoint[];
  compare?: HeadlinePoint[];
  change: { text: string; deltaCents: number; tone: "good" | "bad" | "neutral" | "flat"; versus?: string; label?: string } | null;
  historyStart: string | null;
  history: boolean;
};
export type Headline = { range: string; today: string; cards: HeadlineCard[]; excludedGroups?: number };

/** Overview reopens on the last card viewed. Per-browser convenience only, so every access is guarded. */
export const CARD_KEY = "joehub.finance.headline";

const CHART_W = 390;
// The viewBox height. The chart box is 160px on a phone and 200px on desktop; the SVG stretches to fit, and every
// stroke uses non-scaling-stroke, so lines and dashes keep their weight at either size.
const CHART_H = 160;
// Samples per line while a period change morphs it. Once settled, the exact points are drawn.
const SAMPLES = 96;

const STROKE: Record<string, string> = { good: "var(--gain)", bad: "var(--warn)" };

function dollars(cents: number) {
  const rounded = Math.round(cents);
  const whole = Math.trunc(Math.abs(rounded) / 100);
  return `${rounded < 0 ? "−" : ""}$${whole.toLocaleString("en-US")}`;
}

function centsPart(cents: number) {
  return `.${String(Math.abs(Math.round(cents)) % 100).padStart(2, "0")}`;
}

type Line = { xs: number[]; ys: number[] };

/** The line sampled at evenly spaced x positions between its first and last point, for the morph. */
function resample(line: Line, count = SAMPLES): Line {
  const { xs, ys } = line;
  if (!xs.length) return { xs: [], ys: [] };
  if (xs.length === 1) return { xs: Array(count).fill(xs[0]), ys: Array(count).fill(ys[0]) };
  const x0 = xs[0];
  const x1 = xs[xs.length - 1];
  const outX: number[] = [];
  const outY: number[] = [];
  let at = 0;
  for (let index = 0; index < count; index += 1) {
    const x = x0 + ((x1 - x0) * index) / (count - 1);
    while (at < xs.length - 2 && xs[at + 1] < x) at += 1;
    const left = xs[at];
    const right = xs[at + 1];
    const fraction = right > left ? Math.min(1, Math.max(0, (x - left) / (right - left))) : 0;
    outX.push(x);
    outY.push(ys[at] + (ys[at + 1] - ys[at]) * fraction);
  }
  return { xs: outX, ys: outY };
}

const EASE = easingFor(MOTION.easeStandard);

/**
 * A period change moves the line from the shape on screen to the new one (--motion-slow, --ease-standard; none
 * under reduced motion). Only the card in view animates: the other four snap, so a swipe never competes with
 * four redraws. A change mid-animation starts from where the line is, not from where it was headed. While it
 * moves, both shapes are sampled at the same count; once it settles, the exact points are drawn.
 */
function useChartMotion(line: Line, animate: boolean) {
  const shown = useRef<Line | null>(null);
  const key = `${line.xs.join(",")}|${line.ys.join(",")}`;
  const [frame, setFrame] = useState(() => ({ line, settled: true, key }));
  useEffect(() => {
    const start = shown.current;
    shown.current = line;
    if (!animate || !start || start.xs.length < 2 || line.xs.length < 2 || prefersReducedMotion()) {
      setFrame({ line, settled: true, key });
      return undefined;
    }
    const from = resample(start);
    const to = resample(line);
    const t0 = performance.now();
    let raf = 0;
    const step = (now: number) => {
      const t = Math.min(1, (now - t0) / MOTION.slowMs);
      const eased = EASE(t);
      const next =
        t >= 1
          ? line
          : { xs: from.xs.map((x, index) => x + (to.xs[index] - x) * eased), ys: from.ys.map((y, index) => y + (to.ys[index] - y) * eased) };
      shown.current = next;
      setFrame({ line: next, settled: t >= 1, key });
      if (t < 1) raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  return { ...frame, settled: frame.settled && frame.key === key };
}

function yDomain(values: number[]) {
  if (!values.length) return { lo: 0, hi: 1, include: false };
  const low = Math.min(...values);
  const high = Math.max(...values);
  const span = high - low;
  const include = (low <= 0 && high >= 0) || span <= 0 || span >= 0.25 * Math.min(Math.abs(low), Math.abs(high));
  const lo = include ? Math.min(low, 0) : low;
  const hi = include ? Math.max(high, 0) : high;
  const pad = (hi - lo) * 0.1 || 1000;
  return { lo: lo - pad, hi: hi + pad, include };
}

function yScale(values: number[]) {
  const domain = yDomain(values);
  return { ...domain, y: (value: number) => ((domain.hi - value) / (domain.hi - domain.lo || 1)) * CHART_H };
}

function path(line: Line, y: (value: number) => number) {
  return line.xs.map((x, index) => `${index ? "L" : "M"}${(x * CHART_W).toFixed(2)},${y(line.ys[index]).toFixed(2)}`).join(" ");
}

/**
 * The chart (FP): the line in its card's color (gain when the period went the good way, warn when it went a bad
 * way, ink otherwise) over a soft wash of the same color, a dotted line at where the period started, and, for
 * spent and income, last month's running total as a faint dashed line behind this month's.
 */
function ChartPaths({ id, line, compare, scale, stroke, baseline }: { id: string; line: Line; compare: Line | null; scale: ReturnType<typeof yScale>; stroke: string; baseline: number | null }) {
  if (line.xs.length < 2 && !(compare && compare.xs.length >= 2)) return null;
  const main = line.xs.length >= 2 ? path(line, scale.y) : "";
  const bottom = scale.include ? scale.y(0) : CHART_H;
  const first = line.xs[0] * CHART_W;
  const last = line.xs[line.xs.length - 1] * CHART_W;
  const area = main ? `${main} L${last.toFixed(2)},${bottom.toFixed(2)} L${first.toFixed(2)},${bottom.toFixed(2)} Z` : "";
  return (
    <>
      <defs>
        <linearGradient id={id} x1="0" x2="0" y1="0" y2="1">
          <stop offset="0" stopColor={stroke} stopOpacity="0.16" />
          <stop offset="1" stopColor={stroke} stopOpacity="0" />
        </linearGradient>
      </defs>
      {scale.include ? <line x1="0" x2={CHART_W} y1={scale.y(0)} y2={scale.y(0)} stroke="var(--zero-line)" strokeWidth="1" vectorEffect="non-scaling-stroke" /> : null}
      {baseline != null ? (
        <line x1="0" x2={CHART_W} y1={scale.y(baseline)} y2={scale.y(baseline)} stroke="var(--muted)" strokeWidth="1" strokeDasharray="1 4" strokeLinecap="round" opacity="0.7" vectorEffect="non-scaling-stroke" data-baseline-line="true" />
      ) : null}
      {compare && compare.xs.length >= 2 ? (
        <path d={path(compare, scale.y)} fill="none" stroke="var(--muted)" strokeWidth="1.5" strokeDasharray="4 4" strokeLinejoin="round" opacity="0.6" vectorEffect="non-scaling-stroke" data-compare-line="true" />
      ) : null}
      {area ? <path d={area} fill={`url(#${id})`} /> : null}
      {main ? <path d={main} fill="none" stroke={stroke} strokeWidth="2" strokeLinejoin="round" strokeLinecap="round" vectorEffect="non-scaling-stroke" data-line="true" /> : null}
    </>
  );
}

/** The "0" label sits in HTML, so the stretched chart never stretches the text. */
function ZeroLabel({ scale }: { scale: ReturnType<typeof yScale> }) {
  if (!scale.include) return null;
  const base = scale.y(0);
  const top = base < 18 ? base + 2 : base - 16;
  return (
    <span className="pointer-events-none absolute right-0 text-meta text-muted" style={{ top: `${(top / CHART_H) * 100}%` }} data-zero="true">
      0
    </span>
  );
}

function TrendMark({ deltaCents }: { deltaCents: number }) {
  if (!deltaCents) return null;
  const d = deltaCents < 0 ? "M3 7l6 6 4-4 8 8M15 17h6v-6" : "M3 17l6-6 4 4 8-8M15 7h6v6";
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d={d} />
    </svg>
  );
}

const MONTH_NAMES = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

function monthName(ymd: string | null | undefined) {
  return ymd ? MONTH_NAMES[Number(ymd.slice(5, 7)) - 1] || "" : "";
}

/** The muted dates under a chart: where the line starts, and where it ends (Today when it is today). */
function axisLabels(card: HeadlineCard, today: string, flow: boolean) {
  const points = card.points;
  if (flow) {
    const anchor = points[0]?.date || today;
    const month = monthName(anchor);
    return { left: `${month} 1`, right: `${month} ${daysInMonth(anchor)}` };
  }
  if (points.length < 2) return null;
  const last = points[points.length - 1];
  return { left: points[0].label, right: last.date === today ? "Today" : last.label };
}

type CardProps = {
  card: HeadlineCard;
  index: number;
  count: number;
  range: string;
  today: string;
  active: boolean;
  production: boolean;
  href?: string;
  onOpen?: () => void;
  onPayoff?: () => void;
};

/**
 * One headline card. Dragging along the chart scrubs: the number shows that day's value, the change line shows
 * its date (and, for spent and income, last month's figure on the same day), and a hairline marks the spot. All
 * of it is written straight to the DOM once per frame, so a drag never re-renders React. Releasing puts today back.
 */
function Card({ card, index, count, range, today, active, production, href, onOpen, onPayoff }: CardProps) {
  const view = cardView(card, production);
  const flow = card.key === "spent" || card.key === "income";
  const values = card.points.map((point) => point.cents);
  const compareRaw = flow && view.chart ? card.compare || [] : [];
  const xs = chartXs(card.points, { flow, compare: compareRaw });
  const compareXs = compareRaw.length ? chartXs(compareRaw, { flow: true, compare: card.points.length ? card.points : compareRaw }) : [];
  const line = useMemo<Line>(() => (view.chart ? { xs, ys: values } : { xs: [], ys: [] }), [view.chart, xs.join(","), values.join(",")]); // eslint-disable-line react-hooks/exhaustive-deps
  const compare: Line | null = compareRaw.length ? { xs: compareXs, ys: compareRaw.map((point) => point.cents) } : null;
  const frame = useChartMotion(line, active);
  const scale = yScale([...frame.line.ys, ...values, ...(compare ? compare.ys : [])]);
  const stroke = (view.change && STROKE[view.change.tone]) || "var(--ink)";
  const baseline = !flow && values.length >= 2 ? values[0] : null;
  const axis = view.chart ? axisLabels(card, today, flow) : null;
  const gradientId = `headline-wash-${card.key}`;
  const wholeRef = useRef<HTMLSpanElement>(null);
  const centsRef = useRef<HTMLSpanElement>(null);
  const changeRef = useRef<HTMLSpanElement>(null);
  const scrubRef = useRef<HTMLSpanElement>(null);
  const markerRef = useRef<HTMLSpanElement>(null);
  const dotRef = useRef<HTMLSpanElement>(null);
  const endRef = useRef<HTMLSpanElement>(null);
  const cardRef = useRef<HTMLElement>(null);
  const drag = useRef<{ id: number; x: number; raf: number; index: number; rect: DOMRect | null } | null>(null);
  const latest = useRef({ card, values, xs, compareRaw, scale });
  latest.current = { card, values, xs, compareRaw, scale };
  const value = card.valueCents ?? 0;

  const paint = useCallback(() => {
    const state = drag.current;
    if (!state || !state.rect) return;
    state.raf = 0;
    const { card: shown, values: series, xs: places, compareRaw: lastMonth, scale: yAt } = latest.current;
    if (series.length < 2) return;
    const fraction = Math.min(1, Math.max(0, (state.x - state.rect.left) / (state.rect.width || 1)));
    // The nearest recorded point by position; past today's end, today.
    let at = 0;
    for (let probe = 1; probe < places.length; probe += 1) if (Math.abs(places[probe] - fraction) < Math.abs(places[at] - fraction)) at = probe;
    if (at === state.index) return;
    state.index = at;
    const cents = series[at];
    const point = shown.points[at];
    let label = point?.label || "";
    if (lastMonth.length && point?.date) {
      const same = lastMonth.find((row) => row.date && Number(row.date.slice(8)) === Number(point.date!.slice(8)));
      if (same) label = `${label} · ${monthName(same.date)} ${dollars(same.cents)}`;
    }
    if (wholeRef.current) wholeRef.current.textContent = dollars(cents);
    if (centsRef.current) centsRef.current.textContent = centsPart(cents);
    if (scrubRef.current) scrubRef.current.textContent = label;
    if (markerRef.current) markerRef.current.style.left = `${places[at] * 100}%`;
    if (dotRef.current) dotRef.current.style.top = `${(yAt.y(cents) / CHART_H) * 100}%`;
    if (endRef.current) endRef.current.style.opacity = "0";
    cardRef.current?.setAttribute("data-scrub", String(cents));
  }, []);

  const restore = useCallback(() => {
    const state = drag.current;
    if (state?.raf) cancelAnimationFrame(state.raf);
    drag.current = null;
    const now = latest.current.card.valueCents ?? 0;
    if (wholeRef.current) wholeRef.current.textContent = dollars(now);
    if (centsRef.current) centsRef.current.textContent = centsPart(now);
    if (changeRef.current) changeRef.current.style.display = "";
    if (scrubRef.current) scrubRef.current.style.display = "none";
    if (markerRef.current) markerRef.current.style.display = "none";
    if (endRef.current) endRef.current.style.opacity = "";
    cardRef.current?.removeAttribute("data-scrub");
  }, []);

  const begin = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.pointerType === "mouse" && event.button !== 0) return;
    event.currentTarget.setPointerCapture?.(event.pointerId);
    drag.current = { id: event.pointerId, x: event.clientX, raf: 0, index: -1, rect: event.currentTarget.getBoundingClientRect() };
    if (changeRef.current) changeRef.current.style.display = "none";
    if (scrubRef.current) scrubRef.current.style.display = "";
    if (markerRef.current) markerRef.current.style.display = "";
    paint();
  };
  const move = (event: ReactPointerEvent<HTMLDivElement>) => {
    const state = drag.current;
    if (!state || state.id !== event.pointerId) return;
    state.x = event.clientX;
    if (!state.raf) state.raf = requestAnimationFrame(paint);
  };
  const end = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (drag.current && drag.current.id === event.pointerId) restore();
  };
  useEffect(() => () => restore(), [restore]);

  const changeTone = view.change ? toneClass(view.change.tone) : "text-muted";
  const figure = (
    <>
      <span className="block text-meta text-muted">{card.label}</span>
      <span className="mt-2 block font-normal leading-none tabular-nums text-ink" data-value={card.valueCents ?? ""}>
        {card.valueCents == null ? (
          <span className="text-ui-40 tracking-tight text-muted">—</span>
        ) : (
          <>
            <span ref={wholeRef} className="text-ui-40 tracking-tight">
              {dollars(value)}
            </span>
            <span ref={centsRef} className="text-section text-muted">
              {centsPart(value)}
            </span>
          </>
        )}
      </span>
    </>
  );
  const way = href ? (
    <Link href={href} className="flex w-full items-end gap-3 text-left text-ink" data-open={card.key}>
      <span className="min-w-0 flex-1">{figure}</span>
      <Icon name="chevron" size={16} className="mb-1 shrink-0 text-inactive" />
    </Link>
  ) : onOpen ? (
    <button type="button" className="flex w-full items-end gap-3 text-left text-ink" data-open={card.key} onClick={onOpen}>
      <span className="min-w-0 flex-1">{figure}</span>
      <Icon name="chevron" size={16} className="mb-1 shrink-0 text-inactive" />
    </button>
  ) : (
    <span className="block">{figure}</span>
  );

  const lastPoint = card.points[card.points.length - 1];
  const endX = frame.line.xs.length ? frame.line.xs[frame.line.xs.length - 1] : null;
  const endY = frame.line.ys.length ? frame.line.ys[frame.line.ys.length - 1] : null;

  return (
    <section
      ref={cardRef}
      role="group"
      aria-roledescription="slide"
      aria-label={`${card.label}, ${index + 1} of ${count}`}
      data-card={card.key}
      className="w-full shrink-0 snap-center snap-always self-start px-5"
    >
      {way}
      <p className="mt-2 flex min-h-6 items-center gap-1 text-body">
        <span ref={changeRef} className={`flex flex-wrap items-center gap-x-1 ${changeTone}`} data-change={view.change ? view.change.text : undefined} data-tone={view.change ? view.change.tone : undefined}>
          {view.change ? (
            <>
              <TrendMark deltaCents={view.change.deltaCents} />
              <span>{view.change.text}</span>
              <span className="text-muted" data-change-label="true">{view.change.label || (view.change.versus ? `vs. ${view.change.versus}` : range)}</span>
            </>
          ) : view.note ? (
            <span className="text-meta text-muted" data-history-note={card.historyStart || ""}>
              {view.note}
            </span>
          ) : null}
        </span>
        <span ref={scrubRef} className="text-muted" data-scrub-label="true" style={{ display: "none" }} />
      </p>
      {onPayoff && card.valueCents ? (
        <button type="button" data-open-payoff="true" className="mt-1 flex min-h-11 items-center text-meta font-medium text-muted" onClick={onPayoff}>
          Payoff plans
          <Icon name="chevron" size={14} className="ml-1 text-inactive" />
        </button>
      ) : null}
      {view.chart ? (
        <div
          className="mt-4 cursor-crosshair select-none"
          style={{ touchAction: "pan-y" }}
          data-chart={flow ? "month" : range}
          data-kind={card.key === "netWorth" ? "net-worth" : card.key}
          data-settled={frame.settled ? "true" : "false"}
          data-points={values.join(",")}
          data-xs={xs.map((x) => x.toFixed(4)).join(",")}
          data-compare={compare ? compare.ys.join(",") : undefined}
          data-stroke={view.change?.tone || "flat"}
          data-baseline={scale.include ? "true" : "false"}
          onPointerDown={begin}
          onPointerMove={move}
          onPointerUp={end}
          onPointerCancel={end}
          onLostPointerCapture={end}
        >
          <div className="relative h-[160px] w-full lg:h-[200px]">
            <svg viewBox={`0 0 ${CHART_W} ${CHART_H}`} className="block h-full w-full overflow-visible" role="img" aria-label={`${card.label} chart, ${flow ? "this month against last month" : range}`} preserveAspectRatio="none">
              <ChartPaths id={gradientId} line={frame.line} compare={compare} scale={scale} stroke={stroke} baseline={baseline} />
            </svg>
            <ZeroLabel scale={scale} />
            {endX != null && endY != null && (!lastPoint?.date || lastPoint.date === today) ? (
              <span
                ref={endRef}
                className="pointer-events-none absolute h-2 w-2 -translate-x-1/2 -translate-y-1/2 rounded-full ring-2 ring-page transition-opacity duration-quick"
                style={{ left: `${endX * 100}%`, top: `${(scale.y(endY) / CHART_H) * 100}%`, background: stroke }}
                aria-hidden="true"
                data-end-dot="true"
              />
            ) : null}
            <span ref={markerRef} className="pointer-events-none absolute inset-y-0 w-px bg-muted" style={{ display: "none" }} aria-hidden="true" data-marker="true">
              <span ref={dotRef} className="absolute left-0 h-2.5 w-2.5 -translate-x-1/2 -translate-y-1/2 rounded-full ring-2 ring-page" style={{ left: "0.5px", background: stroke }} />
            </span>
          </div>
          {axis ? (
            <div className="mt-1.5 flex justify-between text-meta text-muted tabular-nums" data-axis="true">
              <span>{axis.left}</span>
              <span>{axis.right}</span>
            </div>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}

function readSaved(keys: string[]) {
  try {
    const saved = window.localStorage.getItem(CARD_KEY);
    const at = saved ? keys.indexOf(saved) : -1;
    return at < 0 ? 0 : at;
  } catch {
    return 0;
  }
}

function save(key: string) {
  try {
    window.localStorage.setItem(CARD_KEY, key);
  } catch {
    /* remembering the card is a convenience */
  }
}

export function HeadlineCarousel({
  headline,
  range,
  production,
  offline,
  onRange,
  hrefFor,
  onOpenFlow,
  onOpenPayoff,
}: {
  headline: Headline;
  range: Range;
  production: boolean;
  offline: boolean;
  onRange: (range: Range) => void;
  hrefFor: (key: HeadlineCard["key"]) => string | undefined;
  onOpenFlow: () => void;
  onOpenPayoff?: () => void;
}) {
  const cards = headline.cards;
  const keys = cards.map((card) => card.key);
  // The pills belong to the balance cards, which share one daily history: a period that would draw the same line
  // as All is left out, and when the chosen one is left out, All is the one marked (it draws the same line).
  const balance = cards.find((card) => card.key === "netWorth" && card.source === "daily") || cards.find((card) => card.source === "daily");
  const ranges = visibleRanges(headline.today, balance?.history ? balance.historyStart : null) as Range[];
  const marked = shownRange(range, ranges) as Range;
  const scroller = useRef<HTMLDivElement>(null);
  const [active, setActive] = useState(0);
  const activeRef = useRef(0);
  const scrollRaf = useRef(0);
  activeRef.current = active;

  // Reopen on the last card viewed, before the first paint, with no scroll animation.
  useLayoutEffect(() => {
    const node = scroller.current;
    const start = readSaved(keys);
    if (node) node.scrollLeft = start * node.clientWidth;
    setActive(start);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // The row is as tall as the card in view: a card with no chart yet is just its number and the note, so the
  // rows below sit right under it instead of under blank space.
  useLayoutEffect(() => {
    const node = scroller.current;
    const shown = node?.children[active] as HTMLElement | undefined;
    if (!node || !shown) return undefined;
    const fit = () => {
      node.style.height = `${shown.offsetHeight}px`;
    };
    fit();
    if (typeof ResizeObserver === "undefined") return undefined;
    const watch = new ResizeObserver(fit);
    watch.observe(shown);
    return () => watch.disconnect();
  }, [active, headline]);

  // After a resize, stay on the same card.
  useEffect(() => {
    const onResize = () => {
      const node = scroller.current;
      if (node) node.scrollLeft = activeRef.current * node.clientWidth;
    };
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);

  const activeCard = cards[active];
  const flowInView = activeCard?.key === "spent" || activeCard?.key === "income";
  // Pills show on the balance cards once any of them draws a line. A period already picked keeps them, so a
  // period that happens to have no line can always be changed back.
  const pills = cards.some((card) => card.key !== "spent" && card.key !== "income" && cardView(card, production).chart) || range !== "YTD";

  const onScroll = () => {
    if (scrollRaf.current) return;
    scrollRaf.current = requestAnimationFrame(() => {
      scrollRaf.current = 0;
      const node = scroller.current;
      if (!node || !node.clientWidth) return;
      const at = Math.max(0, Math.min(cards.length - 1, Math.round(node.scrollLeft / node.clientWidth)));
      if (at !== activeRef.current) {
        activeRef.current = at;
        setActive(at);
        save(keys[at]);
      }
    });
  };
  useEffect(() => () => cancelAnimationFrame(scrollRaf.current), []);

  const go = (at: number) => {
    const next = Math.max(0, Math.min(cards.length - 1, at));
    const node = scroller.current;
    activeRef.current = next;
    setActive(next);
    save(keys[next]);
    if (node) node.scrollTo({ left: next * node.clientWidth, behavior: prefersReducedMotion() ? "auto" : "smooth" });
  };

  const onKey = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === "ArrowRight") {
      event.preventDefault();
      go(activeRef.current + 1);
    } else if (event.key === "ArrowLeft") {
      event.preventDefault();
      go(activeRef.current - 1);
    }
  };

  return (
    <section className="pt-5" role="region" aria-roledescription="carousel" aria-label="Headline figures" data-headline={keys[active]} onKeyDown={onKey}>
      <div
        ref={scroller}
        className="scroll-x -mx-5 flex snap-x snap-mandatory items-start overflow-x-auto overflow-y-hidden overscroll-x-contain"
        tabIndex={0}
        aria-label="Swipe or use the arrow keys to change figures"
        onScroll={onScroll}
        data-carousel="headline"
      >
        {cards.map((card, index) => (
          <Card
            key={card.key}
            card={card}
            index={index}
            count={cards.length}
            range={shownRange(headline.range, ranges)}
            today={headline.today}
            active={index === active}
            production={production}
            href={hrefFor(card.key)}
            onOpen={card.key === "income" ? onOpenFlow : undefined}
            onPayoff={card.key === "debt" ? onOpenPayoff : undefined}
          />
        ))}
      </div>
      <div className="mt-3 flex min-h-11 items-center" data-under-chart={flowInView ? "legend" : "pills"}>
        {flowInView ? (
          activeCard && cardView(activeCard, production).chart ? (
            <p className="flex w-full items-center justify-center gap-5 text-meta text-muted" data-legend="true">
              <span className="flex items-center gap-2">
                <span className="block h-0.5 w-4 rounded-full" style={{ background: (activeCard.change && STROKE[activeCard.change.tone]) || "var(--ink)" }} aria-hidden="true" />
                This month
              </span>
              {activeCard.compare && activeCard.compare.length ? (
                <span className="flex items-center gap-2">
                  <span className="block w-4 border-t-[1.5px] border-dashed border-muted" aria-hidden="true" />
                  Last month
                </span>
              ) : null}
            </p>
          ) : null
        ) : pills ? (
          <div className="flex w-full gap-1" role="group" aria-label="Chart period">
            {ranges.map((item) => (
              <button
                key={item}
                type="button"
                aria-pressed={marked === item}
                disabled={offline}
                className={`min-h-11 flex-1 rounded-full text-meta transition-colors duration-quick disabled:opacity-40 ${marked === item ? "bg-ink text-page" : "text-muted"}`}
                onClick={() => onRange(item)}
              >
                {item}
              </button>
            ))}
          </div>
        ) : null}
      </div>
      <div className="mt-1 flex items-center justify-center">
        <button type="button" className="hidden h-11 w-11 items-center justify-center text-muted disabled:opacity-30 lg:flex" aria-label="Previous figure" disabled={active === 0} onClick={() => go(active - 1)} data-step="previous">
          <Icon name="chevron" size={16} className="rotate-180" />
        </button>
        <div className="flex" role="group" aria-label="Choose a figure">
          {cards.map((card, index) => (
            <button
              key={card.key}
              type="button"
              className="flex h-11 w-8 items-center justify-center"
              aria-label={card.label}
              aria-current={index === active ? "true" : undefined}
              data-dot={card.key}
              onClick={() => go(index)}
            >
              <span className={`block h-1.5 rounded-full transition-all duration-quick ${index === active ? "w-4 bg-ink" : "w-1.5 bg-line"}`} />
            </button>
          ))}
        </div>
        <button type="button" className="hidden h-11 w-11 items-center justify-center text-muted disabled:opacity-30 lg:flex" aria-label="Next figure" disabled={active === cards.length - 1} onClick={() => go(active + 1)} data-step="next">
          <Icon name="chevron" size={16} />
        </button>
      </div>
      {offline ? (
        <p role="status" data-panel-offline="true" className="mt-2 text-meta text-muted">
          Offline. The period can change once you’re back online.
        </p>
      ) : null}
    </section>
  );
}
