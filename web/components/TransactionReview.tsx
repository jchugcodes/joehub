"use client";

import { useEffect, useRef, useState } from "react";
import { txnAmount, txnLine } from "../lib/transactions-view.mjs";
import { LoadError, TextLine } from "./Skeleton";

export type ReviewRow = {
  id: string;
  payee: string;
  amountCents: number;
  date: string;
  type: string;
  meta: string;
  category: string | null;
  corrected: boolean;
  excluded?: boolean;
  original: { amountCents: number; category: string | null } | null;
};

const COMMIT = 0.3; // share of the card width that commits a swipe
const FLICK = 0.6; // px per ms
const FLICK_MIN = 48; // a flick still has to travel this far
const MAX_TILT = 6;
const FLY_MS = 180;
const BACK_MS = 160;
const NOTE_MS = 4000;
const HINT_KEY = "joehub:review-hint-seen";
const EASE = "cubic-bezier(0.2, 0, 0, 1)";
const BUTTON = "inline-flex h-11 min-w-11 flex-1 items-center justify-center rounded-2xl px-4 text-body font-medium disabled:opacity-40";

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
 * FI: one transaction at a time. Swipe right or Looks good marks it reviewed; swipe left or Fix opens the
 * edit sheet (Transactions owns it). Arrow keys, and U or Ctrl/⌘+Z, do the same on a keyboard.
 */
export function TransactionReview({
  rows,
  loaded,
  failed,
  busy,
  error,
  canUndo,
  paused,
  offline,
  originalLine,
  onGood,
  onFix,
  onUndo,
  onRetry,
  onClose,
}: {
  rows: ReviewRow[];
  loaded: boolean;
  failed: boolean;
  busy: boolean;
  error: string;
  canUndo: boolean;
  /** The edit sheet is open: keys and swipes wait. */
  paused: boolean;
  offline: boolean;
  originalLine: (row: ReviewRow) => string;
  /** Resolves false when the mark did not save. */
  onGood: (row: ReviewRow) => Promise<boolean | void> | void;
  onFix: (row: ReviewRow) => void;
  onUndo: () => void;
  onRetry: () => void;
  onClose: () => void;
}) {
  const row = rows[0] || null;
  const card = useRef<HTMLDivElement | null>(null);
  const goodTint = useRef<HTMLDivElement | null>(null);
  const fixTint = useRef<HTMLDivElement | null>(null);
  const drag = useRef<{ id: number; x0: number; dx: number; samples: [number, number][]; frame: number } | null>(null);
  const settling = useRef(false);
  const noteTimer = useRef(0);
  const peak = useRef(0);
  const [note, setNote] = useState("");
  const [hintSeen, setHintSeen] = useState(true);
  if (loaded && rows.length > peak.current) peak.current = rows.length;

  useEffect(() => {
    try {
      setHintSeen(localStorage.getItem(HINT_KEY) === "1");
    } catch {
      setHintSeen(false);
    }
    return () => window.clearTimeout(noteTimer.current);
  }, []);

  function clearNote() {
    window.clearTimeout(noteTimer.current);
    setNote("");
  }
  function seen() {
    setHintSeen(true);
    try {
      localStorage.setItem(HINT_KEY, "1");
    } catch {
      /* private mode: the hint just shows again */
    }
  }
  async function good(target: ReviewRow) {
    clearNote();
    const ok = await onGood(target);
    if (ok === false) return false;
    seen();
    setNote(`Marked reviewed: ${target.payee} ${txnAmount(target.amountCents)}`);
    noteTimer.current = window.setTimeout(() => setNote(""), NOTE_MS);
    return true;
  }
  function fix(target: ReviewRow) {
    clearNote();
    seen();
    onFix(target);
  }
  function undo() {
    clearNote();
    onUndo();
  }
  // The key handler reads the latest props through this ref, so it is bound once.
  const live = useRef({ row, paused, busy, offline, canUndo, good, fix, undo });
  live.current = { row, paused, busy, offline, canUndo, good, fix, undo };

  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      const state = live.current;
      const target = event.target as HTMLElement | null;
      if (state.paused || (target && /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName))) return;
      const key = event.key.toLowerCase();
      const undo = (key === "u" && !event.metaKey && !event.ctrlKey) || ((event.metaKey || event.ctrlKey) && key === "z");
      if (undo && !event.altKey) {
        if (state.canUndo && !state.busy && !state.offline) {
          event.preventDefault();
          state.undo();
        }
        return;
      }
      if (event.metaKey || event.ctrlKey || event.altKey || !state.row || state.busy || state.offline) return;
      if (event.key === "ArrowRight") {
        event.preventDefault();
        void state.good(state.row);
      } else if (event.key === "ArrowLeft") {
        event.preventDefault();
        state.fix(state.row);
      }
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  function paint(dx: number) {
    const el = card.current;
    if (!el) return;
    const width = el.offsetWidth || 1;
    const tilt = reduced() ? 0 : Math.max(-MAX_TILT, Math.min(MAX_TILT, (dx / width) * 12));
    el.style.transform = dx ? `translate3d(${dx}px,0,0) rotate(${tilt}deg)` : "";
    const level = Math.min(1, Math.abs(dx) / (width * COMMIT));
    if (goodTint.current) goodTint.current.style.opacity = dx > 0 ? String(level) : "0";
    if (fixTint.current) fixTint.current.style.opacity = dx < 0 ? String(level) : "0";
  }
  function back(from: number) {
    const el = card.current;
    paint(0);
    if (!el) return Promise.resolve();
    const tilt = reduced() ? 0 : Math.max(-MAX_TILT, Math.min(MAX_TILT, (from / (el.offsetWidth || 1)) * 12));
    return play(el, reduced() ? [{ opacity: 0.4 }, { opacity: 1 }] : [{ transform: `translate3d(${from}px,0,0) rotate(${tilt}deg)` }, { transform: "none" }], BACK_MS).done;
  }
  function down(event: React.PointerEvent) {
    if (paused || busy || offline || !row || settling.current || drag.current) return;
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
  async function up(event: React.PointerEvent) {
    const d = drag.current;
    if (!d || d.id !== event.pointerId) return;
    drag.current = null;
    cancelAnimationFrame(d.frame);
    const target = row;
    const el = card.current;
    const dx = event.clientX - d.x0;
    const first = d.samples[0];
    const velocity = event.timeStamp > first[0] ? (event.clientX - first[1]) / (event.timeStamp - first[0]) : 0;
    const width = el?.offsetWidth || 1;
    const dir = dx >= width * COMMIT || (dx >= FLICK_MIN && velocity > FLICK) ? 1 : dx <= -width * COMMIT || (dx <= -FLICK_MIN && velocity < -FLICK) ? -1 : 0;
    if (!target || !el || !dir) {
      void back(dx);
      return;
    }
    if (dir < 0) {
      // Fix opens the sheet over the card; the card settles back underneath it.
      void back(dx);
      fix(target);
      return;
    }
    settling.current = true;
    paint(dx);
    const tilt = reduced() ? 0 : MAX_TILT;
    const fly = play(el, reduced() ? [{ opacity: 1 }, { opacity: 0 }] : [{ transform: el.style.transform || "none", opacity: 1 }, { transform: `translate3d(${width * 1.2}px,0,0) rotate(${tilt}deg)`, opacity: 0 }], reduced() ? 120 : FLY_MS, "forwards");
    await fly.done;
    let ok = false;
    try {
      ok = await good(target);
    } finally {
      settling.current = false;
    }
    if (!ok) {
      fly.cancel();
      paint(0);
      play(el, [{ opacity: 0 }, { opacity: 1 }], BACK_MS);
    }
  }
  function cancel(event: React.PointerEvent) {
    const d = drag.current;
    if (!d || d.id !== event.pointerId) return;
    drag.current = null;
    cancelAnimationFrame(d.frame);
    void back(d.dx);
  }

  const position = peak.current - rows.length + 1;
  const status = (
    <div role="status" data-review-status="" className="mt-3 min-h-11">
      {note ? (
        <div className="reveal flex min-h-11 items-center justify-between gap-3 rounded-2xl bg-surface px-4 text-body shadow-raised">
          <span className="min-w-0 truncate">{note}</span>
          <button type="button" onClick={undo} disabled={!canUndo || busy || offline} className="inline-flex min-h-11 min-w-11 shrink-0 items-center justify-end font-medium text-accent disabled:opacity-40">
            Undo
          </button>
        </div>
      ) : null}
    </div>
  );
  const original = row && row.corrected && row.original ? originalLine(row) : "";

  return (
    <div className="reveal px-5" data-review={!loaded ? "loading" : failed ? "error" : row ? "card" : "empty"}>
      <div className="flex items-center justify-between gap-3 pt-3">
        <button type="button" onClick={onClose} className="inline-flex min-h-11 min-w-11 items-center text-body font-medium text-accent">
          Done
        </button>
        <button type="button" onClick={undo} disabled={!canUndo || busy || offline} className="inline-flex min-h-11 min-w-11 items-center justify-end text-body font-medium text-accent disabled:opacity-40">
          Undo
        </button>
      </div>
      {failed ? (
        <LoadError onRetry={onRetry} />
      ) : !loaded ? (
        <div aria-busy="true" data-skeleton="review" className="mt-4 rounded-2xl border border-line p-6">
          <TextLine height={24} width={160} />
          <TextLine height={12} width={110} className="mt-4" />
        </div>
      ) : !row ? (
        <>
          <p className="py-16 text-center text-body" data-state="empty">
            All caught up
          </p>
          {status}
        </>
      ) : (
        <>
          {!hintSeen ? (
            <p className="mt-2 text-meta text-muted" data-review-hint="">
              Swipe right if it looks right, left to fix it.
            </p>
          ) : null}
          <p className="mt-2 text-meta text-muted" data-review-position="">
            {position} of {peak.current}
          </p>
          <p className="sr-only" data-review-count="">
            {rows.length} to review
          </p>
          <div className="relative mt-3 pb-2">
            {rows.length > 1 ? <div aria-hidden="true" data-review-peek="" className="absolute inset-x-3 bottom-0 top-3 rounded-2xl border border-line bg-surface opacity-70" /> : null}
            <div
              key={row.id}
              ref={card}
              data-review-card={row.id}
              onPointerDown={down}
              onPointerMove={move}
              onPointerUp={(event) => void up(event)}
              onPointerCancel={cancel}
              style={{ touchAction: "pan-y", willChange: "transform" }}
              className="relative select-none overflow-hidden rounded-2xl border border-line bg-surface p-6 shadow-raised"
            >
              <div ref={goodTint} aria-hidden="true" data-review-tint="good" style={{ opacity: 0 }} className="pointer-events-none absolute inset-0 flex items-start justify-start bg-gain/10 p-4 text-body font-medium text-gain">
                Looks good
              </div>
              <div ref={fixTint} aria-hidden="true" data-review-tint="fix" style={{ opacity: 0 }} className="pointer-events-none absolute inset-0 flex items-start justify-end bg-warn/10 p-4 text-body font-medium text-warn">
                Fix
              </div>
              <p className={`text-ui-40 font-normal tabular-nums tracking-tight ${row.amountCents > 0 ? "text-gain" : "text-ink"}`}>{txnAmount(row.amountCents)}</p>
              <p className="mt-3 truncate text-body font-medium">{row.payee}</p>
              <p className="mt-1 text-meta text-muted">{txnLine(row)}</p>
              {original ? (
                <p className="mt-1 text-meta text-muted" data-review-original="">
                  Ledger had {original}
                </p>
              ) : null}
            </div>
          </div>
          {error ? (
            <p role="alert" className="mt-3 text-body text-ink">
              {error}
            </p>
          ) : null}
          <div className="mt-4 flex gap-3">
            <button type="button" disabled={busy || offline} onClick={() => fix(row)} className={`${BUTTON} border border-line text-ink`}>
              Fix
            </button>
            <button type="button" disabled={busy || offline} onClick={() => void good(row)} className={`${BUTTON} bg-brand text-on-brand`}>
              Looks good
            </button>
          </div>
          {status}
          <p className="mt-1 hidden text-center text-meta text-muted lg:block">← Fix · → Looks good · U Undo</p>
        </>
      )}
    </div>
  );
}
