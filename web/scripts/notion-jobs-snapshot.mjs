import { createHash } from "node:crypto";
import { chmod, readFile, writeFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { JOB_ARRANGEMENTS } from "../lib/jobs.mjs";

// One-time import of the Notion "Job Tracker" database into JoeHub Jobs. It reads Notion's CSV export
// (Export > Markdown & CSV) and writes a joehub-jobs-snapshot, so the existing jobs-transform, jobs-import
// and jobs-verify scripts carry it the rest of the way. It never talks to Notion, Upstash or libSQL, and it
// prints counts and a hash only.
//
// Status mapping: Applied, Interviewing and Offer become pipeline stages. Rejected is applied with outcome
// rejected. Interested goes to the Jobs inbox marked interested (or the pipeline at Saved with
// --interested pipeline). Passed goes to the inbox marked pass (or outcome withdrawn in pipeline mode).
// Fields with no place on a job (next step, contact, follow-up date, fit score, listing site) are kept as
// lines in the notes, so nothing is dropped.

const SOURCE = { role: "import", name: "Notion" };
const MONTHS = ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"];

/** RFC 4180 CSV: quoted fields may hold commas, quotes ("") and newlines. Strips a UTF-8 BOM. */
export function parseCsv(text) {
  const src = String(text).replace(/^﻿/, "");
  const rows = [];
  let row = [];
  let field = "";
  let quoted = false;
  for (let i = 0; i < src.length; i += 1) {
    const ch = src[i];
    if (quoted) {
      if (ch === '"' && src[i + 1] === '"') {
        field += '"';
        i += 1;
      } else if (ch === '"') quoted = false;
      else field += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ",") {
      row.push(field);
      field = "";
    } else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && src[i + 1] === "\n") i += 1;
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
    } else field += ch;
  }
  if (field !== "" || row.length) {
    row.push(field);
    rows.push(row);
  }
  const nonEmpty = rows.filter((r) => r.some((cell) => cell.trim() !== ""));
  if (!nonEmpty.length) return [];
  const header = nonEmpty[0].map((name) => name.trim());
  return nonEmpty.slice(1).map((cells) => Object.fromEntries(header.map((name, i) => [name, (cells[i] || "").trim()])));
}

/** A Notion date cell ("December 3, 2026", "December 3, 2026 10:00 AM", "2026/12/03" or "2026-12-03") as YYYY-MM-DD, or "". */
export function notionDay(value) {
  const text = String(value || "").trim();
  if (!text) return "";
  const first = text.split(/\s+→\s+/)[0];
  let m = /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})/.exec(first);
  if (m) return `${m[1]}-${m[2].padStart(2, "0")}-${m[3].padStart(2, "0")}`;
  m = /^([A-Za-z]+)\s+(\d{1,2}),\s*(\d{4})/.exec(first);
  if (m) {
    const month = MONTHS.indexOf(m[1].toLowerCase());
    if (month >= 0) return `${m[3]}-${String(month + 1).padStart(2, "0")}-${m[2].padStart(2, "0")}`;
  }
  throw new Error("refusing to convert: a date was not readable");
}

function fitOf(score) {
  if (score === "" || score == null) return "";
  const n = Number(score);
  if (!Number.isFinite(n)) return "";
  if (n >= 8) return "strong";
  if (n >= 7) return "good";
  return "weak";
}

function arrangementOf(value) {
  const key = String(value || "").toLowerCase().replace(/[^a-z]/g, "");
  return JOB_ARRANGEMENTS.includes(key) ? key : "";
}

function clip(value, max) {
  return value.length > max ? `${value.slice(0, max - 1)}…` : value;
}

function placement(status, interested) {
  switch (status) {
    case "Applied":
      return { stage: "applied", outcome: null };
    case "Interviewing":
      return { stage: "interviewing", outcome: null };
    case "Offer":
      return { stage: "offer", outcome: null };
    case "Rejected":
      return { stage: "applied", outcome: "rejected" };
    case "Passed":
      return interested === "inbox" ? { stage: "saved", outcome: null, review: "pass" } : { stage: "saved", outcome: "withdrawn" };
    case "Interested":
    case "":
      return interested === "inbox" ? { stage: "saved", outcome: null, review: "interested" } : { stage: "saved", outcome: null };
    default:
      throw new Error("refusing to convert: a job has a status this script does not know");
  }
}

/**
 * Turns Notion rows into job documents. `created` maps a listing link to the Notion page's created time (ISO),
 * so the original order is kept; without it, the applied date or `now` is used.
 */
export function notionRowsToJobs(rows, { now = Date.now(), interested = "inbox", created = {} } = {}) {
  if (interested !== "inbox" && interested !== "pipeline") throw new Error("refusing to convert: --interested must be inbox or pipeline");
  const ids = new Set();
  return rows.map((row, index) => {
    const title = row.Role || "";
    const company = row.Company || "";
    if (!title || !company) throw new Error(`refusing to convert: row ${index + 2} has no role or company`);
    const link = row.Link || "";
    if (link && !/^https?:\/\//i.test(link)) throw new Error(`refusing to convert: row ${index + 2} has a link that is not a web link`);
    const id = `job-notion-${createHash("sha256").update(link || `${company}\u0000${title}`).digest("hex").slice(0, 16)}`;
    if (ids.has(id)) throw new Error(`refusing to convert: row ${index + 2} repeats an earlier job`);
    ids.add(id);

    const applied = notionDay(row["Date Applied"]);
    const followUp = notionDay(row["Follow-up Date"]);
    const createdIso = link && created[link];
    const createdAt = createdIso ? Date.parse(createdIso) : applied ? Date.parse(`${applied}T12:00:00Z`) : now - index;
    if (!Number.isInteger(createdAt)) throw new Error(`refusing to convert: row ${index + 2} has no usable date`);

    const location = row.Location || "";
    const pay = row.Salary || "";
    const extra = [];
    if (location.length > 80) extra.push(`Location: ${location}`);
    if (pay.length > 80) extra.push(`Pay: ${pay}`);
    if (row["Next Step"]) extra.push(`Next step: ${row["Next Step"]}`);
    if (row.Contact) extra.push(`Contact: ${row.Contact}`);
    if (followUp) extra.push(`Follow up: ${followUp}`);
    if (row["Fit Score"]) extra.push(`Fit score: ${row["Fit Score"]}`);
    if (row.Source) extra.push(`Listing site: ${row.Source}`);
    const notes = clip([row.Notes || "", extra.join("\n")].filter(Boolean).join("\n\n"), 2000);

    const place = placement(row.Status || "", interested);
    const at = new Date(createdAt).toISOString();
    const events = [{ id: `ev-${id.slice(4)}-import`, at, kind: place.review ? "found" : "created", text: "Imported from Notion" }];
    if (applied) events.unshift({ id: `ev-${id.slice(4)}-applied`, at: `${applied}T12:00:00.000Z`, date: applied, kind: "stage", text: "Applied" });

    const job = {
      id,
      company: clip(company, 80),
      title: clip(title, 120),
      location: clip(location, 80),
      link,
      notes,
      stage: place.stage,
      outcome: place.outcome,
      description: "",
      pay: clip(pay, 80),
      arrangement: arrangementOf(row.Remote),
      fit: fitOf(row["Fit Score"]),
      questions: "",
      blockers: [],
      createdAt,
      updatedAt: createdAt,
      events,
    };
    if (place.review) Object.assign(job, { source: SOURCE, review: place.review });
    return job;
  });
}

export async function runNotionSnapshot(argv, io = {}) {
  const args = { in: "", out: "", base: "", created: "", interested: "inbox" };
  for (let i = 0; i < argv.length; i += 1) {
    const key = argv[i].replace(/^--/, "");
    if (!(key in args) || !argv[i].startsWith("--")) throw new Error(`refusing to convert: unknown argument ${argv[i]}`);
    args[key] = argv[i + 1] || "";
    i += 1;
  }
  if (!args.in || !args.out) throw new Error("refusing to convert: --in (Notion CSV) and --out are required");
  const rows = parseCsv(await readFile(args.in, "utf8"));
  const created = args.created ? JSON.parse(await readFile(args.created, "utf8")) : {};
  const jobs = notionRowsToJobs(rows, { interested: args.interested, created });
  let prefix = "";
  if (args.base) {
    // Keeps jobs already in JoeHub (from the Upstash export) so verify compares the whole list.
    const base = JSON.parse(await readFile(args.base, "utf8"));
    if (!base || base.kind !== "joehub-jobs-snapshot" || !Array.isArray(base.jobs)) throw new Error("refusing to convert: --base is not a jobs export");
    prefix = base.prefix || "";
    const have = new Set(jobs.map((job) => job.id));
    for (const job of base.jobs) if (!have.has(job.id)) jobs.push(job);
  }
  jobs.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const snapshot = { kind: "joehub-jobs-snapshot", version: 1, prefix, jobs };
  const text = `${JSON.stringify(snapshot, null, 2)}\n`;
  await writeFile(args.out, text, { mode: 0o600, flag: "w" });
  await chmod(args.out, 0o600);
  const count = (pred) => jobs.filter(pred).length;
  const lines = [
    `rows ${rows.length}`,
    `jobs ${jobs.length}`,
    `inbox ${count((job) => job.source)}`,
    `pipeline ${count((job) => !job.source)}`,
    ...["saved", "applied", "interviewing", "offer"].map((stage) => `stage ${stage} ${count((job) => !job.source && job.stage === stage)}`),
    `outcome rejected ${count((job) => job.outcome === "rejected")}`,
    `sha256 ${createHash("sha256").update(text).digest("hex")}`,
  ];
  (io.stdout || ((chunk) => process.stdout.write(chunk)))(`${lines.join("\n")}\n`);
  return { snapshot, rows: rows.length };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  runNotionSnapshot(process.argv.slice(2)).catch((error) => {
    process.stderr.write(`${error instanceof Error ? error.message : "refusing to convert"}\n`);
    process.exitCode = 1;
  });
}
