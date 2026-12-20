"use client";

import Link from "next/link";
import { useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { Icon } from "./Icon";
import { dayLabel } from "./JobExtras";
import type { Job } from "./JobsData";
import { useJobs } from "./JobsData";
import { Moment } from "./Moment";
import { JobsSkeleton } from "./Skeleton";
import { Ticks } from "./Ticks";
import { detroitCalendarDate } from "../lib/detroit-date.mjs";
import { createJobDeck, deckFinish, deckProgress, deckQueue, recordDecision, restoreEntry, undoDecision } from "../lib/job-deck.mjs";
import { inboxBucket } from "../lib/jobs.mjs";

/**
 * JB and JJ: the Scout inbox. Roles a role-finder posted and jobs with blockers wait in To review, shown as a deck,
 * the same gesture as Finance's sort deck: right saves, left passes, Undo in the corner. Interested and Snooze are on
 * the card. The other lists (Interested, Saved, Passed, Snoozed) keep every decision one tap away. A decision is a
 * note on the job. It never applies, sends or contacts anyone.
 */

type Bucket = "new" | "interested" | "save" | "pass" | "snoozed";
type Action = "save" | "pass" | "interested" | "snooze";
type Entry = { id: string; action: Action; before: { review: string }; at: number };
type Deck = { log: Entry[]; startedAt: number };

const BUCKETS: { id: Bucket; name: string; empty: string }[] = [
  { id: "new", name: "To review", empty: "Nothing to review. New roles show up here when they are found." },
  { id: "interested", name: "Interested", empty: "No roles marked interested yet." },
  { id: "save", name: "Saved", empty: "Nothing saved for later." },
  { id: "pass", name: "Passed", empty: "Nothing passed." },
  { id: "snoozed", name: "Snoozed", empty: "Nothing snoozed." },
];
const DECISIONS = [
  { id: "interested", name: "Interested" },
  { id: "pass", name: "Pass" },
  { id: "save", name: "Save" },
];
const BTN = "ds-focus inline-flex min-h-tap items-center justify-center rounded-pill px-4 font-medium";
const BIG = "ds-focus inline-flex min-h-[52px] min-w-11 flex-1 items-center justify-center gap-2 rounded-pill px-4 font-semibold transition-transform duration-quick active:scale-[0.98] disabled:opacity-40 motion-reduce:active:scale-100";
const DATE = "h-11 min-w-0 flex-1 rounded-ds-md border border-line-strong bg-surface px-3 text-base text-ink outline-none focus:border-2 focus:border-ink";
const FAILED = "Couldn’t save. Nothing was changed.";

export const today = () => detroitCalendarDate(Date.now()) as string;
export function tomorrow() {
  const next = new Date(`${today()}T00:00:00Z`);
  next.setUTCDate(next.getUTCDate() + 1);
  return next.toISOString().slice(0, 10);
}

/** One PATCH to the job; the saved job back, or the reason it failed. */
async function patchJob(id: string, body: Record<string, unknown>): Promise<{ job: Job | null; error: string }> {
  try {
    const response = await fetch(`/api/jobs/${id}`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    const next = (await response.json().catch(() => null)) as (Job & { detail?: string }) | null;
    if (!response.ok || !next || !next.id) return { job: null, error: next?.detail || FAILED };
    return { job: next, error: "" };
  } catch {
    return { job: null, error: FAILED };
  }
}

/** Interested, pass, save and snooze for one job. Used on each saved-list row and on the job detail page. */
export function ReviewActions({ job, replaceJob, compact = false }: { job: Job; replaceJob: (job: Job) => void; compact?: boolean }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [snoozing, setSnoozing] = useState(false);
  const [until, setUntil] = useState("");
  const snoozed = Boolean(job.snoozeUntil && job.snoozeUntil > today());

  async function send(body: Record<string, unknown>) {
    if (busy) return;
    setBusy(true);
    setError("");
    const result = await patchJob(job.id, body);
    setBusy(false);
    if (!result.job) {
      setError(result.error);
      return;
    }
    replaceJob(result.job);
    setSnoozing(false);
    setUntil("");
  }

  return (
    <div data-review-actions={job.id} className="min-w-0 font-outfit">
      <div role="group" aria-label="Your decision" className="flex flex-wrap gap-2">
        {DECISIONS.map((item) => {
          const on = job.review === item.id;
          return (
            <button
              key={item.id}
              type="button"
              data-review={item.id}
              aria-pressed={on}
              disabled={busy}
              onClick={() => void send({ op: "review", status: on ? "new" : item.id })}
              className={`${BTN} ${on ? "bg-ink text-on-ink" : "bg-well text-ink"} ${compact ? "flex-1" : ""}`}
            >
              {item.name}
            </button>
          );
        })}
        <button type="button" data-snooze-toggle="" aria-expanded={snoozing} disabled={busy} onClick={() => setSnoozing((open) => !open)} className={`${BTN} bg-well text-muted-strong ${compact ? "flex-1" : ""}`}>
          Snooze
        </button>
      </div>
      {snoozed ? (
        <p data-snoozed-until="" className="mt-2 flex flex-wrap items-center gap-x-3 text-meta text-muted-strong">
          Snoozed until {dayLabel(String(job.snoozeUntil))}
          <button type="button" data-unsnooze="" disabled={busy} onClick={() => void send({ op: "snooze", until: null })} className="ds-focus inline-flex min-h-tap items-center font-medium text-accent">
            Wake now
          </button>
        </p>
      ) : null}
      {snoozing ? (
        <div className="mt-2 flex min-w-0 items-center gap-2">
          <input type="date" data-snooze-date="" aria-label="Snooze until" min={tomorrow()} value={until} onChange={(event) => setUntil(event.target.value)} className={DATE} />
          <button type="button" data-snooze-save="" disabled={busy || !until} onClick={() => void send({ op: "snooze", until })} className={`${BTN} shrink-0 bg-ink font-semibold text-on-ink disabled:opacity-40`}>
            Snooze
          </button>
        </div>
      ) : null}
      {error ? (
        <p role="alert" data-review-error="" className="mt-2 text-meta font-medium text-warn">
          {error}
        </p>
      ) : null}
    </div>
  );
}

function sourceLine(job: Job) {
  const blockers = Array.isArray(job.blockers) ? job.blockers : [];
  return (
    <>
      {job.source ? <span data-source="">Found by {job.source.name}</span> : null}
      {blockers.length ? (
        <span data-blocked="" className="font-medium text-warn">
          Blocked: {blockers[0]}
          {blockers.length > 1 ? ` (+${blockers.length - 1})` : ""}
        </span>
      ) : null}
    </>
  );
}

function Row({ job, replaceJob }: { job: Job; replaceJob: (job: Job) => void }) {
  return (
    <li data-inbox-row={job.id} className="min-w-0 border-t border-line py-3 first:border-t-transparent [overflow-wrap:anywhere]">
      <Link href={`/jobs/${job.id}`} data-inbox-open={job.id} className="ds-focus block min-h-tap text-ink hover:text-ink focus:text-ink">
        <span className="block font-semibold">{job.title}</span>
        <span className="block text-meta text-muted-strong">{[job.company, job.location].filter(Boolean).join(" · ")}</span>
      </Link>
      <p className="mt-1 flex flex-wrap gap-x-3 text-meta text-muted-strong">{sourceLine(job)}</p>
      <div className="mt-2">
        <ReviewActions job={job} replaceJob={replaceJob} compact />
      </div>
    </li>
  );
}

export function JobsInboxScreen() {
  const state = useJobs({ live: true });
  const [bucket, setBucket] = useState<Bucket>("new");
  const day = today();
  const inbox = useMemo(() => {
    const groups: Record<Bucket, Job[]> = { new: [], interested: [], save: [], pass: [], snoozed: [] };
    for (const job of state.jobs || []) {
      const where = inboxBucket(job, day) as Bucket | "";
      if (where) groups[where].push(job);
    }
    return groups;
  }, [state.jobs, day]);
  const phase = state.jobs ? "ready" : state.failed ? "error" : "loading";
  const current = BUCKETS.find((item) => item.id === bucket) || BUCKETS[0];
  const rows = inbox[bucket];

  return (
    <div className="mx-auto min-w-0 max-w-[600px] pb-6 font-outfit text-ink" data-inbox-phase={phase}>
      <header className="flex min-h-tap items-center gap-1 px-5">
        <Link href="/jobs" aria-label="Back to Jobs" className="ds-focus -ml-2.5 grid h-11 w-11 shrink-0 place-items-center rounded-pill text-ink">
          <Icon name="back" />
        </Link>
        <h1 className="text-[22px] font-semibold leading-[28px] tracking-[-0.01em]">Inbox</h1>
      </header>
      <section aria-label="Inbox" className="mt-2 px-5">
        {phase === "error" ? (
          <div className="rounded-card bg-surface p-5 shadow-raised" role="alert" data-state="error">
            <span className="text-warn">
              <Icon name="alert" size={28} />
            </span>
            <p className="mt-3 text-section font-semibold">Couldn’t load your inbox.</p>
            <p className="mt-1 text-muted">Nothing was changed. Try again in a moment.</p>
            <button type="button" onClick={() => void state.load()} className={`${BTN} mt-4 bg-ink px-5 font-semibold text-on-ink`}>
              Retry
            </button>
          </div>
        ) : null}
        {phase === "loading" ? (
          <div className="-mx-5">
            <JobsSkeleton />
            <p role="status" className="sr-only">
              Loading your inbox…
            </p>
          </div>
        ) : null}
        {phase === "ready" ? (
          <>
            <div role="group" aria-label="Show" className="scroll-x -mx-5 flex gap-2 overflow-x-auto px-5 pb-1">
              {BUCKETS.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  data-bucket={item.id}
                  aria-pressed={bucket === item.id}
                  onClick={() => setBucket(item.id)}
                  className={`ds-focus inline-flex min-h-tap shrink-0 items-center gap-1.5 rounded-pill px-4 font-medium ${bucket === item.id ? "bg-ink text-on-ink" : "bg-well text-ink"}`}
                >
                  {item.name}
                  <span data-bucket-count={item.id} className="tabular-nums opacity-70">
                    {inbox[item.id].length}
                  </span>
                </button>
              ))}
            </div>
            {bucket === "new" ? (
              <JobDeck jobs={state.jobs || []} today={day} replaceJob={state.replaceJob} />
            ) : rows.length === 0 ? (
              <div className="mt-3 rounded-card bg-surface p-5 shadow-raised" data-state="empty">
                <p className="text-section font-semibold">Nothing here</p>
                <p className="mt-1 text-muted">{current.empty}</p>
              </div>
            ) : (
              <ul className="mt-3 rounded-card bg-surface px-4 py-1 shadow-raised" aria-label={current.name}>
                {rows.map((job) => (
                  <Row key={job.id} job={job} replaceJob={state.replaceJob} />
                ))}
              </ul>
            )}
          </>
        ) : null}
      </section>
    </div>
  );
}

/* ---------- the deck ---------- */

const COMMIT = 0.3; // share of the card width that commits a swipe
const FLICK = 0.6; // px per ms
const FLICK_MIN = 48;
const MAX_TILT = 6;
const FLY_MS = 200;
const BACK_MS = 160;
const EASE = "cubic-bezier(0.2, 0, 0, 1)";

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
 * To review, one card at a time. Swipe right (or Save, or →) saves; swipe left (or Pass, or ←) passes; Interested
 * and Snooze sit under the card. Undo (U, or Ctrl/⌘+Z) takes back the last decision and brings its card back on top.
 * Each decision is one PATCH; one that fails brings the card back and says so.
 */
function JobDeck({ jobs, today: day, replaceJob }: { jobs: Job[]; today: string; replaceJob: (job: Job) => void }) {
  const [deck, setDeck] = useState<Deck>(() => createJobDeck(Date.now()) as Deck);
  const [front, setFront] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [snoozing, setSnoozing] = useState(false);
  const [until, setUntil] = useState("");
  const [dir, setDir] = useState(0);
  // The stamp names what a button sent ("Interested"), not just the swipe direction.
  const [stampText, setStampText] = useState("");
  const [flying, setFlying] = useState(false);
  const card = useRef<HTMLDivElement | null>(null);
  const stamp = useRef<HTMLSpanElement | null>(null);
  const wash = useRef<HTMLSpanElement | null>(null);
  const drag = useRef<{ id: number; x0: number; dx: number; samples: [number, number][]; frame: number } | null>(null);
  const settling = useRef(false);

  const queue = useMemo(() => {
    const list = deckQueue(jobs, day) as Job[];
    // A card brought back by Undo goes on top.
    const at = front ? list.findIndex((job) => job.id === front) : -1;
    return at > 0 ? [list[at], ...list.slice(0, at), ...list.slice(at + 1)] : list;
  }, [jobs, day, front]);
  const job = queue[0] || null;
  const next = queue[1] || null;
  const progress = deckProgress(deck, queue.length) as { done: number; left: number; total: number; saved: number; passed: number; interested: number; snoozed: number };
  const blocked = busy || flying;
  const canUndo = deck.log.length > 0 && !blocked;

  useEffect(() => {
    setSnoozing(false);
    setUntil("");
    setDir(0);
    setStampText("");
  }, [job?.id]);

  async function decide(target: Job, action: Action, date = "") {
    setBusy(true);
    setError("");
    const made = recordDecision(deck, target, action, { until: date, at: Date.now() }) as { deck: Deck; patch: Record<string, unknown> };
    const result = await patchJob(target.id, made.patch);
    setBusy(false);
    if (!result.job) {
      setError(result.error);
      return false;
    }
    setDeck(made.deck);
    if (front === target.id) setFront("");
    replaceJob(result.job);
    return true;
  }

  async function undo() {
    const taken = undoDecision(deck) as { deck: Deck; entry: Entry; patch: Record<string, unknown> } | null;
    if (!taken || blocked || settling.current) return;
    setBusy(true);
    setError("");
    setDeck(taken.deck);
    const result = await patchJob(taken.entry.id, taken.patch);
    setBusy(false);
    if (!result.job) {
      setDeck((current) => restoreEntry(current, taken.entry) as Deck);
      setError(result.error);
      return;
    }
    setFront(taken.entry.id);
    replaceJob(result.job);
  }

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
    if (!el) return;
    play(el, reduced() ? [{ opacity: 0.4 }, { opacity: 1 }] : [{ transform: `translate3d(${from}px,0,0) rotate(${tiltFor(from, el.offsetWidth || 1)}deg)` }, { transform: "none" }], BACK_MS);
  }
  /** Send the top card off one way (1 saves or marks interested, -1 passes), then save; a failure brings it back. */
  async function fly(way: number, action: Action, from = 0) {
    const target = job;
    const el = card.current;
    if (!target || settling.current || busy) return;
    settling.current = true;
    setFlying(true);
    try {
      if (!el) {
        await decide(target, action);
        return;
      }
      const width = el.offsetWidth || 1;
      setStampText(action === "interested" ? "Interested" : "");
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
      const ok = await decide(target, action);
      if (!ok) {
        run.cancel();
        paint(0);
        play(el, [{ opacity: 0 }, { opacity: 1 }], BACK_MS);
      }
    } finally {
      settling.current = false;
      setFlying(false);
    }
  }

  // Keys read the latest state through this ref, so the listener is bound once.
  const live = useRef({ job, blocked, canUndo, fly, undo });
  live.current = { job, blocked, canUndo, fly, undo };
  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      const state = live.current;
      const target = event.target as HTMLElement | null;
      if (target && /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName || "")) return;
      // Only when nothing else has focus, or focus is on the deck itself: arrows on a chip, a button or an
      // open sheet must not save or pass a role.
      if (document.querySelector("[role='dialog'][aria-modal='true']")) return;
      const active = document.activeElement;
      if (active && active !== document.body && !card.current?.contains(active)) return;
      const key = event.key.toLowerCase();
      const isUndo = (key === "u" && !event.metaKey && !event.ctrlKey) || ((event.metaKey || event.ctrlKey) && key === "z");
      if (isUndo && !event.altKey) {
        if (state.canUndo && !settling.current) {
          event.preventDefault();
          void state.undo();
        }
        return;
      }
      if (event.metaKey || event.ctrlKey || event.altKey || !state.job || state.blocked || settling.current) return;
      if (event.key === "ArrowRight") {
        event.preventDefault();
        void state.fly(1, "save");
      } else if (event.key === "ArrowLeft") {
        event.preventDefault();
        void state.fly(-1, "pass");
      }
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  function down(event: React.PointerEvent) {
    if (blocked || !job || settling.current || drag.current) return;
    if ((event.target as HTMLElement).closest("button, a")) return;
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
      back(dx);
      return;
    }
    void fly(way, way > 0 ? "save" : "pass", dx);
  }
  function cancel(event: React.PointerEvent) {
    const d = drag.current;
    if (!d || d.id !== event.pointerId) return;
    drag.current = null;
    cancelAnimationFrame(d.frame);
    back(d.dx);
  }

  const state = job ? "card" : progress.done ? "done" : "empty";
  const finish = deckFinish(progress) as { title: string; body: string };
  const blue = { "--c": "var(--data-blue)" } as CSSProperties;

  return (
    <div className="mt-3" data-deck={state} data-deck-left={queue.length}>
      <div className="-mx-2.5 flex min-h-tap items-center gap-2">
        <div className="min-w-0 flex-1 px-2.5" data-deck-progress={`${progress.done}/${progress.total}`}>
          {progress.total ? (
            <Ticks
              count={Math.max(1, Math.min(progress.total, 36))}
              height={14}
              label={`${progress.done} of ${progress.total} reviewed`}
              parts={[
                { value: progress.done, color: "var(--brand)" },
                { value: progress.left, color: "var(--line-strong)" },
              ]}
            />
          ) : null}
        </div>
        <button
          type="button"
          aria-label="Undo"
          data-deck-action="undo"
          onClick={() => void undo()}
          disabled={!canUndo}
          className="ds-focus grid h-11 w-11 shrink-0 place-items-center rounded-pill disabled:opacity-35"
        >
          <Icon name="undo" />
        </button>
      </div>
      <p className="sr-only" role="status" data-deck-count="">
        {queue.length} to review
      </p>
      {error && !job ? (
        <p role="alert" data-review-error="" className="mt-3 font-medium text-warn">
          {error}
        </p>
      ) : null}
      {state === "empty" ? (
        <div className="mt-1 rounded-card bg-surface p-5 shadow-raised" data-state="empty">
          <span className="text-ink">
            <Icon name="check" size={28} />
          </span>
          <p className="mt-3 text-section font-semibold">All caught up</p>
          <p className="mt-1 text-muted">{BUCKETS[0].empty}</p>
        </div>
      ) : state === "done" ? (
        <div className="mt-1" data-state="done" data-deck-saved={progress.saved}>
          <Moment notch={<b>Reviewed</b>} title={finish.title} body={finish.body} button="Done" color="var(--data-blue)" onClose={() => setDeck(createJobDeck(Date.now()) as Deck)} />
        </div>
      ) : job ? (
        <>
          <div className="ds-deck">
            {next ? (
              <div className="ds-dcard" data-under="" aria-hidden="true">
                <span className="ds-topfield" style={blue} />
              </div>
            ) : null}
            <div
              key={job.id}
              ref={card}
              className="ds-dcard"
              role="group"
              aria-label={`${job.title} at ${job.company}. Swipe right to save, left to pass.`}
              data-deck-card={job.id}
              onPointerDown={down}
              onPointerMove={move}
              onPointerUp={up}
              onPointerCancel={cancel}
              style={{ willChange: "transform" }}
            >
              <span className="ds-topfield" style={blue} />
              <span ref={wash} className="ds-wash" style={blue} aria-hidden="true" />
              <span ref={stamp} className="ds-stamp" aria-hidden="true" data-deck-stamp={dir < 0 ? "pass" : stampText ? "interested" : "save"}>
                {dir < 0 ? "Pass" : stampText || "Save"}
              </span>
              <div className="flex items-start justify-between">
                <span className="ds-big-ico" style={blue}>
                  <Icon name="jobs" size={56} stroke={1.5} />
                </span>
                <Link
                  href={`/jobs/${job.id}`}
                  aria-label={`Open ${job.title}`}
                  data-inbox-open={job.id}
                  className="ds-focus -mr-2.5 -mt-1 grid h-11 w-11 place-items-center rounded-pill text-muted-strong"
                >
                  <Icon name="expand" size={20} />
                </Link>
              </div>
              <div className="min-w-0">
                <p className="truncate text-[32px] font-semibold leading-[36px] tracking-[-0.025em] lg:text-[40px] lg:leading-[44px]" data-deck-company="">
                  {job.company}
                </p>
                <p className="mt-2 truncate text-[17px] font-medium leading-[24px]" data-deck-title="">
                  {job.title}
                </p>
                <p className="mt-0.5 truncate text-muted-strong">{[job.pay, job.location].filter(Boolean).join(" · ") || " "}</p>
                <p className="mt-0.5 flex min-w-0 gap-x-3 truncate text-meta text-muted-strong">{sourceLine(job)}</p>
              </div>
            </div>
          </div>
          <div className="flex gap-2">
            <button
              type="button"
              data-deck-action="interested"
              disabled={blocked}
              onClick={() => void fly(1, "interested")}
              className={`${BTN} flex-1 bg-well text-ink disabled:opacity-40`}
            >
              Interested
            </button>
            <button
              type="button"
              data-deck-action="snooze"
              aria-expanded={snoozing}
              disabled={blocked}
              onClick={() => setSnoozing((open) => !open)}
              className={`${BTN} flex-1 bg-well text-ink disabled:opacity-40`}
            >
              <Icon name="clock" size={18} className="mr-1.5" />
              Snooze
            </button>
          </div>
          {snoozing ? (
            <div className="mt-2 flex min-w-0 items-center gap-2">
              <input type="date" data-snooze-date="" aria-label="Snooze until" min={tomorrow()} value={until} onChange={(event) => setUntil(event.target.value)} className={DATE} />
              <button
                type="button"
                data-snooze-save=""
                disabled={blocked || !until}
                onClick={() => void decide(job, "snooze", until)}
                className={`${BTN} shrink-0 bg-ink font-semibold text-on-ink disabled:opacity-40`}
              >
                Snooze
              </button>
            </div>
          ) : null}
          {error ? (
            <p role="alert" data-review-error="" className="mt-3 font-medium text-warn">
              {error}
            </p>
          ) : null}
          <div className="mt-3 flex gap-3">
            <button type="button" data-deck-action="pass" disabled={blocked} onClick={() => void fly(-1, "pass")} className={`${BIG} flex-none basis-[34%] bg-well text-ink`}>
              Pass
            </button>
            <button type="button" data-deck-action="save" disabled={blocked} onClick={() => void fly(1, "save")} className={`${BIG} min-w-0 bg-brand text-on-brand`}>
              <Icon name="check" size={20} className="shrink-0" />
              Save
            </button>
          </div>
          <p className="mt-3 hidden text-center text-meta text-muted-strong lg:block">← Pass · → Save · U Undo</p>
        </>
      ) : null}
    </div>
  );
}
