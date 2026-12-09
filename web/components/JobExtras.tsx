"use client";

import { useRef, useState, type FormEvent, type ReactNode } from "react";
import { MAX_EVENT_NOTES } from "../lib/jobs.mjs";
import { DeleteRow } from "./FieldGroup";
import type { Job, JobEvent } from "./JobsData";
import { ConfirmDialog, OverlayPanel } from "./OverlayPanel";

/** JG and JH: a job's dated history, recruiter contacts and messages. All of it is stored on the job and changed
 *  through PATCH /api/jobs/[id] ops; nothing here is invented, and history starts only when something is recorded. */

const INPUT = "h-[52px] w-full rounded-2xl border border-line bg-surface px-4 text-base text-ink outline-none focus:border-2 focus:border-ink";
const AREA = "w-full rounded-2xl border border-line bg-surface px-4 py-3 text-base text-ink outline-none focus:border-2 focus:border-ink";
const PILL = "inline-flex min-h-11 items-center rounded-full border px-4 text-body font-medium";
const ADD = "inline-flex min-h-11 shrink-0 items-center px-1 text-body font-medium text-accent";
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

const pad = (value: number) => String(value).padStart(2, "0");
const localDay = (at: Date) => `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())}`;
export const todayLocal = () => localDay(new Date());
export function dayLabel(day: string) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day);
  return match ? `${MONTHS[Number(match[2]) - 1] || match[2]} ${Number(match[3])}, ${match[1]}` : day;
}
/** The day an event belongs to: the date Joe gave, or the local day the server recorded it. */
function eventDay(event: JobEvent) {
  if (event.date) return event.date;
  const at = new Date(event.at);
  return Number.isNaN(at.getTime()) ? String(event.at).slice(0, 10) : localDay(at);
}
export function sortedEvents(events: JobEvent[] | undefined) {
  return (Array.isArray(events) ? events : []).slice().sort((a, b) => eventDay(b).localeCompare(eventDay(a)) || String(b.at).localeCompare(String(a.at)));
}

export type Sheet = { kind: "event" } | { kind: "notes"; id: string } | { kind: "contact"; id: string } | { kind: "message"; id: string } | null;
type Pending = { kind: "event" | "contact" | "message"; id: string } | null;

/** The sheet state and the one request all three kinds share. */
export function useExtras(job: Job | null, replaceJob: (job: Job) => void) {
  const [sheet, setSheet] = useState<Sheet>(null);
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const [pending, setPending] = useState<Pending>(null);
  const [deleteError, setDeleteError] = useState("");
  const busy = useRef(false);

  async function send(body: Record<string, unknown>): Promise<boolean> {
    if (!job || busy.current) return false;
    const deleting = String(body.op).startsWith("delete");
    busy.current = true;
    setSaving(true);
    try {
      const response = await fetch(`/api/jobs/${job.id}`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
      const next = (await response.json().catch(() => null)) as (Job & { detail?: string }) | null;
      if (!response.ok || !next || !next.id) {
        const detail = next?.detail || "Couldn’t save. Nothing was changed.";
        if (deleting) setDeleteError(detail);
        else setError(detail);
        return false;
      }
      replaceJob(next);
      return true;
    } catch {
      const detail = "Couldn’t save. Nothing was changed.";
      if (deleting) setDeleteError(detail);
      else setError(detail);
      return false;
    } finally {
      busy.current = false;
      setSaving(false);
    }
  }

  return {
    sheet,
    open: (next: Sheet) => {
      setError("");
      setSheet(next);
    },
    close: () => {
      setSheet(null);
      setError("");
      setPending(null);
      setDeleteError("");
    },
    error,
    setError,
    saving,
    send,
    pending,
    ask: (next: Pending) => {
      setDeleteError("");
      setPending(next);
    },
    cancelAsk: () => {
      setPending(null);
      setDeleteError("");
    },
    deleteError,
  };
}
export type Extras = ReturnType<typeof useExtras>;

function SectionHead({ id, title, onAdd, addLabel, fact }: { id: string; title: string; onAdd: () => void; addLabel: string; fact: string }) {
  return (
    <div className="flex items-center justify-between gap-3">
      <h2 id={id} className="text-body font-medium text-ink">
        {title}
      </h2>
      <button type="button" data-add={fact} onClick={onAdd} className={ADD}>
        {addLabel}
      </button>
    </div>
  );
}

export function JobHistory({ job, extras }: { job: Job; extras: Extras }) {
  const events = sortedEvents(job.events);
  return (
    <section data-fact="history" data-history={events.length ? "some" : "none"} aria-labelledby="job-history" className="card mt-3 p-4">
      <SectionHead id="job-history" title="History" fact="event" addLabel="Add event" onAdd={() => extras.open({ kind: "event" })} />
      {events.length ? (
        <ol className="mt-1 divide-y divide-line">
          {events.map((event) => (
            <li key={event.id} data-event={event.kind} className="flex min-w-0 items-start justify-between gap-3 py-3">
              <div className="min-w-0">
                <p className="text-ui-14 text-muted">{dayLabel(eventDay(event))}</p>
                <p className="text-body text-ink [overflow-wrap:anywhere]">{event.text}</p>
                {event.notes ? (
                  <p data-event-notes-text="" className="mt-1 line-clamp-4 whitespace-pre-wrap text-ui-14 text-muted [overflow-wrap:anywhere]">
                    {event.notes}
                  </p>
                ) : null}
              </div>
              {event.kind === "manual" || event.kind === "stage" ? (
                <button type="button" data-event-notes={event.id} onClick={() => extras.open({ kind: "notes", id: event.id })} className="inline-flex min-h-11 shrink-0 items-center px-1 text-ui-14 font-medium text-accent">
                  {event.notes ? "Edit notes" : "Notes"}
                </button>
              ) : null}
              {event.kind === "manual" ? (
                <button type="button" data-delete-event={event.id} onClick={() => extras.ask({ kind: "event", id: event.id })} className="inline-flex min-h-11 shrink-0 items-center px-1 text-ui-14 text-muted">
                  Delete
                </button>
              ) : null}
            </li>
          ))}
        </ol>
      ) : (
        <p data-history-empty="" className="mt-2 text-body text-muted">
          History starts here
        </p>
      )}
    </section>
  );
}

export function JobContacts({ job, extras }: { job: Job; extras: Extras }) {
  const contacts = Array.isArray(job.contacts) ? job.contacts : [];
  return (
    <section data-fact="contacts" aria-labelledby="job-contacts" className="card mt-3 p-4">
      <SectionHead id="job-contacts" title="Contacts" fact="contact" addLabel="Add contact" onAdd={() => extras.open({ kind: "contact", id: "" })} />
      {contacts.length ? (
        <ul className="mt-1 divide-y divide-line">
          {contacts.map((contact) => (
            <li key={contact.id}>
              <button type="button" data-contact={contact.id} onClick={() => extras.open({ kind: "contact", id: contact.id })} className="block min-h-12 w-full min-w-0 py-3 text-left">
                <span className="block text-body font-medium text-ink [overflow-wrap:anywhere]">{contact.name}</span>
                {[contact.role, contact.email, contact.phone].filter(Boolean).map((line) => (
                  <span key={line} className="block text-ui-14 text-muted [overflow-wrap:anywhere]">
                    {line}
                  </span>
                ))}
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <p className="mt-2 text-body text-muted">No contacts yet</p>
      )}
    </section>
  );
}

export function JobMessages({ job, extras }: { job: Job; extras: Extras }) {
  const messages = Array.isArray(job.messages) ? job.messages : [];
  const contacts = Array.isArray(job.contacts) ? job.contacts : [];
  return (
    <section data-fact="messages" aria-labelledby="job-messages" className="card mt-3 p-4">
      <SectionHead id="job-messages" title="Messages" fact="message" addLabel="Add message" onAdd={() => extras.open({ kind: "message", id: "" })} />
      {messages.length ? (
        <ul className="mt-1 divide-y divide-line">
          {messages.map((message) => {
            const who = contacts.find((contact) => contact.id === message.contactId)?.name;
            return (
              <li key={message.id}>
                <button type="button" data-message={message.id} onClick={() => extras.open({ kind: "message", id: message.id })} className="block min-h-12 w-full min-w-0 py-3 text-left">
                  <span className="block text-ui-14 text-muted">
                    {dayLabel(message.date)} · {message.direction === "in" ? (who ? `From ${who}` : "Received") : who ? `To ${who}` : "Sent"}
                  </span>
                  <span className="mt-0.5 line-clamp-3 block whitespace-pre-wrap text-body text-ink [overflow-wrap:anywhere]">{message.text}</span>
                </button>
              </li>
            );
          })}
        </ul>
      ) : (
        <p className="mt-2 text-body text-muted">No messages yet</p>
      )}
    </section>
  );
}

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <label className="mb-4 block">
      <span className="mb-1.5 block text-body">{label}</span>
      {children}
    </label>
  );
}

/** The sheet for adding an event, or adding or editing a contact or a message. Mount it with key per sheet so its fields start fresh. */
export function ExtraSheet({ job, extras, wide }: { job: Job; extras: Extras; wide: boolean }) {
  const sheet = extras.sheet;
  const contacts = Array.isArray(job.contacts) ? job.contacts : [];
  const contact = sheet?.kind === "contact" ? contacts.find((item) => item.id === sheet.id) : undefined;
  const message = sheet?.kind === "message" ? (job.messages || []).find((item) => item.id === sheet.id) : undefined;
  const [date, setDate] = useState(message?.date || todayLocal());
  const [note, setNote] = useState("");
  const [name, setName] = useState(contact?.name || "");
  const [role, setRole] = useState(contact?.role || "");
  const [email, setEmail] = useState(contact?.email || "");
  const [phone, setPhone] = useState(contact?.phone || "");
  const [contactNote, setContactNote] = useState(contact?.note || "");
  const [direction, setDirection] = useState(message?.direction || "in");
  const [contactId, setContactId] = useState(message?.contactId || "");
  const [text, setText] = useState(message?.text || "");
  const noted = sheet?.kind === "notes" ? (job.events || []).find((item) => item.id === sheet.id) : undefined;
  const [notes, setNotes] = useState(noted?.notes || "");
  if (!sheet) return null;

  const touch = (set: (value: string) => void) => (event: { target: { value: string } }) => {
    set(event.target.value);
    extras.setError("");
  };
  const title = sheet.kind === "notes" ? "Interview notes" : sheet.kind === "event" ? "Add event" : sheet.kind === "contact" ? (contact ? "Edit contact" : "Add contact") : message ? "Edit message" : "Add message";
  const canSave = !extras.saving && (sheet.kind === "notes" ? Boolean(noted) && notes.trim() !== (noted?.notes || "") : sheet.kind === "event" ? note.trim() !== "" : sheet.kind === "contact" ? name.trim() !== "" : text.trim() !== "");

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!canSave) return;
    let body: Record<string, unknown>;
    if (sheet?.kind === "notes") body = { op: "editEventNotes", eventId: sheet.id, notes };
    else if (sheet?.kind === "event") body = { op: "addEvent", date, note };
    else if (sheet?.kind === "contact") body = { op: contact ? "editContact" : "addContact", contactId: contact?.id, name, role, email, phone, note: contactNote };
    else body = { op: message ? "editMessage" : "addMessage", messageId: message?.id, date, direction, contactId, text };
    if (await extras.send(body)) extras.close();
  }

  const asking = Boolean(extras.pending && extras.pending.kind === sheet.kind);
  return (
    <OverlayPanel
      wide={wide}
      title={title}
      onClose={extras.close}
      form
      confirming={asking}
      slim
      sheet
      action={
        <button type="submit" form="job-extra-form" disabled={!canSave} className="inline-flex h-11 min-w-11 items-center justify-center bg-transparent p-0 disabled:opacity-50">
          <span className="inline-flex h-8 items-center justify-center rounded-xl bg-brand px-3.5 text-body font-medium text-on-brand">{extras.saving ? "Saving…" : "Save"}</span>
        </button>
      }
    >
      <div className="px-5 py-4" data-extra-sheet={sheet.kind}>
        <form id="job-extra-form" onSubmit={(event) => void submit(event)} noValidate>
          {sheet.kind === "event" ? (
            <>
              <Field label="Date">
                <input id="extra-date" type="date" value={date} max={todayLocal()} onChange={touch(setDate)} className={INPUT} />
              </Field>
              <Field label="What happened (140 characters or fewer)">
                <input id="extra-note" data-autofocus="" value={note} onChange={touch(setNote)} maxLength={140} autoComplete="off" placeholder="Phone screen" className={INPUT} />
              </Field>
            </>
          ) : null}
          {sheet.kind === "notes" ? (
            <>
              <p className="mb-3 text-body text-muted [overflow-wrap:anywhere]">{noted ? noted.text : ""}</p>
              <Field label="Notes">
                <textarea
                  id="extra-event-notes"
                  data-autofocus=""
                  value={notes}
                  onChange={touch(setNotes)}
                  maxLength={MAX_EVENT_NOTES}
                  rows={10}
                  placeholder={"Prep\nQuestions to ask\nFeedback\nNext steps"}
                  className={AREA}
                />
              </Field>
            </>
          ) : null}
          {sheet.kind === "contact" ? (
            <>
              <Field label="Name">
                <input id="extra-name" data-autofocus="" value={name} onChange={touch(setName)} maxLength={80} autoComplete="off" className={INPUT} />
              </Field>
              <Field label="Role (optional)">
                <input id="extra-role" value={role} onChange={touch(setRole)} maxLength={80} autoComplete="off" className={INPUT} />
              </Field>
              <Field label="Email (optional)">
                <input id="extra-email" type="email" inputMode="email" value={email} onChange={touch(setEmail)} maxLength={120} autoComplete="off" className={INPUT} />
              </Field>
              <Field label="Phone (optional)">
                <input id="extra-phone" type="tel" inputMode="tel" value={phone} onChange={touch(setPhone)} maxLength={40} autoComplete="off" className={INPUT} />
              </Field>
              <Field label="Note (optional)">
                <textarea id="extra-contact-note" value={contactNote} onChange={touch(setContactNote)} maxLength={500} rows={3} className={AREA} />
              </Field>
            </>
          ) : null}
          {sheet.kind === "message" ? (
            <>
              <Field label="Date">
                <input id="extra-date" type="date" value={date} max={todayLocal()} onChange={touch(setDate)} className={INPUT} />
              </Field>
              <p className="mb-2 text-body">Direction</p>
              <div className="mb-4 flex flex-wrap gap-2" data-field="direction">
                {[
                  { id: "in", name: "Received" },
                  { id: "out", name: "Sent" },
                ].map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    data-value={item.id}
                    aria-pressed={direction === item.id}
                    onClick={() => {
                      setDirection(item.id);
                      extras.setError("");
                    }}
                    className={`${PILL} ${direction === item.id ? "border-ink bg-ink text-page" : "border-line text-muted"}`}
                  >
                    {item.name}
                  </button>
                ))}
              </div>
              <Field label="Contact (optional)">
                <select id="extra-contact" value={contactId} onChange={touch(setContactId)} className={INPUT}>
                  <option value="">No contact</option>
                  {contacts.map((item) => (
                    <option key={item.id} value={item.id}>
                      {item.name}
                    </option>
                  ))}
                </select>
              </Field>
              <Field label="Message">
                <textarea id="extra-text" data-autofocus="" value={text} onChange={touch(setText)} maxLength={2000} rows={6} className={AREA} />
              </Field>
            </>
          ) : null}
          {extras.error ? (
            <p role="alert" data-extra-error="" className="mt-3 text-body text-warn">
              {extras.error}
            </p>
          ) : null}
        </form>
        {contact || message ? <DeleteRow disabled={extras.saving} onClick={() => extras.ask(contact ? { kind: "contact", id: contact.id } : { kind: "message", id: message!.id })} /> : null}
      </div>
    </OverlayPanel>
  );
}

/** The confirm dialog for deleting an event, a contact or a message. Cancel changes nothing. */
export function ExtraConfirm({ extras, job }: { extras: Extras; job?: Job | null }) {
  const pending = extras.pending;
  if (!pending) return null;
  const copy = {
    event: { title: "Delete this event?", detail: "It is removed from the history for good.", op: "deleteEvent", key: "eventId" },
    contact: { title: "Delete this contact?", detail: "Their messages stay, without a name.", op: "deleteContact", key: "contactId" },
    message: { title: "Delete this message?", detail: "It is removed for good. The history keeps its line.", op: "deleteMessage", key: "messageId" },
  }[pending.kind];
  const lost = pending.kind === "event" && (job?.events || []).some((item) => item.id === pending.id && item.notes);
  if (lost) copy.detail = "It is removed from the history for good, and its notes go with it.";
  return (
    <ConfirmDialog
      title={copy.title}
      detail={copy.detail}
      error={extras.deleteError}
      confirmDisabled={extras.saving}
      onCancel={extras.cancelAsk}
      onConfirm={() => {
        void extras.send({ op: copy.op, [copy.key]: pending.id }).then((done) => {
          if (done) extras.close();
        });
      }}
    />
  );
}
