"use client";

import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { Icon } from "./Icon";
import { DeleteRow } from "./FieldGroup";
import { ConfirmDialog, OverlayPanel } from "./OverlayPanel";

/** JC and JD: the jobs Joe adds and tracks by hand. Real data from /api/jobs; Jobs itself stays hidden in production. */

export type Job = {
  id: string;
  company: string;
  title: string;
  location: string;
  link: string;
  notes: string;
  stage: string;
  outcome: string | null;
  createdAt: number;
  updatedAt: number;
};

const STAGES = [
  { id: "saved", name: "Saved" },
  { id: "applied", name: "Applied" },
  { id: "interviewing", name: "Interviewing" },
  { id: "offer", name: "Offer" },
];
const OUTCOMES = [
  { id: "", name: "Open" },
  { id: "accepted", name: "Accepted" },
  { id: "declined", name: "Declined" },
  { id: "rejected", name: "Rejected" },
  { id: "withdrawn", name: "Withdrawn" },
];

const stageName = (id: string) => STAGES.find((item) => item.id === id)?.name || id;
const outcomeName = (id: string | null) => (id ? OUTCOMES.find((item) => item.id === id)?.name || id : "");
const newestFirst = (list: Job[]) => list.slice().sort((a, b) => b.createdAt - a.createdAt || (a.id < b.id ? -1 : 1));

const INPUT = "h-[52px] w-full rounded-2xl border border-line bg-surface px-4 text-base text-ink outline-none focus:border-2 focus:border-ink";
const PILL = "inline-flex min-h-11 items-center rounded-full border px-4 text-body font-medium";

type Mode = "" | "add" | "edit";

export function useJobs() {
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
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [confirming, setConfirming] = useState(false);
  const [deleteError, setDeleteError] = useState("");
  const busy = useRef(false);

  const load = useCallback(async () => {
    setFailed(false);
    try {
      const response = await fetch("/api/jobs", { cache: "no-store" });
      if (!response.ok) throw new Error("load");
      const body = (await response.json()) as { jobs: Job[] };
      setJobs(newestFirst(body.jobs));
    } catch {
      setFailed(true);
    }
  }, []);

  useEffect(() => {
    void load();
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
      const payload = { company, title, location, link, notes, stage, outcome: outcome || null };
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
      setJobs((current) => (current || []).filter((item) => item.id !== editingId));
      close();
    } catch {
      setDeleteError("Couldn’t delete. The job is still here.");
    } finally {
      busy.current = false;
      setSaving(false);
    }
  }

  return {
    jobs,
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
    form: { company, setCompany, title, setTitle, location, setLocation, link, setLink, notes, setNotes, stage, setStage, outcome, setOutcome },
  };
}

export type JobsState = ReturnType<typeof useJobs>;

/** The list on the Jobs page: your jobs with their stage, an Add job button, and loading, empty and error states. */
export function JobsSection({ state }: { state: JobsState }) {
  const { jobs, failed } = state;
  return (
    <section aria-labelledby="your-jobs" className="mt-4 px-4" data-jobs-section={failed ? "error" : jobs ? (jobs.length ? "list" : "empty") : "loading"}>
      <div className="flex min-w-0 items-center justify-between gap-2 px-1">
        <h2 id="your-jobs" className="text-ui-17 font-bold text-ink">
          Your jobs
        </h2>
        {jobs && !failed ? (
          <button
            type="button"
            data-add-job=""
            onClick={state.openAdd}
            className="inline-flex min-h-11 items-center gap-1.5 rounded-xl bg-brand px-3.5 text-body font-medium text-on-brand"
          >
            <Icon name="plus" size={16} />
            Add job
          </button>
        ) : null}
      </div>
      {failed ? (
        <div className="card mt-2 p-4" role="alert">
          <p className="text-body text-ink">Couldn’t load your jobs. Nothing was changed.</p>
          <button type="button" onClick={() => void state.load()} className="mt-3 flex min-h-11 w-full items-center justify-center rounded-xl bg-support-linkBlue px-4 text-ui-14 font-bold text-white">
            Retry
          </button>
        </div>
      ) : !jobs ? (
        <p role="status" className="mt-3 px-1 text-ui-12 text-muted">
          Loading your jobs…
        </p>
      ) : jobs.length === 0 ? (
        <div className="card mt-2 p-4">
          <p className="text-body font-medium text-ink">No jobs yet</p>
          <p className="mt-1 text-ui-14 text-muted">Add a role to keep its stage and notes in one place.</p>
        </div>
      ) : (
        <ul className="mt-2 space-y-2">
          {jobs.map((job) => (
            <li key={job.id}>
              <button
                type="button"
                data-job-row={job.id}
                onClick={() => state.openEdit(job)}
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
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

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
            <Pills label="Stage" field="stage" items={STAGES} value={form.stage} onPick={(id) => { form.setStage(id); state.setError(""); }} />
            <Pills label="Outcome" field="outcome" items={OUTCOMES} value={form.outcome} onPick={(id) => { form.setOutcome(id); state.setError(""); }} />
            <label className="mb-2 mt-4 block">
              <span className="mb-1.5 block text-body">Notes (optional)</span>
              <textarea id="job-notes" value={form.notes} onChange={touch(form.setNotes)} maxLength={2000} rows={4} className="w-full rounded-2xl border border-line bg-surface px-4 py-3 text-base text-ink outline-none focus:border-2 focus:border-ink" />
            </label>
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
