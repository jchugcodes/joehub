"use client";

import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { DeleteRow } from "./FieldGroup";
import { ConfirmDialog, OverlayPanel } from "./OverlayPanel";

/** JC and JD: the jobs Joe adds and tracks by hand. Real data from /api/jobs; Jobs itself stays hidden in production. */

export type JobEvent = { id: string; at: string; kind: string; text: string; date?: string; notes?: string };
export type JobContact = { id: string; name: string; role: string; email: string; phone: string; note: string };
export type JobMessage = { id: string; date: string; direction: string; contactId: string; text: string; at: string };

export type Job = {
  id: string;
  company: string;
  title: string;
  location: string;
  link: string;
  notes: string;
  stage: string;
  outcome: string | null;
  // JE: optional. Jobs saved before JE have none of these, so every reader falls back to "not added".
  description?: string;
  pay?: string;
  arrangement?: string;
  fit?: string;
  questions?: string;
  blockers?: string[];
  // JG and JH: optional. Jobs saved before them have none, and the page says so rather than inventing a history.
  events?: JobEvent[];
  contacts?: JobContact[];
  messages?: JobMessage[];
  // JB: set on roles a role-finder posted. review is Joe's decision (new until he decides); snoozeUntil hides it from To review.
  source?: { role: string; name: string };
  review?: string;
  snoozeUntil?: string;
  // TD: the next scheduled interview, a Detroit date with an optional time ("2026-12-19" or "2026-12-19T10:00").
  interviewAt?: string;
  createdAt: number;
  updatedAt: number;
};

export const STAGES = [
  { id: "saved", name: "Saved" },
  { id: "applied", name: "Applied" },
  { id: "interviewing", name: "Interviewing" },
  { id: "offer", name: "Offer" },
];
export const OUTCOMES = [
  { id: "", name: "Open" },
  { id: "accepted", name: "Accepted" },
  { id: "declined", name: "Declined" },
  { id: "rejected", name: "Rejected" },
  { id: "withdrawn", name: "Withdrawn" },
];

export const ARRANGEMENTS = [
  { id: "", name: "Not set" },
  { id: "remote", name: "Remote" },
  { id: "hybrid", name: "Hybrid" },
  { id: "onsite", name: "Onsite" },
];
export const FITS = [
  { id: "", name: "Not set" },
  { id: "strong", name: "Strong" },
  { id: "good", name: "Good" },
  { id: "weak", name: "Weak" },
];
export const MAX_BLOCKERS = 10;
export const arrangementName = (id?: string) => (id ? ARRANGEMENTS.find((item) => item.id === id)?.name || id : "");
export const fitName = (id?: string) => (id ? FITS.find((item) => item.id === id)?.name || id : "");

export const stageName = (id: string) => STAGES.find((item) => item.id === id)?.name || id;
export const outcomeName = (id: string | null) => (id ? OUTCOMES.find((item) => item.id === id)?.name || id : "");
const newestFirst = (list: Job[]) => list.slice().sort((a, b) => b.createdAt - a.createdAt || (a.id < b.id ? -1 : 1));

const INPUT = "h-[52px] w-full rounded-2xl border border-line bg-surface px-4 text-base text-ink outline-none focus:border-2 focus:border-ink";
const AREA = "w-full rounded-2xl border border-line bg-surface px-4 py-3 text-base text-ink outline-none focus:border-2 focus:border-ink";
const PILL = "inline-flex min-h-11 items-center rounded-full border px-4 text-body font-medium";

type Mode = "" | "add" | "edit";

/** live: also re-read the list when the tab comes back or the window is focused (GF). Only the inbox asks for it. */
export function useJobs({ live = false }: { live?: boolean } = {}) {
  const [jobs, setJobs] = useState<Job[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [mode, setMode] = useState<Mode>("");
  const [editingId, setEditingId] = useState("");
  const [company, setCompany] = useState("");
  const [title, setTitle] = useState("");
  const [location, setLocation] = useState("");
  const [link, setLink] = useState("");
  const [notes, setNotes] = useState("");
  const [stage, setStage] = useState("saved");
  const [outcome, setOutcome] = useState("");
  const [description, setDescription] = useState("");
  const [pay, setPay] = useState("");
  const [arrangement, setArrangement] = useState("");
  const [fit, setFit] = useState("");
  const [questions, setQuestions] = useState("");
  const [blockers, setBlockers] = useState<string[]>([]);
  const [interviewDate, setInterviewDate] = useState("");
  const [interviewTime, setInterviewTime] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [confirming, setConfirming] = useState(false);
  const [deleteError, setDeleteError] = useState("");
  const busy = useRef(false);
  // A read that started before a change lands after it must not undo it: every change bumps this, and a read from an older count is dropped.
  const gen = useRef(0);

  const load = useCallback(async (quiet = false) => {
    const mine = ++gen.current;
    if (!quiet) setFailed(false);
    try {
      const response = await fetch("/api/jobs", { cache: "no-store" });
      if (!response.ok) throw new Error("load");
      const body = (await response.json()) as { jobs: Job[] };
      if (mine !== gen.current) return;
      setJobs(newestFirst(body.jobs));
    } catch {
      if (mine !== gen.current || quiet) return;
      setFailed(true);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  // Back on the tab: read at once.
  useEffect(() => {
    if (!live) return undefined;
    const onVisible = () => {
      if (document.visibilityState === "visible" && !busy.current) void load(true);
    };
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("focus", onVisible);
    return () => {
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("focus", onVisible);
    };
  }, [live, load]);

  // TD: a job saved from the Add sheet: read the list again.
  useEffect(() => {
    const onAdded = () => {
      if (!busy.current) void load(true);
    };
    window.addEventListener("joehub-added", onAdded);
    return () => window.removeEventListener("joehub-added", onAdded);
  }, [load]);

  function openAdd() {
    setMode("add");
    setEditingId("");
    setCompany("");
    setTitle("");
    setLocation("");
    setLink("");
    setNotes("");
    setStage("saved");
    setOutcome("");
    setDescription("");
    setPay("");
    setArrangement("");
    setFit("");
    setQuestions("");
    setBlockers([]);
    setInterviewDate("");
    setInterviewTime("");
    setError("");
  }

  function openEdit(job: Job) {
    setMode("edit");
    setEditingId(job.id);
    setCompany(job.company);
    setTitle(job.title);
    setLocation(job.location);
    setLink(job.link);
    setNotes(job.notes);
    setStage(job.stage);
    setOutcome(job.outcome || "");
    setDescription(job.description || "");
    setPay(job.pay || "");
    setArrangement(job.arrangement || "");
    setFit(job.fit || "");
    setQuestions(job.questions || "");
    setBlockers(job.blockers ? job.blockers.slice() : []);
    const [day = "", time = ""] = (job.interviewAt || "").split("T");
    setInterviewDate(day);
    setInterviewTime(time);
    setError("");
  }

  function close() {
    setMode("");
    setEditingId("");
    setConfirming(false);
    setDeleteError("");
    setError("");
  }

  async function save(event?: FormEvent) {
    event?.preventDefault();
    if (busy.current) return;
    if (!company.trim() || !title.trim()) {
      setError(!company.trim() ? "Enter the company." : "Enter the job title.");
      return;
    }
    busy.current = true;
    setSaving(true);
    setError("");
    try {
      // TD: a time needs a date; with no date the interview is cleared.
      const interviewAt = interviewDate ? (interviewTime ? `${interviewDate}T${interviewTime}` : interviewDate) : "";
      const payload = { company, title, location, link, notes, stage, outcome: outcome || null, description, pay, arrangement, fit, questions, blockers: blockers.map((item) => item.trim()).filter(Boolean), interviewAt };
      const response = await fetch(mode === "edit" ? `/api/jobs/${editingId}` : "/api/jobs", {
        method: mode === "edit" ? "PATCH" : "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(payload),
      });
      const body = (await response.json().catch(() => null)) as (Job & { detail?: string }) | null;
      if (!response.ok || !body || !body.id) {
        setError(body?.detail || "Couldn’t save. Nothing was changed.");
        return;
      }
      gen.current += 1;
      setJobs((current) => newestFirst([...(current || []).filter((item) => item.id !== body.id), body]));
      close();
    } catch {
      setError("Couldn’t save. Nothing was changed.");
    } finally {
      busy.current = false;
      setSaving(false);
    }
  }

  async function remove() {
    if (busy.current || !editingId) return;
    busy.current = true;
    setSaving(true);
    setDeleteError("");
    try {
      const response = await fetch(`/api/jobs/${editingId}`, { method: "DELETE" });
      if (!response.ok) {
        const body = (await response.json().catch(() => null)) as { detail?: string } | null;
        setDeleteError(body?.detail || "Couldn’t delete. The job is still here.");
        return;
      }
      gen.current += 1;
      setJobs((current) => (current || []).filter((item) => item.id !== editingId));
      close();
    } catch {
      setDeleteError("Couldn’t delete. The job is still here.");
    } finally {
      busy.current = false;
      setSaving(false);
    }
  }

  /** JG and JH: put a job the server just returned (after a history, contact or message change) into the list. */
  const replaceJob = useCallback((job: Job) => {
    gen.current += 1;
    setJobs((current) => newestFirst([...(current || []).filter((item) => item.id !== job.id), job]));
  }, []);

  return {
    jobs,
    replaceJob,
    failed,
    mode,
    load,
    openAdd,
    openEdit,
    close,
    save,
    remove,
    saving,
    error,
    setError,
    confirming,
    setConfirming,
    deleteError,
    setDeleteError,
    form: { company, setCompany, title, setTitle, location, setLocation, link, setLink, notes, setNotes, stage, setStage, outcome, setOutcome, description, setDescription, pay, setPay, arrangement, setArrangement, fit, setFit, questions, setQuestions, blockers, setBlockers, interviewDate, setInterviewDate, interviewTime, setInterviewTime },
  };
}

export type JobsState = ReturnType<typeof useJobs>;

function Pills({ label, field, items, value, onPick }: { label: string; field: string; items: { id: string; name: string }[]; value: string; onPick: (id: string) => void }) {
  return (
    <>
      <p className="mb-2 mt-4 text-body">{label}</p>
      <div className="flex flex-wrap gap-2" data-field={field}>
        {items.map((item) => (
          <button
            key={item.id || "none"}
            type="button"
            data-value={item.id || "none"}
            aria-pressed={value === item.id}
            onClick={() => onPick(item.id)}
            className={`${PILL} ${value === item.id ? "border-ink bg-ink text-page" : "border-line text-muted"}`}
          >
            {item.name}
          </button>
        ))}
      </div>
    </>
  );
}

/** Add and edit as one side panel (a sheet on a phone). Cancel closes it without a request; Delete asks first. */
export function JobEditor({ state, wide }: { state: JobsState; wide: boolean }) {
  const { form } = state;
  const editing = state.mode === "edit";
  const canSave = !state.saving && form.company.trim() !== "" && form.title.trim() !== "";
  const touch = (set: (value: string) => void) => (event: { target: { value: string } }) => {
    set(event.target.value);
    state.setError("");
  };
  return (
    <>
      <OverlayPanel
        wide={wide}
        title={editing ? "Edit job" : "Add job"}
        onClose={state.close}
        form
        confirming={state.confirming}
        slim
        sheet
        action={
          <button type="submit" form="job-form" disabled={!canSave} className="inline-flex h-11 min-w-11 items-center justify-center bg-transparent p-0 disabled:opacity-50">
            <span className="inline-flex h-8 items-center justify-center rounded-xl bg-brand px-3.5 text-body font-medium text-on-brand">{state.saving ? "Saving…" : "Save"}</span>
          </button>
        }
      >
        <div className="px-5 py-4">
          <form id="job-form" onSubmit={(event) => void state.save(event)} noValidate>
            <label className="mb-4 block">
              <span className="mb-1.5 block text-body">Company</span>
              <input id="job-company" data-autofocus="" value={form.company} onChange={touch(form.setCompany)} maxLength={80} autoComplete="off" className={INPUT} />
            </label>
            <label className="mb-4 block">
              <span className="mb-1.5 block text-body">Job title</span>
              <input id="job-title" value={form.title} onChange={touch(form.setTitle)} maxLength={120} autoComplete="off" className={INPUT} />
            </label>
            <label className="mb-4 block">
              <span className="mb-1.5 block text-body">Location (optional)</span>
              <input id="job-location" value={form.location} onChange={touch(form.setLocation)} maxLength={80} autoComplete="off" className={INPUT} />
            </label>
            <label className="mb-4 block">
              <span className="mb-1.5 block text-body">Link (optional)</span>
              <input id="job-link" type="url" inputMode="url" value={form.link} onChange={touch(form.setLink)} maxLength={500} autoComplete="off" placeholder="https://" className={INPUT} />
            </label>
            <label className="mb-4 block">
              <span className="mb-1.5 block text-body">Pay (optional)</span>
              <input id="job-pay" value={form.pay} onChange={touch(form.setPay)} maxLength={80} autoComplete="off" className={INPUT} />
            </label>
            <Pills label="Stage" field="stage" items={STAGES} value={form.stage} onPick={(id) => { form.setStage(id); state.setError(""); }} />
            <fieldset className="mb-4" data-field="interviewAt">
              <legend className="mb-1.5 block text-body">Interview (optional)</legend>
              <div className="flex min-w-0 gap-2">
                <label className="min-w-0 flex-[3]">
                  <span className="sr-only">Interview date</span>
                  <input id="job-interview-date" type="date" value={form.interviewDate} onChange={touch(form.setInterviewDate)} className={INPUT} />
                </label>
                <label className="min-w-0 flex-[2]">
                  <span className="sr-only">Interview time (optional)</span>
                  <input id="job-interview-time" type="time" value={form.interviewTime} onChange={touch(form.setInterviewTime)} disabled={!form.interviewDate} className={`${INPUT} disabled:opacity-50`} />
                </label>
              </div>
              {form.interviewDate ? (
                <button type="button" data-clear-interview="" onClick={() => { form.setInterviewDate(""); form.setInterviewTime(""); state.setError(""); }} className="mt-1 inline-flex min-h-11 items-center text-body font-medium text-accent">
                  Clear interview
                </button>
              ) : null}
            </fieldset>
            <Pills label="Outcome" field="outcome" items={OUTCOMES} value={form.outcome} onPick={(id) => { form.setOutcome(id); state.setError(""); }} />
            <Pills label="Work arrangement" field="arrangement" items={ARRANGEMENTS} value={form.arrangement} onPick={(id) => { form.setArrangement(id); state.setError(""); }} />
            <Pills label="Fit" field="fit" items={FITS} value={form.fit} onPick={(id) => { form.setFit(id); state.setError(""); }} />
            <label className="mb-2 mt-4 block">
              <span className="mb-1.5 block text-body">Description (optional)</span>
              <textarea id="job-description" value={form.description} onChange={touch(form.setDescription)} maxLength={4000} rows={5} className={AREA} />
            </label>
            <label className="mb-2 mt-4 block">
              <span className="mb-1.5 block text-body">Notes (optional)</span>
              <textarea id="job-notes" value={form.notes} onChange={touch(form.setNotes)} maxLength={2000} rows={4} className={AREA} />
            </label>
            <label className="mb-2 mt-4 block">
              <span className="mb-1.5 block text-body">Questions (optional)</span>
              <textarea id="job-questions" value={form.questions} onChange={touch(form.setQuestions)} maxLength={2000} rows={3} className={AREA} />
            </label>
            <p className="mb-2 mt-4 text-body">Blockers (optional)</p>
            <ul className="space-y-2" data-field="blockers">
              {form.blockers.map((item, index) => (
                <li key={index} className="flex items-center gap-2">
                  <input
                    data-blocker-input=""
                    aria-label={`Blocker ${index + 1}`}
                    value={item}
                    onChange={(event) => {
                      const next = form.blockers.slice();
                      next[index] = event.target.value;
                      form.setBlockers(next);
                      state.setError("");
                    }}
                    maxLength={120}
                    autoComplete="off"
                    className={`${INPUT} min-w-0 flex-1`}
                  />
                  <button
                    type="button"
                    data-remove-blocker=""
                    aria-label={`Remove blocker ${index + 1}`}
                    onClick={() => form.setBlockers(form.blockers.filter((_, at) => at !== index))}
                    className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-xl border border-line text-body text-muted"
                  >
                    ✕
                  </button>
                </li>
              ))}
            </ul>
            {form.blockers.length < MAX_BLOCKERS ? (
              <button
                type="button"
                data-add-blocker=""
                onClick={() => form.setBlockers([...form.blockers, ""])}
                className="mt-2 inline-flex min-h-11 items-center rounded-xl border border-line px-4 text-body font-medium text-accent"
              >
                Add a blocker
              </button>
            ) : null}
            {state.error ? (
              <p role="alert" data-job-error="" className="mt-3 text-body text-warn">
                {state.error}
              </p>
            ) : null}
          </form>
          {editing ? <DeleteRow disabled={state.saving} onClick={() => { state.setDeleteError(""); state.setConfirming(true); }} /> : null}
        </div>
      </OverlayPanel>
      {state.confirming ? (
        <ConfirmDialog
          title="Delete this job?"
          detail="It is removed for good and can’t be brought back."
          error={state.deleteError}
          confirmDisabled={state.saving}
          onCancel={() => {
            state.setConfirming(false);
            state.setDeleteError("");
          }}
          onConfirm={() => void state.remove()}
        />
      ) : null}
    </>
  );
}
