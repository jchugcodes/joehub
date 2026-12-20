"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { ExtraConfirm, ExtraSheet, JobContacts, JobHistory, JobMessages, useExtras } from "./JobExtras";
import { Icon } from "./Icon";
import { ReviewActions } from "./JobsInbox";
import { arrangementName, fitName, JobEditor, outcomeName, stageName, useJobs, type Job } from "./JobsData";
import { Block, Card, TextLine } from "./Skeleton";
import { interviewWhen } from "../lib/today.mjs";

/** JE: one real job, every field. A field that was never filled in says "Not added"; nothing is invented. */

const NOT_ADDED = "Not added";

function safeLink(value: string | undefined) {
  if (!value) return null;
  try {
    const url = new URL(value);
    return url.protocol === "https:" || url.protocol === "http:" ? { href: url.href, label: url.host + (url.pathname === "/" ? "" : url.pathname) } : null;
  } catch {
    return null;
  }
}

function Empty() {
  return (
    <span data-not-added="" className="text-muted">
      {NOT_ADDED}
    </span>
  );
}

function Fact({ label, fact, children }: { label: string; fact: string; children: ReactNode }) {
  return (
    <div data-fact={fact} className="flex min-h-12 min-w-0 items-start justify-between gap-4 px-4 py-3">
      <dt className="shrink-0 text-body text-muted">{label}</dt>
      <dd className="min-w-0 text-right text-body text-ink [overflow-wrap:anywhere]">{children}</dd>
    </div>
  );
}

function TextCard({ title, fact, value }: { title: string; fact: string; value: string | undefined }) {
  return (
    <section data-fact={fact} aria-labelledby={`job-fact-${fact}`} className="card mt-3 p-4">
      <h2 id={`job-fact-${fact}`} className="text-body font-medium text-ink">
        {title}
      </h2>
      <p className="mt-2 whitespace-pre-wrap text-body text-ink [overflow-wrap:anywhere]">{value ? value : <Empty />}</p>
    </section>
  );
}

function Skeleton() {
  return (
    <div data-skeleton="job-detail" aria-busy="true" className="px-4 pt-4">
      <TextLine height={24} width="60%" />
      <TextLine height={13} width="35%" className="mt-2" />
      <Card className="mt-4 space-y-3 p-4">
        {[0, 1, 2, 3].map((item) => (
          <div key={item} className="flex items-center justify-between gap-4">
            <TextLine height={13} width="30%" />
            <TextLine height={13} width="35%" />
          </div>
        ))}
      </Card>
      <Card className="mt-3 p-4">
        <Block height={64} />
      </Card>
    </div>
  );
}

function Message({ title, body, action }: { title: string; body: string; action?: ReactNode }) {
  return (
    <div className="card mx-4 mt-4 p-4" data-state={title === "Not found" ? "not-found" : "error"} role={title === "Not found" ? undefined : "alert"}>
      <p className="text-body font-medium text-ink">{title}</p>
      <p className="mt-1 text-ui-14 text-muted">{body}</p>
      {action}
    </div>
  );
}

export function JobDetail({ id }: { id: string }) {
  const router = useRouter();
  const state = useJobs();
  const [wide, setWide] = useState(false);
  const seen = useRef(false);
  const job: Job | null = state.jobs ? state.jobs.find((item) => item.id === id) || null : null;
  const extras = useExtras(job, state.replaceJob);
  const editorOpen = state.mode !== "";
  const extraOpen = extras.sheet !== null;

  useEffect(() => {
    const media = window.matchMedia("(min-width: 1024px)");
    const apply = () => setWide(media.matches);
    apply();
    media.addEventListener("change", apply);
    return () => media.removeEventListener("change", apply);
  }, []);

  // One side panel at a time: opening an add or edit sheet for history, contacts or messages closes the job editor.
  const closeEditor = state.close;
  useEffect(() => {
    if (extraOpen && editorOpen) closeEditor();
  }, [extraOpen, editorOpen, closeEditor]);

  // A job that was here and is gone was just deleted from this page: go back to the pipeline.
  useEffect(() => {
    if (job) seen.current = true;
    else if (seen.current && state.jobs) router.replace("/jobs");
  }, [job, state.jobs, router]);

  const phase = job ? "ready" : state.failed && !state.jobs ? "error" : state.jobs ? "missing" : "loading";

  const header = (
    <header className="px-5">
      <Link
        href="/jobs"
        onClick={() => {
          try {
            sessionStorage.setItem("joehub.jobs.return", id);
          } catch {
            // Private windows can refuse storage; focus just isn't restored.
          }
        }}
        className="-ml-2 inline-flex min-h-11 items-center gap-1 pr-3 text-body text-muted"
      >
        <Icon name="back" size={20} />
        Jobs
      </Link>
      {job ? (
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <h1 data-job-title="" className="text-ui-22 font-bold text-ink [overflow-wrap:anywhere]">
              {job.title}
            </h1>
            <p data-job-company="" className="text-body text-muted [overflow-wrap:anywhere]">
              {job.company}
            </p>
          </div>
          <button type="button" data-edit-job="" onClick={() => { extras.close(); state.openEdit(job); }} className="inline-flex min-h-11 shrink-0 items-center px-1 text-body font-medium text-accent">
            Edit
          </button>
        </div>
      ) : null}
    </header>
  );

  let body: ReactNode = null;
  if (phase === "loading") body = <Skeleton />;
  if (phase === "error") {
    body = (
      <Message
        title="Couldn’t load this job"
        body="Nothing was changed."
        action={
          <button type="button" onClick={() => void state.load()} className="mt-3 flex min-h-11 w-full items-center justify-center rounded-xl bg-brand px-4 text-body font-medium text-on-brand">
            Retry
          </button>
        }
      />
    );
  }
  if (phase === "missing") {
    body = (
      <Message
        title="Not found"
        body="That job is not here. It may have been deleted."
        action={
          <Link href="/jobs" className="mt-3 inline-flex min-h-11 items-center text-body font-medium text-accent">
            Back to jobs
          </Link>
        }
      />
    );
  }
  if (job) {
    const link = safeLink(job.link);
    const blockers = Array.isArray(job.blockers) ? job.blockers : [];
    body = (
      <div className="px-4" data-job-detail={job.id}>
        <dl className="card mt-4 min-w-0 divide-y divide-line">
          <Fact label="Stage" fact="stage">
            {stageName(job.stage)}
          </Fact>
          {job.interviewAt ? (
            <Fact label="Interview" fact="interview">
              {interviewWhen(job.interviewAt) || job.interviewAt}
            </Fact>
          ) : null}
          <Fact label="Outcome" fact="outcome">
            {job.outcome ? outcomeName(job.outcome) : "Open"}
          </Fact>
          {job.source ? (
            <Fact label="Found by" fact="source">
              {job.source.name}
            </Fact>
          ) : null}
          <Fact label="Pay" fact="pay">
            {job.pay ? job.pay : <Empty />}
          </Fact>
          <Fact label="Location" fact="location">
            {job.location ? job.location : <Empty />}
          </Fact>
          <Fact label="Work arrangement" fact="arrangement">
            {job.arrangement ? arrangementName(job.arrangement) : <Empty />}
          </Fact>
          <Fact label="Fit" fact="fit">
            {job.fit ? fitName(job.fit) : <Empty />}
          </Fact>
          <Fact label="Listing" fact="link">
            {link ? (
              <a href={link.href} target="_blank" rel="noopener noreferrer" data-job-link="" className="font-medium text-accent underline underline-offset-2">
                {link.label}
              </a>
            ) : (
              <Empty />
            )}
          </Fact>
        </dl>

        <section data-fact="review" data-review-state={job.review || "new"} aria-labelledby="job-review" className="card mt-3 p-4">
          <h2 id="job-review" className="text-body font-medium text-ink">
            Your decision
          </h2>
          <p className="mt-1 text-ui-14 text-muted">This is only a note for you. Nothing is applied or sent.</p>
          <div className="mt-3">
            <ReviewActions job={job} replaceJob={state.replaceJob} />
          </div>
        </section>

        <TextCard title="Description" fact="description" value={job.description} />
        <TextCard title="Notes" fact="notes" value={job.notes} />
        <TextCard title="Questions" fact="questions" value={job.questions} />

        <section
          data-fact="blockers"
          data-blockers={blockers.length ? "some" : "none"}
          aria-labelledby="job-blockers"
          className={`card mt-3 p-4 ${blockers.length ? "border-warn" : ""}`}
        >
          <h2 id="job-blockers" className={`text-body font-medium ${blockers.length ? "text-warn" : "text-ink"}`}>
            Blockers
          </h2>
          {blockers.length ? (
            <ul className="mt-2 space-y-2">
              {blockers.map((item, index) => (
                <li key={index} data-blocker="" className="flex items-start gap-2 text-body text-ink [overflow-wrap:anywhere]">
                  <span aria-hidden="true" className="mt-2 h-2 w-2 shrink-0 rounded-full bg-warn" />
                  {item}
                </li>
              ))}
            </ul>
          ) : (
            <p className="mt-2 text-body">
              <Empty />
            </p>
          )}
        </section>

        <JobHistory job={job} extras={extras} />
        <JobContacts job={job} extras={extras} />
        <JobMessages job={job} extras={extras} />
      </div>
    );
  }

  return (
    <div className="min-w-0 pb-6" data-layout={wide ? "panel" : "sheet"} data-job-phase={phase}>
      <div className={wide && (editorOpen || extraOpen) ? "flex min-w-0 items-start gap-6" : "min-w-0"}>
        <div className="min-w-0 flex-1">
          {header}
          {body}
        </div>
        {wide && editorOpen ? <JobEditor state={state} wide /> : null}
        {wide && job && extraOpen ? <ExtraSheet key={`${extras.sheet?.kind}-${extras.sheet && "id" in extras.sheet ? extras.sheet.id : ""}`} job={job} extras={extras} wide /> : null}
      </div>
      {!wide && editorOpen ? <JobEditor state={state} wide={false} /> : null}
      {!wide && job && extraOpen ? <ExtraSheet key={`${extras.sheet?.kind}-${extras.sheet && "id" in extras.sheet ? extras.sheet.id : ""}`} job={job} extras={extras} wide={false} /> : null}
      <ExtraConfirm extras={extras} job={job} />
    </div>
  );
}
