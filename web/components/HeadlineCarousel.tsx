"use client";

import Link from "next/link";
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type PointerEvent as ReactPointerEvent } from "react";
import { cardView, toneClass } from "../lib/headline.mjs";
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
  change: { text: string; deltaCents: number; tone: "good" | "bad" | "neutral" | "flat"; versus?: string; label?: string } | null;
  historyStart: string | null;
  history: boolean;
};
export type Headline = { range: string; today: string; cards: HeadlineCard[]; excludedGroups?: number };

/** Overview reopens on the last card viewed. Per-browser convenience only, so every access is guarded. */
export const CARD_KEY = "joehub.finance.headline";

const CHART_W = 390;
// About 104px tall, so the headline and the first rows fit above the tab bar on a phone.
const CHART_H = 104;
const LINE = "var(--ink)";

function dollars(cents: number) {
  const rounded = Math.round(cents);
  const whole = Math.trunc(Math.abs(rounded) / 100);
  return `${rounded < 0 ? "−" : ""}$${whole.toLocaleString("en-US")}`;
}

function centsPart(cents: number) {
  return `.${String(Math.abs(Math.round(cents)) % 100).padStart(2, "0")}`;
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

const EASE = easingFor(MOTION.easeStandard);

/**
 * A period change moves the line from the shape on screen to the new one (--motion-slow, --ease-standard; none
 * under reduced motion). Only the card in view animates: the other four snap, so a swipe never competes with
 * four redraws. A change mid-animation starts from where the line is, not from where it was headed.
 */
function useChartMotion(points: number[], animate: boolean) {
  const shown = useRef<number[] | null>(null);
  const key = points.join(",");
  const [frame, setFrame] = useState(() => ({ points: resample(points), settled: true, key }));
  useEffect(() => {
    const to = resample(points);
    const start = shown.current;
    shown.current = to;
    if (!animate || !start || !start.length || !to.length || prefersReducedMotion()) {
      setFrame({ points: to, settled: true, key });
      return undefined;
    }
    const t0 = performance.now();
    let raf = 0;
    const step = (now: number) => {
      const t = Math.min(1, (now - t0) / MOTION.slowMs);
      const eased = EASE(t);
      const next = t >= 1 ? to : start.map((value, index) => value + (to[index] - value) * eased);
      shown.current = next;
      setFrame({ points: next, settled: t >= 1, key });
      if (t < 1) raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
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

function yScale(values: number[]) {
  const domain = yDomain(values);
  return { ...domain, y: (value: number) => ((domain.hi - value) / (domain.hi - domain.lo || 1)) * CHART_H };
}

function path(values: number[], y: (value: number) => number) {
  return values.map((value, index) => `${index ? "L" : "M"}${((index / (values.length - 1)) * CHART_W).toFixed(2)},${y(value).toFixed(2)}`).join(" ");
}

/** Quiet line: ink, with a faint wash down to zero (or the bottom) and a hairline at zero when it is in view. */
function ChartPaths({ points }: { points: number[] }) {
  if (points.length < 2) return null;
  const scale = yScale(points);
  const line = path(points, scale.y);
  const base = scale.include ? scale.y(0) : CHART_H;
  const area = `${line} L${CHART_W},${base.toFixed(2)} L0,${base.toFixed(2)} Z`;
  return (
    <>
      {scale.include ? <line x1="0" x2={CHART_W} y1={base} y2={base} stroke="var(--zero-line)" strokeWidth="1" vectorEffect="non-scaling-stroke" /> : null}
      <path d={area} fill={LINE} opacity="0.04" />
      <path d={line} fill="none" stroke={LINE} strokeWidth="2" strokeLinejoin="round" strokeLinecap="round" opacity="0.85" vectorEffect="non-scaling-stroke" />
    </>
  );
}

/** The "0" label sits in HTML, so the stretched chart never stretches the text. */
function ZeroLabel({ points }: { points: number[] }) {
  if (points.length < 2) return null;
  const scale = yScale(points);
  if (!scale.include) return null;
  const base = scale.y(0);
  const top = base < 18 ? base + 2 : base - 16;
  return (
    <span className="pointer-events-none absolute left-2 text-meta text-muted" style={{ top: `${(top / CHART_H) * 100}%` }} data-zero="true">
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

type CardProps = {
  card: HeadlineCard;
  index: number;
  count: number;
  range: string;
  active: boolean;
  production: boolean;
  href?: string;
  onOpen?: () => void;
  onPayoff?: () => void;
};

/**
 * One headline card. Dragging along the chart scrubs: the number shows that day's value, the change line shows
 * its date, and a hairline marks the spot. All of it is written straight to the DOM once per frame, so a drag
 * never re-renders React. Releasing puts today back.
 */
function Card({ card, index, count, range, active, production, href, onOpen, onPayoff }: CardProps) {
  const view = cardView(card, production);
  const values = card.points.map((point) => point.cents);
  const frame = useChartMotion(view.chart ? values : [], active);
  const wholeRef = useRef<HTMLSpanElement>(null);
  const centsRef = useRef<HTMLSpanElement>(null);
  const changeRef = useRef<HTMLSpanElement>(null);
  const scrubRef = useRef<HTMLSpanElement>(null);
  const markerRef = useRef<HTMLSpanElement>(null);
  const dotRef = useRef<HTMLSpanElement>(null);
  const cardRef = useRef<HTMLElement>(null);
  const drag = useRef<{ id: number; x: number; raf: number; index: number; rect: DOMRect | null } | null>(null);
  const latest = useRef({ card, values, drawn: frame.points });
  latest.current = { card, values, drawn: frame.points };
  const value = card.valueCents ?? 0;

  const paint = useCallback(() => {
    const state = drag.current;
    if (!state || !state.rect) return;
    state.raf = 0;
    const { card: shown, values: series, drawn } = latest.current;
    if (series.length < 2) return;
    const fraction = Math.min(1, Math.max(0, (state.x - state.rect.left) / (state.rect.width || 1)));
    const at = Math.round(fraction * (series.length - 1));
    if (at === state.index) return;
    state.index = at;
    const cents = series[at];
    const x = (at / (series.length - 1)) * 100;
    // The dot rides the line as drawn, which is mid-morph for 320ms after a period change.
    const at48 = fraction * (drawn.length - 1);
    const lo = Math.floor(at48);
    const onLine = drawn.length > 1 ? drawn[lo] + (drawn[Math.min(drawn.length - 1, lo + 1)] - drawn[lo]) * (at48 - lo) : cents;
    const y = (yScale(drawn.length > 1 ? drawn : series).y(onLine) / CHART_H) * 100;
    if (wholeRef.current) wholeRef.current.textContent = dollars(cents);
    if (centsRef.current) centsRef.current.textContent = centsPart(cents);
    if (scrubRef.current) scrubRef.current.textContent = shown.points[at]?.label || "";
    if (markerRef.current) markerRef.current.style.left = `${x}%`;
    if (dotRef.current) dotRef.current.style.top = `${y}%`;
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
        <span ref={changeRef} className={`flex items-center gap-1 ${changeTone}`} data-change={view.change ? view.change.text : undefined} data-tone={view.change ? view.change.tone : undefined}>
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
          className="mt-2 cursor-crosshair select-none"
          style={{ touchAction: "pan-y" }}
          data-chart={range}
          data-kind={card.key === "netWorth" ? "net-worth" : card.key}
          data-settled={frame.settled ? "true" : "false"}
          data-points={values.join(",")}
          data-baseline={yDomain(values).include ? "true" : "false"}
          onPointerDown={begin}
          onPointerMove={move}
          onPointerUp={end}
          onPointerCancel={end}
          onLostPointerCapture={end}
        >
          <div className="relative h-[104px] w-full">
            <svg viewBox={`0 0 ${CHART_W} ${CHART_H}`} className="block h-full w-full" role="img" aria-label={`${card.label} chart, ${range}`} preserveAspectRatio="none">
              <ChartPaths points={frame.points} />
            </svg>
            <ZeroLabel points={frame.points} />
            <span ref={markerRef} className="pointer-events-none absolute inset-y-0 w-px bg-muted" style={{ display: "none" }} aria-hidden="true" data-marker="true">
              <span ref={dotRef} className="absolute left-0 h-2 w-2 -translate-x-1/2 -translate-y-1/2 rounded-full bg-ink" style={{ left: "0.5px" }} />
            </span>
          </div>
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
            range={headline.range}
            active={index === active}
            production={production}
            href={hrefFor(card.key)}
            onOpen={card.key === "income" ? onOpenFlow : undefined}
            onPayoff={card.key === "debt" ? onOpenPayoff : undefined}
          />
        ))}
      </div>
      <div className="mt-2 flex items-center justify-center">
        <button type="button" className="hidden h-11 w-11 items-center justify-center text-muted disabled:opacity-30 lg:flex" aria-label="Previous figure" disabled={active === 0} onClick={() => go(active - 1)} data-step="previous">
          <Icon name="chevron" size={16} className="rotate-180" />
        </button>
        <div className="flex" role="group" aria-label="Choose a figure">
          {cards.map((card, index) => (
            <button
              key={card.key}
              type="button"
              className="flex h-11 w-11 items-center justify-center"
              aria-label={card.label}
              aria-current={index === active ? "true" : undefined}
              data-dot={card.key}
              onClick={() => go(index)}
            >
              <span className={`block h-1.5 w-1.5 rounded-full transition-colors duration-quick ${index === active ? "bg-ink" : "bg-line"}`} />
            </button>
          ))}
        </div>
        <button type="button" className="hidden h-11 w-11 items-center justify-center text-muted disabled:opacity-30 lg:flex" aria-label="Next figure" disabled={active === cards.length - 1} onClick={() => go(active + 1)} data-step="next">
          <Icon name="chevron" size={16} />
        </button>
      </div>
      <div className="mt-1 flex gap-1" role="group" aria-label="Chart period">
        {RANGES.map((item) => (
          <button
            key={item}
            type="button"
            aria-pressed={range === item}
            disabled={offline}
            className={`min-h-11 flex-1 rounded-full text-meta disabled:opacity-40 ${range === item ? "bg-ink text-page" : "text-muted"}`}
            onClick={() => onRange(item)}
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
    </section>
  );
}
