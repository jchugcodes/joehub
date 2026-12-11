"use client";

import Link from "next/link";
import { useMemo, useState } from "react";
import { dayLabel } from "./JobExtras";
import type { Job } from "./JobsData";
import { useJobs } from "./JobsData";
import { PullSpinner, RefreshControl } from "./PullRefresh";
import { JobsSkeleton } from "./Skeleton";
import { JobsTabs } from "./JobsTabs";
import { detroitCalendarDate } from "../lib/detroit-date.mjs";
import { inboxBucket } from "../lib/jobs.mjs";

/**
 * JB: the Scout inbox. Roles a role-finder posted and jobs with blockers share one list where Joe decides:
 * interested, pass or save, or snooze until a later day (America/Detroit). A decision is a note on the job.
 * It never applies, sends or contacts anyone.
 */

type Bucket = "new" | "interested" | "save" | "pass" | "snoozed";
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
const BTN = "inline-flex min-h-11 items-center justify-center rounded-xl border px-3.5 text-body font-medium";

export const today = () => detroitCalendarDate(Date.now()) as string;
export function tomorrow() {
  const next = new Date(`${today()}T00:00:00Z`);
  next.setUTCDate(next.getUTCDate() + 1);
  return next.toISOString().slice(0, 10);
}

/** Interested, pass, save and snooze for one job. Used on each inbox row and on the job detail page. */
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
    try {
      const response = await fetch(`/api/jobs/${job.id}`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
      const next = (await response.json().catch(() => null)) as (Job & { detail?: string }) | null;
      if (!response.ok || !next || !next.id) {
        setError(next?.detail || "Couldn’t save. Nothing was changed.");
        return;
      }
      replaceJob(next);
      setSnoozing(false);
      setUntil("");
    } catch {
      setError("Couldn’t save. Nothing was changed.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div data-review-actions={job.id} className="min-w-0">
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
              className={`${BTN} ${on ? "border-ink bg-ink text-page" : "border-line text-ink"} ${compact ? "flex-1" : ""}`}
            >
              {item.name}
            </button>
          );
        })}
        <button type="button" data-snooze-toggle="" aria-expanded={snoozing} disabled={busy} onClick={() => setSnoozing((open) => !open)} className={`${BTN} border-line text-muted ${compact ? "flex-1" : ""}`}>
          Snooze
        </button>
      </div>
      {snoozed ? (
        <p data-snoozed-until="" className="mt-2 flex flex-wrap items-center gap-x-3 text-ui-12 text-muted">
          Snoozed until {dayLabel(String(job.snoozeUntil))}
          <button type="button" data-unsnooze="" disabled={busy} onClick={() => void send({ op: "snooze", until: null })} className="inline-flex min-h-11 items-center text-ui-12 font-medium text-accent">
            Wake now
          </button>
        </p>
      ) : null}
      {snoozing ? (
        <div className="mt-2 flex min-w-0 items-center gap-2">
          <input
            type="date"
            data-snooze-date=""
            aria-label="Snooze until"
            min={tomorrow()}
            value={until}
            onChange={(event) => setUntil(event.target.value)}
            className="h-11 min-w-0 flex-1 rounded-xl border border-line bg-surface px-3 text-base text-ink outline-none focus:border-2 focus:border-ink"
          />
          <button type="button" data-snooze-save="" disabled={busy || !until} onClick={() => void send({ op: "snooze", until })} className="inline-flex min-h-11 shrink-0 items-center rounded-xl bg-brand px-3.5 text-body font-medium text-on-brand disabled:opacity-50">
            Snooze
          </button>
        </div>
      ) : null}
      {error ? (
        <p role="alert" data-review-error="" className="mt-2 text-ui-14 text-warn">
          {error}
        </p>
      ) : null}
    </div>
  );
}

function Row({ job, replaceJob }: { job: Job; replaceJob: (job: Job) => void }) {
  const blockers = Array.isArray(job.blockers) ? job.blockers : [];
  return (
    <li data-inbox-row={job.id} className="card min-w-0 p-3 [overflow-wrap:anywhere]">
      <Link href={`/jobs/${job.id}`} data-inbox-open={job.id} className="block min-h-11">
        <span className="block text-ui-15 font-bold text-ink">{job.title}</span>
        <span className="block text-ui-12 text-muted">{[job.company, job.location].filter(Boolean).join(" · ")}</span>
      </Link>
      <p className="mt-1 flex flex-wrap gap-x-3 text-ui-12 text-muted">
        {job.source ? <span data-source="">Found by {job.source.name}</span> : null}
        {blockers.length ? (
          <span data-blocked="" className="font-medium text-warn">
            Blocked: {blockers[0]}
            {blockers.length > 1 ? ` (+${blockers.length - 1})` : ""}
          </span>
        ) : null}
      </p>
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
    <div className="min-w-0 pb-6" data-inbox-phase={phase}>
      <header className="flex items-start justify-between px-5">
        <div>
          <p className="text-ui-13 text-muted">Jobs</p>
          <h1 className="text-ui-22 font-bold text-ink">Inbox</h1>
        </div>
        <RefreshControl pull={state.pull} />
      </header>
      <PullSpinner pull={state.pull} />
      <JobsTabs current="Inbox" />
      <section aria-label="Inbox" className="mt-4 px-4">
        {phase === "error" ? (
          <div className="card p-4" role="alert" data-state="error">
            <p className="text-body text-ink">Couldn’t load your inbox. Nothing was changed.</p>
            <button type="button" onClick={() => void state.load()} className="mt-3 flex min-h-11 w-full items-center justify-center rounded-xl bg-brand px-4 text-body font-medium text-on-brand">
              Retry
            </button>
          </div>
        ) : null}
        {phase === "loading" ? (
          <>
            <JobsSkeleton />
            <p role="status" className="mt-3 px-1 text-ui-12 text-muted">
              Loading your inbox…
            </p>
          </>
        ) : null}
        {phase === "ready" ? (
          <>
            <div role="group" aria-label="Show" className="flex flex-wrap gap-2">
              {BUCKETS.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  data-bucket={item.id}
                  aria-pressed={bucket === item.id}
                  onClick={() => setBucket(item.id)}
                  className={`inline-flex min-h-11 items-center gap-1.5 rounded-full border px-3.5 text-body font-medium ${bucket === item.id ? "border-ink bg-ink text-page" : "border-line text-muted"}`}
                >
                  {item.name}
                  <span data-bucket-count={item.id} className="tabular-nums">
                    {inbox[item.id].length}
                  </span>
                </button>
              ))}
            </div>
            {rows.length === 0 ? (
              <div className="card mt-3 p-4" data-state="empty">
                <p className="text-body font-medium text-ink">{bucket === "new" ? "All caught up" : "Nothing here"}</p>
                <p className="mt-1 text-ui-14 text-muted">{current.empty}</p>
              </div>
            ) : (
              <ul className="mt-3 space-y-2" aria-label={current.name}>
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
