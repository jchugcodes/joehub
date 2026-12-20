"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useState, type CSSProperties } from "react";
import { HeroCard } from "./HeroCard";
import { Icon } from "./Icon";
import { OUTCOMES, STAGES, outcomeName, stageName, type Job, type JobsState } from "./JobsData";
import { JobsSkeleton } from "./Skeleton";
import { Ticks } from "./Ticks";
import { detroitCalendarDate } from "../lib/detroit-date.mjs";
import { filterJobs, pipelineJobs } from "../lib/jobs.mjs";
import { funnelBars, inboxWaiting, jobsHero, stageTicks } from "../lib/jobs-view.mjs";

/**
 * JJ: Jobs in the new system. The next interview as the hero, what Scout found as a card that opens the inbox, and
 * the pipeline as one bar per stage (tap one to filter). Under it, the jobs as a board or a list (the choice is
 * remembered on this device); a list row's ticks show how far the job got. Found roles stay in the inbox.
 */

type Mode = "board" | "list";
const VIEW_KEY = "joehub.jobs.view";
const FIELD = "h-11 w-full min-w-0 rounded-ds-md border border-line-strong bg-surface px-3 text-base text-ink outline-none focus:border-2 focus:border-ink";
const TONE: Record<string, string> = { open: "var(--data-blue)", won: "var(--brand)", closed: "var(--data-slate)" };
const INK_BUTTON = "ds-focus inline-flex min-h-tap items-center justify-center rounded-pill bg-ink px-5 font-semibold text-on-ink";

function readMode(): Mode {
  try {
    return window.localStorage.getItem(VIEW_KEY) === "list" ? "list" : "board";
  } catch {
    return "board";
  }
}

type Phase = "loading" | "empty" | "error" | "list";

/** What the screen shows: the forced views (?view=) win, then the real load. */
export function jobsPhase(state: JobsState, forced: "" | "loading" | "empty" | "error"): Phase {
  if (forced === "error" || (forced === "" && state.failed)) return "error";
  if (forced === "loading") return "loading";
  if (forced === "empty") return "empty";
  if (!state.jobs) return "loading";
  return pipelineJobs(state.jobs).length ? "list" : "empty";
}

export function JobsViews({ state, forced = "", onRetry, wide = false }: { state: JobsState; forced?: "" | "loading" | "empty" | "error"; onRetry: () => void; wide?: boolean }) {
  const router = useRouter();
  const [mode, setMode] = useState<Mode>("board");
  const [query, setQuery] = useState("");
  const [stage, setStage] = useState("");
  const [outcome, setOutcome] = useState("");
  const [hydrated, setHydrated] = useState(false);
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    setMode(readMode());
    setHydrated(true);
    // A page left open past midnight: the hero and the inbox count catch up when it comes back.
    const refresh = () => setNow(Date.now());
    document.addEventListener("visibilitychange", refresh);
    window.addEventListener("focus", refresh);
    // Once a minute, so an interview that has passed leaves the hero while the page stays open. No request.
    const tick = window.setInterval(refresh, 60_000);
    return () => {
      document.removeEventListener("visibilitychange", refresh);
      window.removeEventListener("focus", refresh);
      window.clearInterval(tick);
    };
  }, []);

  useEffect(() => {
    if (window.location.hash === "#list") setMode("list");
    if (window.location.hash === "#board") setMode("board");
  }, []);

  function pick(next: Mode) {
    setMode(next);
    try {
      window.localStorage.setItem(VIEW_KEY, next);
    } catch {
      // Private windows can refuse storage; the view just isn't remembered.
    }
  }

  const phase = jobsPhase(state, forced);
  const all = useMemo(() => (forced === "empty" ? [] : state.jobs || []), [forced, state.jobs]);
  const jobs = useMemo(() => pipelineJobs(all) as Job[], [all]);
  const matches = useMemo(() => filterJobs(jobs, { query, stage, outcome }) as Job[], [jobs, query, stage, outcome]);
  const bars = useMemo(() => funnelBars(jobs) as { stage: string; name: string; count: number; px: number }[], [jobs]);
  const today = detroitCalendarDate(now) as string;
  const waiting = inboxWaiting(all, today) as number;
  const hero = useMemo(() => jobsHero(jobs, now), [jobs, now]);
  const filtering = query.trim() !== "" || stage !== "" || outcome !== "";

  function clear() {
    setQuery("");
    setStage("");
    setOutcome("");
  }

  const scout = <ScoutCard count={waiting} />;

  return (
    <section id="overview" aria-label="Your jobs" className="mt-2 px-5 font-outfit text-ink" data-jobs-section={phase} data-jobs-ready={hydrated && phase !== "loading" ? "true" : undefined}>
      {phase === "error" ? (
        <div className="card p-5" role="alert">
          <span className="text-warn">
            <Icon name="alert" size={28} />
          </span>
          <p className="mt-3 text-section font-semibold">Couldn’t load your jobs.</p>
          <p className="mt-1 text-muted">Nothing was changed. Try again in a moment.</p>
          <button type="button" onClick={onRetry} className={`${INK_BUTTON} mt-4`}>
            Retry
          </button>
        </div>
      ) : null}

      {phase === "loading" ? (
        <div className="-mx-5">
          <JobsSkeleton />
          <p role="status" className="sr-only">
            Loading your jobs…
          </p>
        </div>
      ) : null}

      {phase === "empty" ? (
        <div className="space-y-3">
          <div className="card p-5">
            <span className="text-ink">
              <Icon name="jobs" size={28} />
            </span>
            <p className="mt-3 text-section font-semibold">No jobs yet</p>
            <p className="mt-1 text-muted">Add a role to keep its stage and notes in one place.</p>
          </div>
          {scout}
        </div>
      ) : null}

      {phase === "list" ? (
        <>
          <div className={wide ? "grid grid-cols-[minmax(0,1fr)_360px] items-start gap-3" : "space-y-3"}>
            <NextInterview hero={hero} onOpen={(id) => router.push(`/jobs/${encodeURIComponent(id)}`)} />
            <div className="space-y-3">
              {scout}
              <div className="rounded-card bg-surface px-3 pb-2 pt-3 shadow-raised">
                <div role="group" aria-label="Filter by stage" className="ds-funnel">
                  {bars.map((bar) => (
                    <button
                      key={bar.stage}
                      type="button"
                      data-stage-count={bar.stage}
                      aria-pressed={stage === bar.stage}
                      aria-label={`${bar.name}: ${bar.count}`}
                      onClick={() => setStage((current) => (current === bar.stage ? "" : bar.stage))}
                      className="ds-focus"
                    >
                      <span className="text-[20px] font-semibold leading-[24px] tabular-nums text-ink">{bar.count}</span>
                      <i style={{ height: bar.px }} aria-hidden="true" />
                      <span className="truncate">{bar.name}</span>
                    </button>
                  ))}
                </div>
              </div>
            </div>
          </div>

          <div className="mt-5 flex min-w-0 items-center justify-between gap-3">
            <h2 className="min-w-0 truncate text-section font-semibold" data-jobs-heading="">
              {stage ? stageName(stage) : "All jobs"}
            </h2>
            <div className="ds-seg w-[176px] shrink-0 font-outfit" role="radiogroup" aria-label="View">
              {(["board", "list"] as const).map((item) => (
                <button key={item} type="button" role="radio" data-view={item} aria-checked={mode === item} onClick={() => pick(item)} className="ds-focus">
                  {item === "board" ? "Board" : "List"}
                </button>
              ))}
            </div>
          </div>

          {mode === "board" ? (
            <Board jobs={matches} stage={stage} />
          ) : (
            <div id="list" className="mt-3">
              <div className="grid min-w-0 grid-cols-2 gap-2">
                <label className="relative col-span-2 block">
                  <span className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-muted-strong" aria-hidden="true">
                    <Icon name="search" size={18} />
                  </span>
                  <input
                    type="search"
                    data-job-search=""
                    aria-label="Search jobs"
                    placeholder="Search company or title"
                    value={query}
                    onChange={(event) => setQuery(event.target.value)}
                    autoComplete="off"
                    className={`${FIELD} pl-10`}
                  />
                </label>
                <select data-job-filter="stage" aria-label="Stage" value={stage} onChange={(event) => setStage(event.target.value)} className={FIELD}>
                  <option value="">Any stage</option>
                  {STAGES.map((item) => (
                    <option key={item.id} value={item.id}>
                      {item.name}
                    </option>
                  ))}
                </select>
                <select data-job-filter="outcome" aria-label="Outcome" value={outcome} onChange={(event) => setOutcome(event.target.value)} className={FIELD}>
                  <option value="">Any outcome</option>
                  {OUTCOMES.map((item) => (
                    <option key={item.id || "open"} value={item.id || "open"}>
                      {item.name}
                    </option>
                  ))}
                </select>
              </div>
              <p role="status" data-job-count="" className="mt-2 px-1 text-meta text-muted-strong">
                {filtering ? `${matches.length} of ${jobs.length} jobs` : `${jobs.length} ${jobs.length === 1 ? "job" : "jobs"}`}
              </p>
              {matches.length === 0 ? (
                <div className="mt-2 rounded-card bg-surface p-5 shadow-raised" data-job-none="">
                  <p className="text-section font-semibold">No jobs match</p>
                  <p className="mt-1 text-muted">Nothing fits that search and those filters.</p>
                  <button type="button" data-clear-filters="" onClick={clear} className={`${INK_BUTTON} mt-4`}>
                    Clear filters
                  </button>
                </div>
              ) : (
                <ul className="mt-2 rounded-card bg-surface px-4 py-1 shadow-raised">
                  {matches.map((job) => (
                    <li key={job.id} className="border-t border-line first:border-t-transparent">
                      <JobRow job={job} />
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}
        </>
      ) : null}
    </section>
  );
}

type Hero = ReturnType<typeof jobsHero> & { next: null | { id: string; company: string; title: string; label: string; days: number; pct: number } };

function notchFor(days: number) {
  return days <= 0 ? "Today" : days === 1 ? "Tomorrow" : `In ${days} days`;
}

/** The hero: the next interview, its day in the notch; with none, how many jobs are open. */
function NextInterview({ hero, onOpen }: { hero: Hero; onOpen: (id: string) => void }) {
  const next = hero.next;
  if (!next) {
    return (
      <div data-jobs-hero="none">
        <HeroCard notch={<b>{hero.open} open</b>} label="Next interview">
          <p className="mb-1 mt-1 text-[36px] font-semibold leading-[40px] tracking-[-0.02em]">None booked</p>
          <Ticks height={34} count={14} parts={[{ value: 1, color: "var(--hero-low)" }]} label="No interview booked" />
        </HeroCard>
      </div>
    );
  }
  const filled = Math.round((next.pct / 100) * 14);
  return (
    <div data-jobs-hero={next.id}>
      <HeroCard notch={<b>{notchFor(next.days)}</b>} label="Interview" action={{ label: `Open ${next.company}`, icon: "expand", onClick: () => onOpen(next.id) }}>
        <p className="mb-1 mt-1 truncate text-[40px] font-semibold leading-[44px] tracking-[-0.025em]" data-hero-company="">
          {next.company}
        </p>
        <p className="min-h-[22px] truncate text-[15px] leading-[22px] text-hero-muted">
          <b className="font-medium text-on-hero">{next.label}</b> · {next.title}
        </p>
        <Ticks
          height={34}
          count={14}
          parts={[
            { value: filled, color: "var(--brand)" },
            { value: 14 - filled, color: "var(--hero-low)" },
          ]}
          label={`${notchFor(next.days)}: ${next.days <= 0 ? "the interview is today" : `${next.days} ${next.days === 1 ? "day" : "days"} to go`}`}
        />
      </HeroCard>
    </div>
  );
}

/** What Scout found (and blocked jobs): the count waiting in To review, and the way into the inbox. */
function ScoutCard({ count }: { count: number }) {
  return (
    <Link
      href="/jobs/inbox"
      data-scout-card={count}
      className="ds-sortcard ds-focus flex w-full items-center gap-3.5 rounded-card bg-surface py-3 pl-4 pr-3 text-left text-ink shadow-raised hover:text-ink focus:text-ink"
    >
      <span className="ds-ico h-11 w-11" style={{ "--c": "var(--data-blue)" } as CSSProperties} aria-hidden="true">
        <Icon name="bot" size={22} />
      </span>
      <span className="min-w-0 flex-1 truncate text-section font-semibold">{count ? `${count} to review` : "Inbox clear"}</span>
      {count ? (
        <span className="inline-flex min-h-tap items-center rounded-pill bg-ink px-5 font-semibold text-on-ink">Review</span>
      ) : (
        <Icon name="chevron" size={18} className="shrink-0 text-muted" />
      )}
    </Link>
  );
}

/** One row: title, company and place, ticks for how far it got; the stage and outcome on the right. */
function JobRow({ job }: { job: Job }) {
  const ticks = stageTicks(job) as { filled: number; total: number; tone: string; label: string };
  return (
    <Link href={`/jobs/${job.id}`} data-job-row={job.id} className="ds-focus flex min-h-row w-full min-w-0 items-center gap-3 py-2.5 text-left text-ink hover:text-ink focus:text-ink">
      <div className="min-w-0 flex-1">
        <div data-job-row-title="" className="truncate font-medium">
          {job.title}
        </div>
        <div className="truncate text-meta leading-[18px] text-muted-strong">{[job.company, job.location].filter(Boolean).join(" · ")}</div>
        <div className="ds-row-ticks w-[92px]">
          <Ticks
            count={ticks.total}
            height={8}
            label={ticks.label}
            parts={[
              { value: ticks.filled, color: TONE[ticks.tone] },
              { value: ticks.total - ticks.filled, color: "var(--well)" },
            ]}
          />
        </div>
      </div>
      <div className="shrink-0 text-right">
        <div data-job-stage="" className="text-meta font-semibold">
          {stageName(job.stage)}
        </div>
        {job.outcome ? (
          <div data-job-outcome="" className="text-meta text-muted-strong">
            {outcomeName(job.outcome)}
          </div>
        ) : null}
      </div>
    </Link>
  );
}

function Board({ jobs, stage }: { jobs: Job[]; stage: string }) {
  const columns = stage ? STAGES.filter((column) => column.id === stage) : STAGES;
  return (
    <>
      <p className="mt-2 flex justify-end">
        {stage ? null : <span className="text-meta text-muted-strong lg:hidden">swipe →</span>}
      </p>
      <div
        id="board"
        tabIndex={0}
        aria-label="Pipeline columns"
        className="scroll-x ds-focus -mx-5 mt-1 flex min-w-0 gap-2.5 overflow-x-auto px-5 pb-1"
        onKeyDown={(event) => {
          if (event.key !== "ArrowRight" && event.key !== "ArrowLeft") return;
          const node = event.currentTarget;
          const column = node.querySelector("section");
          const gap = parseFloat(getComputedStyle(node).columnGap || "0") || 0;
          const distance = (column?.getBoundingClientRect().width ?? 150) + gap;
          node.scrollBy({ left: event.key === "ArrowRight" ? distance : -distance });
          event.preventDefault();
        }}
      >
        {columns.map((column) => {
          const cards = jobs.filter((job) => job.stage === column.id);
          return (
            <section
              key={column.id}
              aria-label={column.name}
              data-column={column.id}
              className={`${stage ? "w-full" : "w-[156px]"} shrink-0 rounded-card bg-well p-2.5 dark:bg-surface lg:w-auto lg:flex-1`}
            >
              <header className="mb-2 flex items-center justify-between px-1 text-meta font-semibold">
                <span className="min-w-0 truncate">{column.name}</span>
                <span className="font-medium tabular-nums text-muted-strong">{cards.length}</span>
              </header>
              {cards.map((job) => {
                const ticks = stageTicks(job) as { tone: string };
                return (
                  <Link
                    key={job.id}
                    href={`/jobs/${job.id}`}
                    data-job-card={job.id}
                    className="ds-focus mb-1.5 block min-h-11 w-full min-w-0 rounded-ds-md bg-surface p-2.5 text-left text-ink shadow-raised [overflow-wrap:anywhere] hover:text-ink focus:text-ink dark:bg-page"
                    style={{ boxShadow: `inset 3px 0 0 ${TONE[ticks.tone]}, var(--shadow-raised)` }}
                  >
                    <span className="block text-meta font-semibold">{job.title}</span>
                    <span className="block text-ui-12 text-muted-strong">{job.company}</span>
                    {job.outcome ? (
                      <span data-job-outcome="" className="mt-1 block text-ui-12 font-medium text-muted-strong">
                        {outcomeName(job.outcome)}
                      </span>
                    ) : null}
                  </Link>
                );
              })}
              {cards.length === 0 ? <p className="px-1 py-2 text-ui-12 text-muted-strong">Nothing here</p> : null}
            </section>
          );
        })}
      </div>
    </>
  );
}
