"use client";

import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import { Icon } from "./Icon";
import { OUTCOMES, STAGES, outcomeName, stageName, type Job, type JobsState } from "./JobsData";
import { JobsSkeleton } from "./Skeleton";
import { countByStage, filterJobs, pipelineJobs } from "../lib/jobs.mjs";

/** JF: your real jobs as a board and as a searchable list. The choice is remembered on this device. */

type Mode = "board" | "list";
const VIEW_KEY = "joehub.jobs.view";
const DOT: Record<string, string> = { saved: "#9AA29C", applied: "#3A86C8", interviewing: "#8E7CC3", offer: "#2E8B6A" };
const FIELD = "h-11 w-full min-w-0 rounded-xl border border-line bg-surface px-3 text-base text-ink outline-none focus:border-2 focus:border-ink";

function readMode(): Mode {
  try {
    return window.localStorage.getItem(VIEW_KEY) === "list" ? "list" : "board";
  } catch {
    return "board";
  }
}

export function JobsViews({ state, forced = "", onRetry }: { state: JobsState; forced?: "" | "loading" | "empty" | "error"; onRetry: () => void }) {
  const [mode, setMode] = useState<Mode>("board");
  const [query, setQuery] = useState("");
  const [stage, setStage] = useState("");
  const [outcome, setOutcome] = useState("");

  useEffect(() => {
    setMode(readMode());
  }, []);

  useEffect(() => {
    // The Board and List tabs ask for a view; a link straight to #list or #board does too.
    const onAsk = (event: Event) => {
      const wanted = (event as CustomEvent<string>).detail;
      if (wanted === "board" || wanted === "list") pick(wanted);
    };
    window.addEventListener("jobs-view", onAsk);
    if (window.location.hash === "#list") setMode("list");
    return () => window.removeEventListener("jobs-view", onAsk);
  }, []);

  function pick(next: Mode) {
    setMode(next);
    try {
      window.localStorage.setItem(VIEW_KEY, next);
    } catch {
      // Private windows can refuse storage; the view just isn't remembered.
    }
  }

  const failed = forced === "error" || (forced === "" && state.failed);
  // Roles a role-finder posted live in the Inbox, not in the pipeline.
  const jobs: Job[] | null = forced === "loading" ? null : forced === "empty" ? [] : state.jobs ? (pipelineJobs(state.jobs) as Job[]) : null;
  const matches = useMemo(() => filterJobs(jobs || [], { query, stage, outcome }) as Job[], [jobs, query, stage, outcome]);
  const counts = useMemo(() => countByStage(jobs || []) as { stage: string; count: number }[], [jobs]);
  const phase = failed ? "error" : !jobs ? "loading" : jobs.length ? "list" : "empty";
  const filtering = query.trim() !== "" || stage !== "" || outcome !== "";

  function clear() {
    setQuery("");
    setStage("");
    setOutcome("");
  }

  return (
    <section id="overview" aria-labelledby="your-jobs" className="mt-4 px-4" data-jobs-section={phase}>
      <div className="flex min-w-0 items-center justify-between gap-2 px-1">
        <h2 id="your-jobs" className="text-ui-17 font-bold text-ink">
          Your jobs
        </h2>
        {phase === "list" || phase === "empty" ? (
          <button type="button" data-add-job="" onClick={state.openAdd} className="inline-flex min-h-11 items-center gap-1.5 rounded-xl bg-brand px-3.5 text-body font-medium text-on-brand">
            <Icon name="plus" size={16} />
            Add job
          </button>
        ) : null}
      </div>

      {phase === "error" ? (
        <div className="card mt-2 p-4" role="alert">
          <p className="text-body text-ink">Couldn’t load your jobs. Nothing was changed.</p>
          <button type="button" onClick={onRetry} className="mt-3 flex min-h-11 w-full items-center justify-center rounded-xl bg-support-linkBlue px-4 text-ui-14 font-bold text-white">
            Retry
          </button>
        </div>
      ) : null}

      {phase === "loading" ? (
        <>
          <JobsSkeleton />
          <p role="status" className="mt-3 px-1 text-ui-12 text-muted">
            Loading your jobs…
          </p>
        </>
      ) : null}

      {phase === "empty" ? (
        <div className="card mt-2 p-4">
          <p className="text-body font-medium text-ink">No jobs yet</p>
          <p className="mt-1 text-ui-14 text-muted">Add a role to keep its stage and notes in one place.</p>
        </div>
      ) : null}

      {phase === "list" && jobs ? (
        <>
          <ul className="mt-2 grid min-w-0 grid-cols-2 gap-2.5 sm:grid-cols-4" aria-label="Jobs by stage">
            {counts.map((item) => (
              <li key={item.stage} data-stage-count={item.stage} className="card min-w-0 p-3 [overflow-wrap:anywhere]">
                <p className="flex items-center gap-1.5 text-ui-12 text-muted">
                  <span className="h-2 w-2 shrink-0 rounded-full" style={{ background: DOT[item.stage] }} />
                  {stageName(item.stage)}
                </p>
                <p className="text-ui-28 font-extrabold tabular-nums text-ink">{item.count}</p>
              </li>
            ))}
          </ul>

          <div role="group" aria-label="View" className="mt-4 inline-flex rounded-xl border border-line p-0.5">
            {(["board", "list"] as const).map((item) => (
              <button
                key={item}
                type="button"
                data-view={item}
                aria-pressed={mode === item}
                onClick={() => pick(item)}
                className={`min-h-11 min-w-20 rounded-[10px] px-4 text-body font-medium ${mode === item ? "bg-ink text-page" : "text-muted"}`}
              >
                {item === "board" ? "Board" : "List"}
              </button>
            ))}
          </div>

          {mode === "board" ? (
            <Board jobs={jobs} />
          ) : (
            <div id="list" className="mt-3">
              <div className="grid min-w-0 grid-cols-2 gap-2">
                <input
                  type="search"
                  data-job-search=""
                  aria-label="Search jobs"
                  placeholder="Search company or title"
                  value={query}
                  onChange={(event) => setQuery(event.target.value)}
                  autoComplete="off"
                  className={`${FIELD} col-span-2`}
                />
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
              <p role="status" data-job-count="" className="mt-2 px-1 text-ui-12 text-muted">
                {filtering ? `${matches.length} of ${jobs.length} jobs` : `${jobs.length} ${jobs.length === 1 ? "job" : "jobs"}`}
              </p>
              {matches.length === 0 ? (
                <div className="card mt-2 p-4" data-job-none="">
                  <p className="text-body font-medium text-ink">No jobs match</p>
                  <p className="mt-1 text-ui-14 text-muted">Nothing fits that search and those filters.</p>
                  <button type="button" data-clear-filters="" onClick={clear} className="mt-3 flex min-h-11 w-full items-center justify-center rounded-xl bg-support-linkBlue px-4 text-ui-14 font-bold text-white">
                    Clear filters
                  </button>
                </div>
              ) : (
                <ul className="mt-2 space-y-2">
                  {matches.map((job) => (
                    <li key={job.id}>
                      <Link
                        href={`/jobs/${job.id}`}
                        data-job-row={job.id}
                        className="card flex min-h-14 w-full min-w-0 items-center gap-3 p-3 text-left [overflow-wrap:anywhere]"
                      >
                        <span className="min-w-0 flex-1">
                          <span className="block truncate text-ui-15 font-bold text-ink">{job.title}</span>
                          <span className="block truncate text-ui-12 text-muted">{[job.company, job.location].filter(Boolean).join(" · ")}</span>
                        </span>
                        <span className="shrink-0 text-right">
                          <span data-job-stage="" className="block text-ui-12 font-semibold text-ink">
                            {stageName(job.stage)}
                          </span>
                          {job.outcome ? (
                            <span data-job-outcome="" className="block text-ui-11 text-muted">
                              {outcomeName(job.outcome)}
                            </span>
                          ) : null}
                        </span>
                      </Link>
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

function Board({ jobs }: { jobs: Job[] }) {
  return (
    <>
      <div className="mt-4 flex min-w-0 items-end justify-between gap-2 px-1">
        <h2 className="shrink-0 text-ui-17 font-bold text-ink">Board</h2>
        <span className="text-right text-ui-12 text-muted lg:hidden">swipe →</span>
      </div>
      <div
        id="board"
        tabIndex={0}
        aria-label="Pipeline columns"
        className="scroll-x -mx-4 mt-2 flex min-w-0 gap-2.5 overflow-x-auto px-4 pb-1"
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
        {STAGES.map((column) => {
          const cards = jobs.filter((job) => job.stage === column.id);
          return (
            <section key={column.id} aria-label={column.name} data-column={column.id} className="w-[150px] shrink-0 rounded-2xl border border-line bg-white/60 p-2.5 dark:bg-surface lg:w-auto lg:flex-1">
              <header className="mb-2 flex items-center justify-between text-ui-12 font-bold">
                <span className="flex min-w-0 items-center gap-1.5">
                  <span className="h-2 w-2 shrink-0 rounded-full" style={{ background: DOT[column.id] }} />
                  {column.name}
                </span>
                <span className="font-medium text-muted">{cards.length}</span>
              </header>
              {cards.map((job) => (
                <Link
                  key={job.id}
                  href={`/jobs/${job.id}`}
                  data-job-card={job.id}
                  className="card mb-1.5 block min-h-11 w-full min-w-0 p-2.5 text-left [overflow-wrap:anywhere]"
                  style={{ borderRadius: 12 }}
                >
                  <span className="block text-ui-12 font-semibold text-ink">{job.title}</span>
                  <span className="block text-ui-11 text-muted">{job.company}</span>
                  {job.outcome ? (
                    <span data-job-outcome="" className="mt-1 block text-ui-11 font-medium text-muted">
                      {outcomeName(job.outcome)}
                    </span>
                  ) : null}
                </Link>
              ))}
              {cards.length === 0 ? <p className="px-1 py-2 text-ui-11 text-muted">Nothing here</p> : null}
            </section>
          );
        })}
      </div>
    </>
  );
}
