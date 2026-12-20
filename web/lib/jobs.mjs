/**
 * JC and JD: jobs Joe tracks by hand. One small document per job, the same on every store:
 * { id, company, title, location, link, notes, stage, outcome, createdAt, updatedAt } plus the JE detail fields,
 * all optional: description, pay, arrangement, fit, questions and blockers (a short list). An empty value means
 * "not added"; nothing is invented. They live in the same JSON document, so no store needs a migration.
 * The stage is where it is in the pipeline; the outcome is how it ended, and null while it is still open.
 * TD: `interviewAt` is the next scheduled interview, a Detroit date with an optional wall-clock time
 * ("2026-12-19" or "2026-12-19T10:00"). It is left off the document when there is none. Like the fields above it
 * lives in the job's JSON document (jobs_docs.body on libSQL), so no store needs a migration.
 *
 * The functions here take the saved list and return the next one, like income.mjs, so memory, Upstash and
 * libSQL share one set of rules. A failed or invalid write returns the list unchanged.
 */

import { detroitCalendarDate } from "./detroit-date.mjs";
import { interviewParts, interviewWhen } from "./today.mjs";

export const JOB_STAGES = ["saved", "applied", "interviewing", "offer"];
export const JOB_OUTCOMES = ["accepted", "declined", "rejected", "withdrawn"];

export const JOB_ARRANGEMENTS = ["remote", "hybrid", "onsite"];
export const JOB_FITS = ["strong", "good", "weak"];
export const MAX_BLOCKERS = 10;
export const MAX_EVENTS = 200;
export const MAX_CONTACTS = 30;
export const MAX_MESSAGES = 200;
export const MAX_EVENT_NOTES = 4000;
// IA: interview notes live on the events Joe adds himself ("Phone screen") and on stage changes (the "Interviewing" line).
const NOTE_KINDS = ["manual", "stage"];

export const REVIEW_STATUSES = ["new", "interested", "pass", "save"];
export const MAX_FOUND_PER_POST = 50;
const FOUND_FIELDS = new Set(["company", "title", "location", "link", "description", "pay", "arrangement", "fit", "notes"]);
const REVIEW_LABEL = { new: "Back to review", interested: "Marked interested", pass: "Passed", save: "Saved for later" };

const JOB_ID = /^job-[A-Za-z0-9._:-]{1,70}$/;
const NOT_HERE = { detail: "That job is not here." };

function fail(detail, field) {
  return { ok: false, detail, field };
}

function text(source, fallback, key) {
  const value = source[key] != null ? source[key] : fallback[key];
  return value == null ? "" : String(value).trim();
}

/** An enum field: a string or nothing. Anything that is not a string is refused by the caller's list check. */
function choice(source, fallback, key) {
  const value = source[key] !== undefined ? source[key] : fallback[key];
  if (value == null) return "";
  return typeof value === "string" ? value.trim() : "\u0000invalid";
}

/**
 * TD: a scheduled interview. Empty (or null) clears it. Otherwise a real Detroit date, YYYY-MM-DD, with an optional
 * wall-clock time, THH:MM from 00:00 to 23:59, between the years 2000 and 2099. No seconds and no offset: the
 * time is what the invite says in Detroit.
 */
export function readInterviewAt(value) {
  if (value == null) return { ok: true, value: "" };
  if (typeof value !== "string") return fail("Enter the interview date as YYYY-MM-DD, with an optional time as HH:MM.", "interviewAt");
  const clean = value.trim();
  if (!clean) return { ok: true, value: "" };
  const parts = interviewParts(clean);
  if (!parts) return fail("Enter the interview date as YYYY-MM-DD, with an optional time as HH:MM.", "interviewAt");
  const year = Number(parts.date.slice(0, 4));
  if (year < 2000 || year > 2099) return fail("Enter a real interview date.", "interviewAt");
  return { ok: true, value: clean };
}

function readJob(body, fallback = {}) {
  const source = body && typeof body === "object" && !Array.isArray(body) ? body : {};
  const company = text(source, fallback, "company");
  if (!company || company.length > 80) return fail("Enter the company.", "company");
  const title = text(source, fallback, "title");
  if (!title || title.length > 120) return fail("Enter the job title.", "title");
  const location = text(source, fallback, "location");
  if (location.length > 80) return fail("Location is too long.", "location");
  const link = text(source, fallback, "link");
  if (link) {
    let url = null;
    try {
      url = new URL(link);
    } catch {
      url = null;
    }
    if (!url || (url.protocol !== "https:" && url.protocol !== "http:") || link.length > 500) return fail("Enter a web link that starts with http or https.", "link");
  }
  const notes = text(source, fallback, "notes");
  if (notes.length > 2000) return fail("Notes are too long.", "notes");
  const description = text(source, fallback, "description");
  if (description.length > 4000) return fail("The description is too long.", "description");
  const pay = text(source, fallback, "pay");
  if (pay.length > 80) return fail("Pay is too long.", "pay");
  const questions = text(source, fallback, "questions");
  if (questions.length > 2000) return fail("Questions are too long.", "questions");
  const arrangement = choice(source, fallback, "arrangement");
  if (arrangement !== "" && !JOB_ARRANGEMENTS.includes(arrangement)) return fail("Choose remote, hybrid or onsite.", "arrangement");
  const fit = choice(source, fallback, "fit");
  if (fit !== "" && !JOB_FITS.includes(fit)) return fail("Choose strong, good or weak.", "fit");
  const rawBlockers = source.blockers !== undefined ? source.blockers : fallback.blockers != null ? fallback.blockers : [];
  if (!Array.isArray(rawBlockers)) return fail("Blockers must be a list.", "blockers");
  const blockers = [];
  for (const entry of rawBlockers) {
    if (typeof entry !== "string") return fail("Each blocker must be text.", "blockers");
    const clean = entry.trim();
    if (clean.length > 120) return fail("A blocker is too long.", "blockers");
    if (clean) blockers.push(clean);
  }
  if (blockers.length > MAX_BLOCKERS) return fail("Keep it to 10 blockers.", "blockers");
  const stage = source.stage != null ? source.stage : fallback.stage != null ? fallback.stage : "saved";
  if (!JOB_STAGES.includes(stage)) return fail("Choose a stage.", "stage");
  const outcome = source.outcome !== undefined ? source.outcome : fallback.outcome != null ? fallback.outcome : null;
  const cleanOutcome = outcome === "" ? null : outcome;
  if (cleanOutcome !== null && !JOB_OUTCOMES.includes(cleanOutcome)) return fail("Choose an outcome.", "outcome");
  const interview = readInterviewAt(source.interviewAt !== undefined ? source.interviewAt : fallback.interviewAt);
  if (!interview.ok) return interview;
  const draft = { company, title, location, link, notes, stage, outcome: cleanOutcome, description, pay, arrangement, fit, questions, blockers };
  if (interview.value) draft.interviewAt = interview.value;
  return { ok: true, draft };
}

// JG and JH: history, contacts and messages live on the job doc. They are changed only through PATCH ops
// ({ op: "addEvent", ... }), never by the full-job edit, so an edit can not wipe them.
const STAGE_LABEL = { saved: "Saved", applied: "Applied", interviewing: "Interviewing", offer: "Offer" };
const OUTCOME_LABEL = { accepted: "Accepted", declined: "Declined", rejected: "Rejected", withdrawn: "Withdrawn" };
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const PHONE = /^[0-9+().\-#x\s]*$/;
const DAY = /^\d{4}-\d{2}-\d{2}$/;

const newId = (prefix, now) => `${prefix}-${now}-${globalThis.crypto.randomUUID().slice(0, 6)}`;
const dayOf = (event) => event.date || String(event.at).slice(0, 10);

/** Newest first: by day, then by when it was recorded. */
function newestEvents(events) {
  return events.slice().sort((a, b) => dayOf(b).localeCompare(dayOf(a)) || String(b.at).localeCompare(String(a.at)));
}

function withEvents(job, additions, now) {
  const list = Array.isArray(job.events) ? job.events : [];
  const at = new Date(now).toISOString();
  const made = additions.map((add, i) => ({ id: newId("ev", now + i), at, ...add }));
  return newestEvents([...list, ...made]).slice(0, MAX_EVENTS);
}

/** Recorded events for what a save changed: nothing when nothing changed. */
function changeEvents(before, after) {
  const out = [];
  if (before.stage !== after.stage) out.push({ kind: "stage", text: `Stage: ${STAGE_LABEL[before.stage] || before.stage} \u2192 ${STAGE_LABEL[after.stage] || after.stage}` });
  if ((before.outcome || null) !== (after.outcome || null)) {
    out.push({ kind: "outcome", text: `Outcome: ${before.outcome ? OUTCOME_LABEL[before.outcome] : "Open"} \u2192 ${after.outcome ? OUTCOME_LABEL[after.outcome] : "Open"}` });
  }
  if ((before.interviewAt || "") !== (after.interviewAt || "")) {
    out.push({ kind: "interview", text: after.interviewAt ? `Interview: ${interviewWhen(after.interviewAt)}` : "Interview cleared" });
  }
  return out;
}

function readDay(value, field, now) {
  if (typeof value !== "string" || !DAY.test(value.trim())) return fail("Enter a date as YYYY-MM-DD.", field);
  const day = value.trim();
  const parsed = new Date(`${day}T00:00:00Z`);
  if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== day) return fail("Enter a real date.", field);
  if (day > new Date(now).toISOString().slice(0, 10)) return fail("The date can not be in the future.", field);
  return { ok: true, day };
}

/** A snooze date: a real YYYY-MM-DD after today in America/Detroit, within a year. */
function readFutureDay(value, field, now) {
  if (typeof value !== "string" || !DAY.test(value.trim())) return fail("Enter a date as YYYY-MM-DD.", field);
  const day = value.trim();
  const parsed = new Date(`${day}T00:00:00Z`);
  if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== day) return fail("Enter a real date.", field);
  const today = detroitCalendarDate(now);
  if (day <= today) return fail("Pick a day after today.", field);
  if (parsed.getTime() - new Date(`${today}T00:00:00Z`).getTime() > 366 * 86400000) return fail("Pick a day within a year.", field);
  return { ok: true, day };
}

function readLine(value, field, label, max, required) {
  if (value != null && typeof value !== "string") return fail(`${label} must be text.`, field);
  const clean = (value || "").trim();
  if (required && !clean) return fail(`Enter ${label.toLowerCase()}.`, field);
  if (clean.length > max) return fail(`${label} is too long.`, field);
  return { ok: true, value: clean };
}

function readContact(body) {
  const name = readLine(body.name, "name", "A name", 80, true);
  if (!name.ok) return name;
  const role = readLine(body.role, "role", "Role", 80, false);
  if (!role.ok) return role;
  const email = readLine(body.email, "email", "Email", 120, false);
  if (!email.ok) return email;
  if (email.value && !EMAIL.test(email.value)) return fail("Enter a valid email address.", "email");
  const phone = readLine(body.phone, "phone", "Phone", 40, false);
  if (!phone.ok) return phone;
  if (!PHONE.test(phone.value)) return fail("Enter a valid phone number.", "phone");
  const note = readLine(body.note, "note", "Note", 500, false);
  if (!note.ok) return note;
  return { ok: true, value: { name: name.value, role: role.value, email: email.value, phone: phone.value, note: note.value } };
}

function readMessage(body, contacts, now) {
  const day = readDay(body.date, "date", now);
  if (!day.ok) return day;
  if (body.direction !== "in" && body.direction !== "out") return fail("Choose in or out.", "direction");
  const contactId = body.contactId == null ? "" : body.contactId;
  if (typeof contactId !== "string" || (contactId && !contacts.some((c) => c.id === contactId))) return fail("Choose a contact on this job.", "contactId");
  const text = readLine(body.text, "text", "The message", 2000, true);
  if (!text.ok) return text;
  return { ok: true, value: { date: day.day, direction: body.direction, contactId, text: text.value } };
}

const byMessageDate = (list) => list.slice().sort((a, b) => b.date.localeCompare(a.date) || String(b.at).localeCompare(String(a.at)));

/** One history, contacts or messages change. Returns the next job, or a failure naming the field. */
function applyOp(job, body, now) {
  const op = body.op;
  const events = Array.isArray(job.events) ? job.events : [];
  const contacts = Array.isArray(job.contacts) ? job.contacts : [];
  const messages = Array.isArray(job.messages) ? job.messages : [];
  const find = (list, key, label) => {
    const id = body[key];
    if (typeof id !== "string" || !list.some((item) => item.id === id)) return fail(`That ${label} is not here.`, key);
    return { ok: true, id };
  };
  if (op === "addEvent") {
    const day = readDay(body.date, "date", now);
    if (!day.ok) return day;
    const note = readLine(body.note, "note", "The note", 140, true);
    if (!note.ok) return note;
    return { ok: true, job: { ...job, events: withEvents(job, [{ kind: "manual", date: day.day, text: note.value }], now) } };
  }
  if (op === "editEventNotes") {
    const found = find(events, "eventId", "event");
    if (!found.ok) return found;
    if (!NOTE_KINDS.includes(events.find((item) => item.id === found.id).kind)) return fail("Notes can only be kept on events you added and stage changes.", "eventId");
    if (typeof body.notes !== "string") return fail("The notes must be text.", "notes");
    const notes = body.notes.trim();
    if (notes.length > MAX_EVENT_NOTES) return fail(`Notes are too long. Keep them to ${MAX_EVENT_NOTES} characters or fewer.`, "notes");
    // Same notes as stored: nothing to save, so no write and no updatedAt bump.
    if (notes === (events.find((item) => item.id === found.id).notes || "")) return { ok: true, job, unchanged: true };
    // Empty clears the notes; the key is dropped so an event with no notes looks the same as an old one.
    const next = events.map((item) => {
      if (item.id !== found.id) return item;
      const { notes: _old, ...rest } = item;
      return notes ? { ...rest, notes } : rest;
    });
    return { ok: true, job: { ...job, events: next } };
  }
  if (op === "deleteEvent") {
    const found = find(events, "eventId", "event");
    if (!found.ok) return found;
    if (events.find((item) => item.id === found.id).kind !== "manual") return fail("Only events you added can be deleted.", "eventId");
    return { ok: true, job: { ...job, events: events.filter((item) => item.id !== found.id) } };
  }
  if (op === "addContact" || op === "editContact") {
    const read = readContact(body);
    if (!read.ok) return read;
    if (op === "addContact") {
      if (contacts.length >= MAX_CONTACTS) return fail("Keep it to 30 contacts.", "name");
      return { ok: true, job: { ...job, contacts: [...contacts, { id: newId("ct", now), ...read.value }] } };
    }
    const found = find(contacts, "contactId", "contact");
    if (!found.ok) return found;
    return { ok: true, job: { ...job, contacts: contacts.map((item) => (item.id === found.id ? { ...item, ...read.value } : item)) } };
  }
  if (op === "deleteContact") {
    const found = find(contacts, "contactId", "contact");
    if (!found.ok) return found;
    return { ok: true, job: { ...job, contacts: contacts.filter((item) => item.id !== found.id), messages: messages.map((item) => (item.contactId === found.id ? { ...item, contactId: "" } : item)) } };
  }
  if (op === "addMessage" || op === "editMessage") {
    const read = readMessage(body, contacts, now);
    if (!read.ok) return read;
    if (op === "editMessage") {
      const found = find(messages, "messageId", "message");
      if (!found.ok) return found;
      return { ok: true, job: { ...job, messages: byMessageDate(messages.map((item) => (item.id === found.id ? { ...item, ...read.value } : item))) } };
    }
    const contact = contacts.find((item) => item.id === read.value.contactId);
    const who = contact ? contact.name : "";
    const text = read.value.direction === "in" ? (who ? `Message from ${who}` : "Message received") : who ? `Message to ${who}` : "Message sent";
    const message = { id: newId("ms", now), ...read.value, at: new Date(now).toISOString() };
    return {
      ok: true,
      job: { ...job, messages: byMessageDate([...messages, message]).slice(0, MAX_MESSAGES), events: withEvents(job, [{ kind: "message", date: read.value.date, text }], now) },
    };
  }
  if (op === "deleteMessage") {
    const found = find(messages, "messageId", "message");
    if (!found.ok) return found;
    return { ok: true, job: { ...job, messages: messages.filter((item) => item.id !== found.id) } };
  }
  // JB: Joe's decision on a found role or a blocked job. It only records a note on the job; nothing is sent or applied.
  if (op === "review") {
    if (!REVIEW_STATUSES.includes(body.status)) return fail("Choose interested, pass or save.", "status");
    const { snoozeUntil, ...rest } = job;
    return { ok: true, job: { ...rest, review: body.status, events: withEvents(job, [{ kind: "review", text: REVIEW_LABEL[body.status] }], now) } };
  }
  if (op === "snooze") {
    if (body.until == null || body.until === "") {
      const { snoozeUntil, ...rest } = job;
      return { ok: true, job: rest };
    }
    const until = readFutureDay(body.until, "until", now);
    if (!until.ok) return until;
    return { ok: true, job: { ...job, snoozeUntil: until.day, events: withEvents(job, [{ kind: "review", text: `Snoozed until ${until.day}` }], now) } };
  }
  return fail("Unknown change.", "op");
}

/** The list as the screen reads it: newest first. */
export function jobsSnapshot(list) {
  const items = Array.isArray(list) ? list : [];
  const jobs = items.slice().sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0) || String(a.id).localeCompare(String(b.id)));
  return { jobs, stages: JOB_STAGES, outcomes: JOB_OUTCOMES };
}

export function createJob(list, body, now = Date.now(), suffix = globalThis.crypto.randomUUID().slice(0, 8)) {
  const current = Array.isArray(list) ? list : [];
  const parsed = readJob(body);
  if (!parsed.ok) return { status: 400, body: { detail: parsed.detail, field: parsed.field }, jobs: current };
  const item = { id: `job-${now}-${suffix}`, ...parsed.draft, createdAt: now, updatedAt: now };
  item.events = [{ id: `ev-${now}-${suffix}`, at: new Date(now).toISOString(), kind: "created", text: "Added" }];
  return { status: 201, body: item, jobs: [...current, item], job: item };
}

export function patchJob(list, id, body, now = Date.now()) {
  const current = Array.isArray(list) ? list : [];
  const index = JOB_ID.test(String(id || "")) ? current.findIndex((item) => item.id === id) : -1;
  if (index < 0) return { status: 404, body: NOT_HERE, jobs: current };
  if (body && typeof body === "object" && !Array.isArray(body) && body.op !== undefined) {
    const applied = applyOp(current[index], body, now);
    if (!applied.ok) return { status: 400, body: { detail: applied.detail, field: applied.field }, jobs: current };
    if (applied.unchanged) return { status: 200, body: current[index], jobs: current, unchanged: true };
    const done = { ...applied.job, updatedAt: now };
    const list = current.slice();
    list[index] = done;
    return { status: 200, body: done, jobs: list, job: done };
  }
  const parsed = readJob(body, current[index]);
  if (!parsed.ok) return { status: 400, body: { detail: parsed.detail, field: parsed.field }, jobs: current };
  let next = { ...current[index], ...parsed.draft, updatedAt: now };
  if (!parsed.draft.interviewAt) delete next.interviewAt;
  const changes = changeEvents(current[index], next);
  if (changes.length) next = { ...next, events: withEvents(next, changes, now) };
  const copy = current.slice();
  copy[index] = next;
  return { status: 200, body: next, jobs: copy, job: next };
}

export function deleteJob(list, id) {
  const current = Array.isArray(list) ? list : [];
  if (!JOB_ID.test(String(id || "")) || !current.some((item) => item.id === id)) return { status: 404, body: NOT_HERE, jobs: current };
  return { status: 200, body: { deleted: true, id }, jobs: current.filter((item) => item.id !== id) };
}

/**
 * JF: the jobs a search and the filters leave. Every word typed must appear in the company or the title
 * (any case); stage and outcome are exact. outcome "open" means no outcome yet. Empty values filter nothing.
 */
export function filterJobs(list, { query = "", stage = "", outcome = "" } = {}) {
  const items = Array.isArray(list) ? list : [];
  const words = String(query || "").toLowerCase().split(/\s+/).filter(Boolean);
  return items.filter((job) => {
    if (stage && job.stage !== stage) return false;
    if (outcome === "open" ? job.outcome : outcome && job.outcome !== outcome) return false;
    const haystack = `${job.company || ""} ${job.title || ""}`.toLowerCase();
    return words.every((word) => haystack.includes(word));
  });
}

/** One count per stage, in pipeline order. */
export function countByStage(list) {
  const items = Array.isArray(list) ? list : [];
  return JOB_STAGES.map((stage) => ({ stage, count: items.filter((job) => job.stage === stage).length }));
}

/**
 * JB: roles a role-finder (for example Scout) posts. They are jobs in the same list, marked with source and a review
 * status, and they stay out of the pipeline views. Found roles must carry a listing link: it is how a repeat is recognised.
 */
export function listingKey(link) {
  try {
    const url = new URL(String(link || ""));
    return `${url.host.toLowerCase()}${url.pathname.replace(/\/+$/, "")}${url.search}`;
  } catch {
    return "";
  }
}

export function parseFoundRoles(body) {
  const bad = (field) => ({ ok: false, fields: [field] });
  if (!body || typeof body !== "object" || Array.isArray(body)) return bad("body");
  if (Object.keys(body).some((key) => key !== "roles")) return bad("body");
  if (!Array.isArray(body.roles) || body.roles.length < 1 || body.roles.length > MAX_FOUND_PER_POST) return bad("roles");
  const drafts = [];
  for (let i = 0; i < body.roles.length; i += 1) {
    const raw = body.roles[i];
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return bad(`roles[${i}]`);
    for (const key of Object.keys(raw)) if (!FOUND_FIELDS.has(key)) return bad(`roles[${i}].${key}`);
    const parsed = readJob(raw);
    if (!parsed.ok) return bad(`roles[${i}].${parsed.field}`);
    if (!parsed.draft.link) return bad(`roles[${i}].link`);
    drafts.push(parsed.draft);
  }
  return { ok: true, roles: drafts };
}

/** Adds the found roles that are new. A role whose listing is already in the list, or earlier in the same post, is a repeat. */
export function addFoundRoles(list, drafts, source, now = Date.now()) {
  const current = Array.isArray(list) ? list : [];
  const seen = new Set(current.map((job) => listingKey(job.link)).filter(Boolean));
  const added = [];
  let duplicates = 0;
  drafts.forEach((draft, i) => {
    const key = listingKey(draft.link);
    if (seen.has(key)) {
      duplicates += 1;
      return;
    }
    seen.add(key);
    added.push({
      id: `job-${now}-${i}-${globalThis.crypto.randomUUID().slice(0, 6)}`,
      ...draft,
      stage: "saved",
      outcome: null,
      source: { role: source.role, name: source.name },
      review: "new",
      createdAt: now,
      updatedAt: now,
      events: [{ id: `ev-${now}-${i}`, at: new Date(now).toISOString(), kind: "found", text: `Found by ${source.name}` }],
    });
  });
  return { jobs: [...current, ...added], added, duplicates };
}

/** Which inbox list a job sits in, or "" when it is not an inbox job. Found roles and jobs with blockers are inbox jobs. */
export function inboxBucket(job, today) {
  const blocked = Array.isArray(job.blockers) && job.blockers.length > 0;
  if (!job.source && !blocked) return "";
  if (job.snoozeUntil && job.snoozeUntil > today) return "snoozed";
  return REVIEW_STATUSES.includes(job.review) ? job.review : "new";
}

/** The jobs in the pipeline views: found roles stay in the inbox. */
export function pipelineJobs(list) {
  return (Array.isArray(list) ? list : []).filter((job) => !job.source);
}

/** The memory store used by dev, preview without Upstash, and unit tests. Starts empty. */
export function installMemoryJobs(store) {
  let jobs = [];
  store.listJobs = async () => jobsSnapshot(jobs);
  store.createJob = async (body, now = Date.now()) => {
    const result = createJob(jobs, body, now);
    jobs = result.jobs;
    return { status: result.status, body: result.body };
  };
  store.patchJob = async (id, body, now = Date.now()) => {
    const result = patchJob(jobs, id, body, now);
    jobs = result.jobs;
    return { status: result.status, body: result.body };
  };
  store.ingestRoles = async (drafts, source, now = Date.now()) => {
    const result = addFoundRoles(jobs, drafts, source, now);
    jobs = result.jobs;
    return { status: 200, body: { added: result.added.length, duplicates: result.duplicates } };
  };
  store.deleteJob = async (id) => {
    const result = deleteJob(jobs, id);
    jobs = result.jobs;
    return { status: result.status, body: result.body };
  };
  return store;
}
