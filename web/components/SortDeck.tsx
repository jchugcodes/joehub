"use client";

import { useEffect, useRef, useState, type CSSProperties } from "react";
import { bucketColors, bucketIcon } from "../lib/now.mjs";
import { bucketFor, cardAmount, deckSummary, finishLine, takesBucket, topCard } from "../lib/sort-deck.mjs";
import { dayLabel, txnAmount } from "../lib/transactions-view.mjs";
import { Icon } from "./Icon";
import { Moment } from "./Moment";
import { LoadError, TextLine } from "./Skeleton";
import { Ticks } from "./Ticks";

export type DeckRow = {
  id: string;
  payee: string;
  amountCents: number;
  date: string;
  type: string;
  category: string | null;
  corrected: boolean;
  source?: string;
  excluded?: boolean;
  guess?: string | null;
  /** Saved through the edit sheet this run: the card keeps its own bucket. */
  own?: boolean;
  original: { amountCents: number; category: string | null } | null;
};

export type DeckEntry = { kind: "keep" | "later"; id: string; row: DeckRow; bucket?: string | null; edited?: boolean; at: number };

export type Deck = {
  order: string[];
  rows: Record<string, DeckRow>;
  total: number;
  picks: Record<string, string | null>;
  learned: Record<string, string>;
  later: string[];
  log: DeckEntry[];
  startedAt: number;
};

export type DeckBucket = { slug: string; name: string; hidden: boolean };

const COMMIT = 0.3; // share of the card width that commits a swipe
const FLICK = 0.6; // px per ms
const FLICK_MIN = 48; // a flick still has to travel this far
const MAX_TILT = 6;
const FLY_MS = 200;
const BACK_MS = 160;
const EASE = "cubic-bezier(0.2, 0, 0, 1)";
const BUTTON = "ds-focus inline-flex min-h-[52px] min-w-11 flex-1 items-center justify-center gap-2 rounded-pill px-4 font-semibold transition-transform duration-quick active:scale-[0.98] disabled:opacity-40 motion-reduce:active:scale-100";

function reduced() {
  try {
    return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  } catch {
    return false;
  }
}

function play(el: HTMLElement, frames: Keyframe[], ms: number, fill: FillMode = "none") {
  if (typeof el.animate !== "function") return { done: Promise.resolve(), cancel() {} };
  const run = el.animate(frames, { duration: ms, easing: EASE, fill });
  return { done: run.finished.then(() => undefined, () => undefined), cancel: () => run.cancel() };
}

/**
 * SD2: the sort deck. One card at a time, with the bucket used last time for that name already picked. Swipe right
 * (or the bucket button, or →) keeps it; swipe left (or Later, or ←) leaves it for next time; tap a bucket (or 1–9)
 * to change it first. Undo (U or Ctrl/⌘+Z) is in the corner. The pencil opens the full edit sheet (Transactions
 * owns it). The finish counts what was sorted and the time it took.
 */
export function SortDeck({
  deck,
  loaded,
  failed,
  busy,
  error,
  paused,
  offline,
  buckets,
  today,
  onKeep,
  onLater,
  onPick,
  onUndo,
  onEdit,
  onRetry,
  onClose,
}: {
  deck: Deck | null;
  loaded: boolean;
  failed: boolean;
  busy: boolean;
  error: string;
  /** The edit sheet is open: keys and swipes wait. */
  paused: boolean;
  offline: boolean;
  buckets: DeckBucket[];
  today: string;
  /** Resolves false when the keep did not save. */
  onKeep: (row: DeckRow) => Promise<boolean>;
  onLater: (row: DeckRow) => void;
  onPick: (row: DeckRow, slug: string) => void;
  onUndo: () => void;
  onEdit: (row: DeckRow) => void;
  onRetry: () => void;
  onClose: () => void;
}) {
  const row = (deck ? topCard(deck) : null) as DeckRow | null;
  const next = deck && deck.order.length > 1 ? (deck.rows[deck.order[1]] as DeckRow) : null;
  const summary = deckSummary(deck);
  const canUndo = Boolean(deck && deck.log.length);
  const card = useRef<HTMLDivElement | null>(null);
  const wash = useRef<HTMLSpanElement | null>(null);
  const stamp = useRef<HTMLSpanElement | null>(null);
  const drag = useRef<{ id: number; x0: number; dx: number; samples: [number, number][]; frame: number } | null>(null);
  const settling = useRef(false);
  // Mirrors `settling` for render: Undo waits while a card is still flying off.
  const [flying, setFlying] = useState(false);
  const [dir, setDir] = useState(0);

  const shown = buckets.filter((item) => !item.hidden);
  const colors = bucketColors(buckets.map((item) => item.slug)) as Record<string, string>;
  const color = (slug: string | null) => (slug ? `var(--data-${colors[slug] || "slate"})` : "var(--data-slate)");
  const nameOf = (slug: string | null) => (slug ? buckets.find((item) => item.slug === slug)?.name || slug : "");
  const bucket = row ? (bucketFor(deck, row) as string | null) : null;
  // What Ledger had, in as few words as it takes: its bucket, and its amount only when that differs.
  const ledgerHad = (item: DeckRow) => {
    const original = item.original as { amountCents: number; category: string | null };
    const name = original.category ? nameOf(original.category) : "no bucket";
    return original.amountCents === item.amountCents ? name : `${name}, ${txnAmount(original.amountCents)}`;
  };
  const keepLabel = row && takesBucket(row) && bucket ? nameOf(bucket) : "Keep";
  const blocked = paused || busy || offline;
  const undoOff = !canUndo || busy || offline || flying;

  async function keep(target: DeckRow) {
    return onKeep(target);
  }
  // The key handler reads the latest props through this ref, so it is bound once.
  const live = useRef({ row, blocked, canUndo, shown, keep, onLater, onPick, onUndo, paused, fly: (_: number) => Promise.resolve() });
  live.current = { row, blocked, canUndo, shown, keep, onLater, onPick, onUndo, paused, fly };

  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      const state = live.current;
      const target = event.target as HTMLElement | null;
      if (state.paused || (target && /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName))) return;
      const key = event.key.toLowerCase();
      const undo = (key === "u" && !event.metaKey && !event.ctrlKey) || ((event.metaKey || event.ctrlKey) && key === "z");
      if (undo && !event.altKey) {
        if (state.canUndo && !state.blocked && !settling.current) {
          event.preventDefault();
          state.onUndo();
        }
        return;
      }
      if (event.metaKey || event.ctrlKey || event.altKey || !state.row || state.blocked || settling.current) return;
      if (event.key === "ArrowRight") {
        event.preventDefault();
        void state.fly(1);
      } else if (event.key === "ArrowLeft") {
        event.preventDefault();
        void state.fly(-1);
      } else if (/^[1-9]$/.test(event.key) && takesBucket(state.row)) {
        const pick = state.shown[Number(event.key) - 1];
        if (pick) {
          event.preventDefault();
          state.onPick(state.row, pick.slug);
        }
      }
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  function tiltFor(dx: number, width: number) {
    return reduced() ? 0 : Math.max(-MAX_TILT, Math.min(MAX_TILT, (dx / width) * 12));
  }
  function paint(dx: number) {
    const el = card.current;
    if (!el) return;
    const width = el.offsetWidth || 1;
    el.style.transform = dx ? `translate3d(${dx}px,0,0) rotate(${tiltFor(dx, width)}deg)` : "";
    const level = Math.min(1, Math.abs(dx) / (width * COMMIT));
    if (wash.current) wash.current.style.opacity = dx > 0 ? String(level * 0.22) : "0";
    if (stamp.current) stamp.current.style.opacity = Math.abs(dx) > 30 ? "1" : "0";
    const side = dx > 30 ? 1 : dx < -30 ? -1 : 0;
    setDir((current) => (current === side ? current : side));
  }
  function back(from: number) {
    const el = card.current;
    paint(0);
    if (!el) return Promise.resolve();
    return play(el, reduced() ? [{ opacity: 0.4 }, { opacity: 1 }] : [{ transform: `translate3d(${from}px,0,0) rotate(${tiltFor(from, el.offsetWidth || 1)}deg)` }, { transform: "none" }], BACK_MS).done;
  }
  /** Send the top card off one way (1 keeps, -1 is Later), then act; a keep that fails brings it back. */
  async function fly(way: number, from = 0) {
    const target = row;
    const el = card.current;
    if (!target || settling.current) return;
    settling.current = true;
    setFlying(true);
    try {
      if (el) {
        const width = el.offsetWidth || 1;
        paint(from || way * 40);
        const run = play(
          el,
          reduced()
            ? [{ opacity: 1 }, { opacity: 0 }]
            : [{ transform: el.style.transform || "none", opacity: 1 }, { transform: `translate3d(${way * width * 1.2}px,0,0) rotate(${way * MAX_TILT}deg)`, opacity: 0 }],
          reduced() ? 120 : FLY_MS,
          "forwards",
        );
        await run.done;
        const ok = way > 0 ? await keep(target) : (onLater(target), true);
        if (!ok) {
          run.cancel();
          paint(0);
          play(el, [{ opacity: 0 }, { opacity: 1 }], BACK_MS);
        }
      } else if (way > 0) await keep(target);
      else onLater(target);
    } finally {
      settling.current = false;
      setFlying(false);
    }
  }
  function down(event: React.PointerEvent) {
    if (blocked || !row || settling.current || drag.current) return;
    if ((event.target as HTMLElement).closest("button")) return;
    if (event.pointerType === "mouse" && event.button !== 0) return;
    drag.current = { id: event.pointerId, x0: event.clientX, dx: 0, samples: [[event.timeStamp, event.clientX]], frame: 0 };
    (event.currentTarget as HTMLElement).setPointerCapture?.(event.pointerId);
  }
  function move(event: React.PointerEvent) {
    const d = drag.current;
    if (!d || d.id !== event.pointerId) return;
    d.dx = event.clientX - d.x0;
    d.samples.push([event.timeStamp, event.clientX]);
    if (d.samples.length > 6) d.samples.shift();
    if (!d.frame) {
      d.frame = requestAnimationFrame(() => {
        d.frame = 0;
        paint(d.dx);
      });
    }
  }
  function up(event: React.PointerEvent) {
    const d = drag.current;
    if (!d || d.id !== event.pointerId) return;
    drag.current = null;
    cancelAnimationFrame(d.frame);
    const dx = event.clientX - d.x0;
    const first = d.samples[0];
    const velocity = event.timeStamp > first[0] ? (event.clientX - first[1]) / (event.timeStamp - first[0]) : 0;
    const width = card.current?.offsetWidth || 1;
    const way = dx >= width * COMMIT || (dx >= FLICK_MIN && velocity > FLICK) ? 1 : dx <= -width * COMMIT || (dx <= -FLICK_MIN && velocity < -FLICK) ? -1 : 0;
    if (!way) {
      void back(dx);
      return;
    }
    void fly(way, dx);
  }
  function cancel(event: React.PointerEvent) {
    const d = drag.current;
    if (!d || d.id !== event.pointerId) return;
    drag.current = null;
    cancelAnimationFrame(d.frame);
    void back(d.dx);
  }

  const state = failed ? "error" : !loaded || !deck ? "loading" : row ? "card" : summary.total ? "done" : "empty";
  const handled = summary.sorted + summary.later;
  const finish = finishLine(summary);

  return (
    <div className="reveal px-5" data-review={state} data-deck-left={summary.left}>
      <div className="-mx-2.5 flex min-h-tap items-center gap-2 pt-2">
        <button type="button" aria-label="Close" onClick={onClose} className="ds-focus grid h-11 w-11 shrink-0 place-items-center rounded-pill">
          <Icon name="close" />
        </button>
        <div className="min-w-0 flex-1" data-deck-progress={`${handled}/${summary.total}`}>
          {summary.total ? (
            <Ticks
              count={Math.max(1, Math.min(summary.total, 36))}
              height={14}
              label={`${summary.sorted} of ${summary.total} sorted`}
              parts={[
                { value: handled, color: "var(--brand)" },
                { value: summary.total - handled, color: "var(--line-strong)" },
              ]}
            />
          ) : null}
        </div>
        <button
          type="button"
          aria-label="Undo"
          data-deck-action="undo"
          onClick={() => {
            if (!settling.current) onUndo();
          }}
          disabled={undoOff}
          className="ds-focus grid h-11 w-11 shrink-0 place-items-center rounded-pill disabled:opacity-35"
        >
          <Icon name="undo" />
        </button>
      </div>
      <p className="sr-only" role="status" data-review-count="">
        {summary.left} to sort
      </p>
      {failed ? (
        <LoadError onRetry={onRetry} />
      ) : state === "loading" ? (
        <div aria-busy="true" data-skeleton="review" className="ds-deck">
          <div className="ds-dcard">
            <TextLine height={24} width={48} />
            <div>
              <TextLine height={24} width={140} />
              <TextLine height={17} width={180} className="mt-3" />
            </div>
          </div>
        </div>
      ) : state === "empty" ? (
        <div className="flex flex-col items-center py-16 text-center" data-state="empty">
          <span className="grid h-14 w-14 place-items-center rounded-pill bg-well" aria-hidden="true">
            <Icon name="check" size={26} />
          </span>
          <p className="mt-4 text-section font-semibold">Nothing to sort</p>
          <button type="button" onClick={onClose} className={`${BUTTON} mt-6 w-full max-w-[280px] flex-none bg-ink text-on-ink`}>
            Done
          </button>
        </div>
      ) : state === "done" ? (
        <div className="mt-3" data-state="done" data-deck-sorted={summary.sorted} data-deck-later={summary.later}>
          {summary.sorted ? (
            <Moment notch={<b>{summary.sorted} sorted</b>} title={finish.title} body={finish.body} button="Done" onClose={onClose} />
          ) : (
            <div className="flex flex-col items-center py-16 text-center">
              <p className="text-section font-semibold">{finish.body}</p>
              <button type="button" onClick={onClose} className={`${BUTTON} mt-6 w-full max-w-[280px] flex-none bg-ink text-on-ink`}>
                Done
              </button>
            </div>
          )}
        </div>
      ) : row ? (
        <>
          <div className="ds-deck">
            {next ? (
              <div className="ds-dcard" data-under="" aria-hidden="true" data-review-peek="">
                <span className="ds-topfield" data-none={bucketFor(deck, next) ? "false" : "true"} style={{ "--c": color(bucketFor(deck, next) as string | null) } as CSSProperties} />
              </div>
            ) : null}
            <div
              key={row.id}
              ref={card}
              className="ds-dcard"
              role="group"
              aria-label={`${row.payee}. Swipe right to keep, left for later.`}
              data-review-card={row.id}
              data-deck-bucket={bucket || ""}
              onPointerDown={down}
              onPointerMove={move}
              onPointerUp={up}
              onPointerCancel={cancel}
              style={{ willChange: "transform" }}
            >
              <span className="ds-topfield" data-none={bucket || !takesBucket(row) ? "false" : "true"} style={{ "--c": takesBucket(row) ? color(bucket) : row.type === "income" ? "var(--gain)" : "var(--data-slate)" } as CSSProperties} />
              <span ref={wash} className="ds-wash" style={{ "--c": takesBucket(row) ? color(bucket) : "var(--data-slate)" } as CSSProperties} aria-hidden="true" />
              <span ref={stamp} className="ds-stamp" aria-hidden="true" data-review-tint={dir < 0 ? "later" : "keep"}>
                {dir < 0 ? "Later" : keepLabel}
              </span>
              <div className="flex items-start justify-between">
                <span className="ds-big-ico" style={{ "--c": takesBucket(row) ? color(bucket) : row.type === "income" ? "var(--gain)" : "var(--data-slate)" } as CSSProperties}>
                  <Icon name={takesBucket(row) ? (bucket ? bucketIcon(bucket) : "list") : row.type === "income" ? "income" : "swipe"} size={56} stroke={1.5} />
                </span>
                <button
                  type="button"
                  aria-label="Edit"
                  data-deck-action="edit"
                  disabled={blocked}
                  onClick={() => onEdit(row)}
                  className="ds-focus -mr-2.5 -mt-1 grid h-11 w-11 place-items-center rounded-pill text-muted-strong disabled:opacity-40"
                >
                  <Icon name="pencil" size={20} />
                </button>
              </div>
              <div className="min-w-0">
                <DeckAmount cents={row.amountCents} />
                <p className="mt-2 truncate text-[24px] font-semibold leading-[30px] tracking-[-0.02em]" data-deck-payee="">
                  {row.payee}
                </p>
                <p className="mt-0.5 truncate text-muted-strong" data-deck-day="">
                  {dayLabel(row.date, today)}
                  {row.corrected && row.original ? <span data-review-original="">{` · Ledger had ${ledgerHad(row)}`}</span> : null}
                </p>
              </div>
            </div>
          </div>
          {takesBucket(row) ? (
            <div className="ds-dock" role="group" aria-label="Bucket" data-deck-dock={shown.length}>
              {shown.map((item) => (
                <button
                  key={item.slug}
                  type="button"
                  className="ds-chip ds-focus"
                  aria-pressed={bucket === item.slug}
                  aria-label={item.name}
                  title={item.name}
                  data-deck-chip={item.slug}
                  disabled={blocked}
                  onClick={() => onPick(row, item.slug)}
                  style={{ "--c": color(item.slug) } as CSSProperties}
                >
                  <Icon name={bucketIcon(item.slug)} size={16} />
                  <span className="truncate">{item.name}</span>
                </button>
              ))}
            </div>
          ) : null}
          {error ? (
            <p role="alert" className="mt-3 font-medium text-warn">
              {error}
            </p>
          ) : null}
          <div className="mt-3 flex gap-3">
            <button type="button" data-deck-action="later" disabled={blocked} onClick={() => void fly(-1)} className={`${BUTTON} flex-none basis-[34%] bg-well text-ink`}>
              Later
            </button>
            <button type="button" data-deck-action="keep" disabled={blocked} onClick={() => void fly(1)} className={`${BUTTON} min-w-0 bg-brand text-on-brand`}>
              <Icon name="check" size={20} className="shrink-0" />
              <span className="sr-only">Keep as </span>
              <span className="truncate">{keepLabel}</span>
            </button>
          </div>
          <p className="mt-3 hidden text-center text-meta text-muted-strong lg:block">← Later · → Keep · 1–9 bucket · U Undo</p>
        </>
      ) : null}
    </div>
  );
}

function DeckAmount({ cents }: { cents: number }) {
  const parts = cardAmount(cents) as { sign: string; dollars: string; cents: string };
  return (
    <p className={`whitespace-nowrap text-[56px] font-semibold leading-[56px] lg:text-[64px] lg:leading-[64px] tracking-[-0.05em] tabular-nums ${parts.sign ? "text-gain" : ""}`} data-deck-amount={cents}>
      {parts.sign}
      <span className="ds-cur">$</span>
      {parts.dollars}
      {parts.cents ? <span className="text-[28px] tracking-[-0.02em]">.{parts.cents}</span> : null}
    </p>
  );
}
