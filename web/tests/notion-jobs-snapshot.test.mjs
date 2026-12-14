import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createClient } from "@libsql/client";
import { inboxBucket, patchJob, pipelineJobs } from "../lib/jobs.mjs";
import { migrateLibsql } from "../scripts/libsql-migrate.mjs";
import { applyJobsRows } from "../scripts/jobs-import.mjs";
import { transformJobsSnapshot } from "../scripts/jobs-transform.mjs";
import { verifyJobs } from "../scripts/jobs-verify.mjs";
import { notionDay, notionRowsToJobs, parseCsv, runNotionSnapshot } from "../scripts/notion-jobs-snapshot.mjs";

// Fictional companies only. Mirrors the columns of Notion's CSV export of a job tracker.
const CSV = [
  "﻿Role,Company,Contact,Date Applied,Fit Score,Follow-up Date,Link,Location,Next Step,Notes,Place,Remote,Salary,Source,Status",
  'Operations Analyst,Northwind Traders (example),"Pat Example, recruiter","December 3, 2026",8.5,"December 10, 2026",https://jobs.example.com/1,"Springfield, ST",Send thank-you,"Line one ""quoted""\nline two",,Hybrid,$70k,LinkedIn,Applied',
  "Data Coordinator,Contoso (example),,,7,,https://jobs.example.com/2,Remote,,,,Remote,,Indeed,Interested",
  'Support Lead,Fabrikam (example),,"November 20, 2026",6.5,,https://jobs.example.com/3,,,,,On-site,,Company Site,Rejected',
  "",
].join("\r\n");
const NOW = Date.parse("2026-12-14T12:00:00Z");

test("notion jobs: CSV parses quotes, commas, newlines and a BOM", () => {
  const rows = parseCsv(CSV);
  assert.equal(rows.length, 3);
  assert.equal(rows[0].Role, "Operations Analyst");
  assert.equal(rows[0].Contact, "Pat Example, recruiter");
  assert.equal(rows[0].Notes, 'Line one "quoted"\nline two');
  assert.equal(rows[2].Status, "Rejected");
});

test("notion jobs: dates read in Notion's formats and refuse junk", () => {
  assert.equal(notionDay("December 3, 2026"), "2026-12-03");
  assert.equal(notionDay("December 3, 2026 10:00 AM"), "2026-12-03");
  assert.equal(notionDay("2026/12/03"), "2026-12-03");
  assert.equal(notionDay(""), "");
  assert.throws(() => notionDay("soon"), /date/);
});

test("notion jobs: statuses map to stage, outcome and inbox, and extra fields land in notes", () => {
  const jobs = notionRowsToJobs(parseCsv(CSV), { now: NOW });
  const [applied, interested, rejected] = jobs;
  assert.equal(applied.stage, "applied");
  assert.equal(applied.outcome, null);
  assert.equal(applied.source, undefined);
  assert.equal(applied.arrangement, "hybrid");
  assert.equal(applied.fit, "strong");
  assert.equal(applied.pay, "$70k");
  assert.equal(applied.createdAt, Date.parse("2026-12-03T12:00:00Z"));
  assert.match(applied.notes, /^Line one "quoted"\nline two\n\nNext step: Send thank-you\nContact: Pat Example, recruiter\nFollow up: 2026-12-10\nFit score: 8.5\nListing site: LinkedIn$/);
  assert.deepEqual(applied.events.map((e) => [e.kind, e.date || ""]), [["stage", "2026-12-03"], ["created", ""]]);
  assert.equal(interested.stage, "saved");
  assert.deepEqual(interested.source, { role: "import", name: "Notion" });
  assert.equal(interested.review, "interested");
  assert.equal(inboxBucket(interested, "2026-12-14"), "interested");
  assert.equal(interested.fit, "good");
  assert.equal(rejected.outcome, "rejected");
  assert.equal(rejected.fit, "weak");
  assert.equal(rejected.arrangement, "onsite");
  assert.deepEqual(pipelineJobs(jobs).map((j) => j.title), ["Operations Analyst", "Support Lead"]);
  // The same CSV gives the same ids, so a re-run updates rather than duplicates.
  assert.deepEqual(notionRowsToJobs(parseCsv(CSV), { now: NOW + 1 }).map((j) => j.id), jobs.map((j) => j.id));
  // Imported jobs stay editable through the app's own rules.
  assert.equal(patchJob(jobs, applied.id, { stage: "interviewing" }, NOW).status, 200);
});

test("notion jobs: pipeline mode keeps Interested out of the inbox; unknown status and long fields are handled", () => {
  const [, interested] = notionRowsToJobs(parseCsv(CSV), { now: NOW, interested: "pipeline" });
  assert.equal(interested.source, undefined);
  assert.equal(interested.stage, "saved");
  const long = "x".repeat(90);
  const [job] = notionRowsToJobs([{ Role: "Analyst", Company: "Example Co", Location: long, Status: "Applied" }], { now: NOW });
  assert.equal(job.location.length, 80);
  assert.match(job.notes, new RegExp(`Location: ${long}`));
  assert.throws(() => notionRowsToJobs([{ Role: "A", Company: "B", Status: "Ghosted" }]), /status/);
  assert.throws(() => notionRowsToJobs([{ Role: "", Company: "B" }]), /role or company/);
});

test("notion jobs: snapshot with a base export goes through transform, import and verify", async () => {
  const dir = await mkdtemp(join(tmpdir(), "notion-jobs-"));
  try {
    const csv = join(dir, "tracker.csv");
    await writeFile(csv, CSV);
    const base = join(dir, "base.json");
    const existing = { id: "job-1-abc", company: "Example Co", title: "Test", stage: "saved", outcome: null, createdAt: NOW - 1000, updatedAt: NOW - 1000 };
    await writeFile(base, JSON.stringify({ kind: "joehub-jobs-snapshot", version: 1, prefix: "", jobs: [existing] }));
    const created = join(dir, "created.json");
    await writeFile(created, JSON.stringify({ "https://jobs.example.com/2": "2026-11-01T10:00:00.000Z" }));
    const out = join(dir, "snapshot.json");
    let printed = "";
    await runNotionSnapshot(["--in", csv, "--out", out, "--base", base, "--created", created], { stdout: (t) => (printed += t) });
    assert.match(printed, /^rows 3\njobs 4\ninbox 1\npipeline 3\n/);
    assert.equal((await stat(out)).mode & 0o777, 0o600);
    const snapshot = JSON.parse(await readFile(out, "utf8"));
    assert.equal(snapshot.jobs.find((j) => j.link === "https://jobs.example.com/2").createdAt, Date.parse("2026-11-01T10:00:00Z"));
    const client = createClient({ url: ":memory:" });
    await migrateLibsql({ client, url: ":memory:", test: true });
    await applyJobsRows(client, transformJobsSnapshot(snapshot));
    const result = await verifyJobs(snapshot, client);
    assert.equal(result.ok, true);
    assert.equal(result.jobs, 4);
    client.close();
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
