import assert from "node:assert/strict";
import test from "node:test";
import { countByStage, filterJobs } from "../lib/jobs.mjs";

// JF: the search and the filters. Fictional companies only.
const MIX = [
  { id: "job-1", company: "Northwind Traders (example)", title: "Operations Analyst", stage: "saved", outcome: null },
  { id: "job-2", company: "Globex (example)", title: "Product Planner", stage: "applied", outcome: null },
  { id: "job-3", company: "Initech (example)", title: "Senior Operations Lead", stage: "applied", outcome: "rejected" },
  { id: "job-4", company: "Umbrella (example)", title: "Analyst", stage: "offer", outcome: "accepted" },
];
const ids = (list) => list.map((job) => job.id);

test("no search and no filters keep every job, in order", () => {
  assert.deepEqual(ids(filterJobs(MIX)), ["job-1", "job-2", "job-3", "job-4"]);
  assert.deepEqual(ids(filterJobs(MIX, { query: "  ", stage: "", outcome: "" })), ["job-1", "job-2", "job-3", "job-4"]);
  assert.deepEqual(filterJobs(null), []);
});

test("search matches company and title, in any case, and every word must match", () => {
  assert.deepEqual(ids(filterJobs(MIX, { query: "northwind" })), ["job-1"]);
  assert.deepEqual(ids(filterJobs(MIX, { query: "GLOBEX" })), ["job-2"]);
  assert.deepEqual(ids(filterJobs(MIX, { query: "operations" })), ["job-1", "job-3"]);
  assert.deepEqual(ids(filterJobs(MIX, { query: "analyst" })), ["job-1", "job-4"]);
  assert.deepEqual(ids(filterJobs(MIX, { query: "operations senior" })), ["job-3"]);
  assert.deepEqual(ids(filterJobs(MIX, { query: "Initech Lead" })), ["job-3"]);
});

test("stage and outcome are exact, and open means no outcome yet", () => {
  assert.deepEqual(ids(filterJobs(MIX, { stage: "applied" })), ["job-2", "job-3"]);
  assert.deepEqual(ids(filterJobs(MIX, { stage: "interviewing" })), []);
  assert.deepEqual(ids(filterJobs(MIX, { outcome: "rejected" })), ["job-3"]);
  assert.deepEqual(ids(filterJobs(MIX, { outcome: "open" })), ["job-1", "job-2"]);
});

test("search, stage and outcome combine", () => {
  assert.deepEqual(ids(filterJobs(MIX, { stage: "applied", outcome: "open" })), ["job-2"]);
  assert.deepEqual(ids(filterJobs(MIX, { stage: "applied", outcome: "rejected" })), ["job-3"]);
  assert.deepEqual(ids(filterJobs(MIX, { query: "operations", stage: "applied" })), ["job-3"]);
  assert.deepEqual(ids(filterJobs(MIX, { query: "operations", stage: "applied", outcome: "open" })), []);
});

test("a search nothing fits returns no jobs", () => {
  assert.deepEqual(filterJobs(MIX, { query: "zzz" }), []);
  assert.deepEqual(filterJobs(MIX, { query: "northwind", stage: "offer" }), []);
});

test("counts are one per stage, in pipeline order", () => {
  assert.deepEqual(countByStage(MIX), [
    { stage: "saved", count: 1 },
    { stage: "applied", count: 2 },
    { stage: "interviewing", count: 0 },
    { stage: "offer", count: 1 },
  ]);
  assert.deepEqual(countByStage([]).map((item) => item.count), [0, 0, 0, 0]);
});
