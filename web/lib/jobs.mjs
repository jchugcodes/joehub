/**
 * JC and JD: jobs Joe tracks by hand. One small document per job, the same on every store:
 * { id, company, title, location, link, notes, stage, outcome, createdAt, updatedAt } plus the JE detail fields,
 * all optional: description, pay, arrangement, fit, questions and blockers (a short list). An empty value means
 * "not added"; nothing is invented. They live in the same JSON document, so no store needs a migration.
 * The stage is where it is in the pipeline; the outcome is how it ended, and null while it is still open.
 *
 * The functions here take the saved list and return the next one, like income.mjs, so memory, Upstash and
 * libSQL share one set of rules. A failed or invalid write returns the list unchanged.
 */

export const JOB_STAGES = ["saved", "applied", "interviewing", "offer"];
export const JOB_OUTCOMES = ["accepted", "declined", "rejected", "withdrawn"];

export const JOB_ARRANGEMENTS = ["remote", "hybrid", "onsite"];
export const JOB_FITS = ["strong", "good", "weak"];
export const MAX_BLOCKERS = 10;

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
  return { ok: true, draft: { company, title, location, link, notes, stage, outcome: cleanOutcome, description, pay, arrangement, fit, questions, blockers } };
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
  return { status: 201, body: item, jobs: [...current, item], job: item };
}

export function patchJob(list, id, body, now = Date.now()) {
  const current = Array.isArray(list) ? list : [];
  const index = JOB_ID.test(String(id || "")) ? current.findIndex((item) => item.id === id) : -1;
  if (index < 0) return { status: 404, body: NOT_HERE, jobs: current };
  const parsed = readJob(body, current[index]);
  if (!parsed.ok) return { status: 400, body: { detail: parsed.detail, field: parsed.field }, jobs: current };
  const next = { ...current[index], ...parsed.draft, updatedAt: now };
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
  store.deleteJob = async (id) => {
    const result = deleteJob(jobs, id);
    jobs = result.jobs;
    return { status: result.status, body: result.body };
  };
  return store;
}
