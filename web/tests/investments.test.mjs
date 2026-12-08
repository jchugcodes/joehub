import assert from "node:assert/strict";
import test from "node:test";
import { createClient } from "@libsql/client";
import { handleFinanceInvestments } from "../lib/api.mjs";
import { installMemoryFinance } from "../lib/finance.mjs";
import {
  allocateTenths,
  contributionsVsGains,
  dividendsLast12,
  emptyInvestments,
  holdingsByAccount,
  investmentStale,
  investmentsSnapshot,
  performanceRuns,
  planProgress,
  seedInvestments,
} from "../lib/investments.mjs";
import { investmentsVisible } from "../lib/investments-flag.mjs";
import { createLimiter } from "../lib/ratelimit.mjs";
import { seal } from "../lib/sessions.mjs";
import { createRuntime } from "../lib/store.mjs";
import { createSqliteStore } from "../lib/store-sqlite.mjs";
import { createUpstashStore } from "../lib/store-upstash.mjs";
import { migrateLibsql } from "../scripts/libsql-migrate.mjs";
import { startFakeUpstash } from "./support/fakes.mjs";

// Fictional figures only. "Now" is Fri Nov 20, 2026, 12:00 ET, the day the seed was recorded.
const NOW = Date.parse("2026-11-20T12:00:00-05:00");

test("allocation adds to exactly 100 percent, however it rounds", () => {
  for (const values of [[1, 1, 1], [1, 2, 3, 4, 5, 6, 7], [333_333, 333_333, 333_334], [10_000_000, 1, 1], [5], [0, 0, 7]]) {
    const parts = allocateTenths(values);
    assert.equal(parts.reduce((sum, part) => sum + part, 0), 1000, JSON.stringify(values));
    assert.ok(parts.every((part) => Number.isInteger(part) && part >= 0));
  }
  assert.deepEqual(allocateTenths([1, 1, 1]), [334, 333, 333]);
  assert.deepEqual(allocateTenths([0, 0]), [0, 0], "nothing to share when the total is zero");
  assert.deepEqual(allocateTenths([]), []);
});

test("holdings group by account and every share adds up to 100", () => {
  const snapshot = investmentsSnapshot(seedInvestments(), [], NOW);
  const view = holdingsByAccount(snapshot.positions);
  assert.equal(view.totalCents, 3_670_000);
  assert.deepEqual(view.groups.map((group) => [group.accountId, group.positions.length]), [["acct-retirement", 3], ["acct-brokerage", 2]]);
  assert.equal(view.groups.reduce((sum, group) => sum + group.tenths, 0), 1000);
  assert.equal(view.groups.reduce((sum, group) => sum + group.valueCents, 0), view.totalCents);
  for (const group of view.groups) assert.equal(group.tenths, group.positions.reduce((sum, position) => sum + position.tenths, 0));
});

test("contributions and gains come from the latest point that has both", () => {
  const history = [
    { date: "2026-01-31", valueCents: 1_000_000, contributedCents: 900_000 },
    { date: "2026-02-28", valueCents: 1_150_000, contributedCents: 1_000_000 },
    { date: "2026-03-31", valueCents: 1_200_000, contributedCents: null },
  ];
  const parts = contributionsVsGains(history);
  assert.deepEqual(
    { date: parts.date, contributed: parts.contributedCents, gains: parts.gainsCents, value: parts.valueCents },
    { date: "2026-02-28", contributed: 1_000_000, gains: 150_000, value: 1_150_000 },
  );
  assert.deepEqual(parts.since, { date: "2026-01-31", contributedCents: 100_000, gainsCents: 50_000 });
  assert.equal(contributionsVsGains([]), null);
  assert.equal(contributionsVsGains([{ date: "2026-01-31", valueCents: 5, contributedCents: null }]), null, "never guessed");
  const loss = contributionsVsGains([{ date: "2026-01-31", valueCents: 90_000, contributedCents: 100_000 }]);
  assert.equal(loss.gainsCents, -10_000);
  assert.equal(loss.since, null);
});

test("missing history points stay gaps and are never filled in", () => {
  const seed = investmentsSnapshot(seedInvestments(), [], NOW);
  const result = performanceRuns(seed.history);
  assert.equal(result.runs.length, 2, "the missing June breaks the line in two");
  assert.deepEqual(result.runs.map((run) => run.length), [5, 5]);
  assert.equal(result.recorded, 10, "no point was added");
  assert.equal(result.gaps, 1);
  assert.ok(!result.runs.flat().some((point) => point.date.startsWith("2026-06")));

  const hole = performanceRuns([
    { date: "2026-01-31", valueCents: 10, contributedCents: 5 },
    { date: "2026-02-28", valueCents: null, contributedCents: null },
    { date: "2026-03-31", valueCents: 12, contributedCents: 6 },
  ]);
  assert.equal(hole.runs.length, 2, "a recorded hole breaks the line too");
  assert.equal(hole.recorded, 2);

  const weekend = performanceRuns(["2026-11-13", "2026-11-16", "2026-11-17", "2026-11-18"].map((date) => ({ date, valueCents: 1, contributedCents: 1 })));
  assert.equal(weekend.runs.length, 1, "a weekend is not a gap");
  assert.equal(performanceRuns([]).runs.length, 0);
});

test("dividends cover the last 12 months only, newest first, with month subtotals", () => {
  const snapshot = investmentsSnapshot(seedInvestments(), [], NOW);
  const view = dividendsLast12(snapshot.dividends, NOW);
  assert.equal(view.from, "2025-11-20");
  assert.equal(view.to, "2026-11-20");
  assert.ok(!view.months.some((month) => month.key === "2025-09"), "older than 12 months is left out");
  assert.deepEqual(view.months.map((month) => month.key), ["2026-09", "2026-06", "2026-03", "2025-12"]);
  assert.deepEqual(view.months.map((month) => month.totalCents), [11_010, 10_850, 10_690, 4_050]);
  assert.equal(view.totalCents, 36_600);
  assert.equal(dividendsLast12([], NOW).totalCents, 0);
  assert.equal(dividendsLast12([{ date: "2026-12-01", name: "Future (example)", amountCents: 5 }], NOW).months.length, 0, "nothing from the future");
});

test("monthly data stays live: 7 days for figures, 45 for the plan, never for history", () => {
  const ago = (days) => `2026-11-${String(20 - days).padStart(2, "0")}`;
  assert.equal(investmentStale("2026-11-20T09:00:00-05:00", NOW), false);
  assert.equal(investmentStale("2026-11-19T23:59:00-05:00", NOW), false, "yesterday is still live now");
  assert.equal(investmentStale(ago(6), NOW), false, "6 days");
  assert.equal(investmentStale(ago(7), NOW), false, "7 days is the edge, still live");
  assert.equal(investmentStale(ago(8), NOW), true, "8 days");
  assert.equal(investmentStale("", NOW), true);
  assert.equal(investmentStale(null, NOW), true);
  assert.equal(investmentStale("not a date", NOW), true);
  const day = 86_400_000;
  const planAt = (days) => ({ name: "Plan (example)", targets: [], updatedAt: new Date(NOW - days * day).toISOString() });
  const planStale = (days) => investmentsSnapshot({ plan: planAt(days) }, [], NOW).plan.stale;
  assert.equal(planStale(44), false, "44 days");
  assert.equal(planStale(45), false, "45 days");
  assert.equal(planStale(46), true, "46 days");
  const snapshot = investmentsSnapshot(seedInvestments(), [], NOW);
  assert.equal(snapshot.stale, false);
  assert.deepEqual(snapshot.positions.filter((position) => position.stale).map((position) => position.name), ["Example Dividend ETF"]);
  const week = investmentsSnapshot(seedInvestments(), [], NOW + 7 * day);
  assert.equal(week.stale, false, "a week after the snapshot is still live");
  const later = investmentsSnapshot(seedInvestments(), [], NOW + 8 * day);
  assert.equal(later.stale, true);
  assert.ok(later.positions.every((position) => position.stale));
  assert.equal(later.plan.stale, false, "the plan is judged on 45 days");
  assert.equal(investmentsSnapshot(seedInvestments(), [], NOW + 60 * day).plan.stale, true);
});

test("the plan shows targets beside current shares and leaves missing ones missing", () => {
  const rows = planProgress(investmentsSnapshot(seedInvestments(), [], NOW).plan);
  assert.deepEqual(rows.map((row) => [row.label, row.diffPct]), [["US stocks", 3.8], ["International stocks", -2.6], ["Bonds", 0.4], ["Dividend income", -1.6]]);
  const partial = planProgress({ targets: [{ label: "Bonds (example)", targetPct: 10 }] });
  assert.equal(partial[0].currentPct, undefined);
  assert.equal(partial[0].diffPct, null);
  assert.deepEqual(planProgress(null), []);
});

test("an empty snapshot is empty everywhere and the seed never leaks in", () => {
  assert.deepEqual(investmentsSnapshot(null, [], NOW), emptyInvestments(NOW));
  assert.equal(investmentsSnapshot(null, [], NOW).empty, true);
  assert.equal(investmentsSnapshot({}, [], NOW).empty, true, "a stored but blank snapshot is empty");
  assert.equal(investmentsSnapshot("junk", [], NOW).empty, true);
  assert.equal(investmentsSnapshot(null, [], NOW, { seed: true }).empty, false);
  const junk = investmentsSnapshot({ positions: [{ accountId: "a", name: "", valueCents: 5 }, { accountId: "a", name: "Bad (example)", valueCents: 1.5 }, null], history: [{ date: "nope" }], dividends: [{ date: "2026-01-01", name: "Free (example)", amountCents: -1 }], plan: { name: "" } }, [], NOW);
  assert.equal(junk.empty, true, "bad rows are dropped, not repaired");
  assert.equal(holdingsByAccount([]).groups.length, 0);
});

test("account names come from the accounts when the snapshot does not carry one", () => {
  const stored = { asOf: "2026-11-20T09:00:00-05:00", positions: [{ accountId: "acct-x", name: "Fund (example)", valueCents: 100, asOf: "2026-11-20T09:00:00-05:00" }, { accountId: "acct-y", name: "Fund two (example)", valueCents: 100, asOf: "2026-11-20T09:00:00-05:00" }] };
  const snapshot = investmentsSnapshot(stored, [{ id: "acct-x", name: "Retirement (example)" }], NOW);
  assert.deepEqual(snapshot.positions.map((position) => position.accountName), ["Retirement (example)", "Other account"]);
});

const PREVIEW = { VERCEL_ENV: "preview" };
const PRODUCTION = { VERCEL_ENV: "production" };
const STORED = {
  asOf: "2026-11-20T09:00:00-05:00",
  positions: [{ accountId: "acct-stored", accountName: "Stored account (example)", name: "Stored fund (example)", valueCents: 12_345, asOf: "2026-11-20T09:00:00-05:00" }],
  history: [],
  dividends: [],
  plan: null,
};

test("memory store gives the fictional seed", async () => {
  const snapshot = await installMemoryFinance({}).financeInvestments(NOW);
  assert.equal(snapshot.empty, false);
  assert.equal(snapshot.positions.length, 5);
  assert.equal(snapshot.stale, false);
});

test("upstash store: seed in preview when nothing is stored, empty in production, one key, no writes", async () => {
  const fake = await startFakeUpstash();
  try {
    const preview = createUpstashStore({ url: fake.url, token: fake.token, env: PREVIEW });
    assert.equal((await preview.financeInvestments(NOW)).positions.length, 5);
    assert.equal(fake.commands.some((args) => String(args[1]).includes("investments")), true, "read the key");
    const stored = await fetch(fake.url, { method: "POST", headers: { authorization: `Bearer ${fake.token}`, "content-type": "application/json" }, body: JSON.stringify(["SET", "joehub:finance:investments", JSON.stringify(STORED)]) });
    assert.equal(stored.status, 200);
    const again = createUpstashStore({ url: fake.url, token: fake.token, env: PREVIEW });
    const snapshot = await again.financeInvestments(NOW);
    assert.deepEqual(snapshot.positions.map((position) => position.name), ["Stored fund (example)"]);
    assert.equal(snapshot.positions[0].valueCents, 12_345);
    assert.equal(fake.commands.some((args) => args[0] === "SET" && String(args[1]).includes("investments") && args[2] !== JSON.stringify(STORED)), false, "the hub never writes it");
  } finally {
    await fake.stop();
  }
  const quiet = await startFakeUpstash();
  try {
    const production = createUpstashStore({ url: quiet.url, token: quiet.token, env: PRODUCTION });
    assert.deepEqual(await production.financeInvestments(NOW), emptyInvestments(NOW));
    assert.equal(quiet.commands.filter((args) => args[0] === "SET" || args[0] === "ZADD").length, 0, "production reads write nothing");
  } finally {
    await quiet.stop();
  }
});

async function openLibsql(env) {
  const client = createClient({ url: ":memory:" });
  await migrateLibsql({ client, url: ":memory:", test: true });
  return { client, store: createSqliteStore({ client, url: "libsql://example.turso.io", env }) };
}

test("libsql store: seed in preview, empty in production, a stored row is read back and survives the bundle rewrite", async () => {
  const production = await openLibsql(PRODUCTION);
  try {
    assert.deepEqual(await production.store.financeInvestments(NOW), emptyInvestments(NOW));
  } finally {
    production.client.close();
  }
  const { client, store } = await openLibsql(PREVIEW);
  try {
    assert.equal((await store.financeInvestments(NOW)).positions.length, 5, "preview seed");
    await client.execute({ sql: "INSERT INTO finance_blobs (key, body) VALUES ('investments', ?)", args: [JSON.stringify(STORED)] });
    assert.deepEqual((await store.financeInvestments(NOW)).positions.map((position) => position.name), ["Stored fund (example)"]);
    // Any finance write rewrites the whole bundle. The investments row must still be there afterwards.
    await store.financeOverview(NOW);
    const made = await store.financeCreateIncome({ name: "Paycheck (example)", amountCents: 100, nextDate: "2026-11-27", recurrence: "weekly", accountId: "acct-checking" }, NOW);
    assert.equal(made.status, 201);
    const row = await client.execute({ sql: "SELECT body FROM finance_blobs WHERE key = 'investments'", args: [] });
    assert.equal(row.rows.length, 1, "the rewrite kept the investments row");
    assert.deepEqual(JSON.parse(String(row.rows[0].body)), STORED);
    assert.deepEqual((await store.financeInvestments(NOW)).positions.map((position) => position.valueCents), [12_345]);
  } finally {
    client.close();
  }
});

test("the page and route are hidden in production unless JOEHUB_SHOW_INVESTMENTS=1", async () => {
  assert.equal(investmentsVisible({}), true);
  assert.equal(investmentsVisible({ VERCEL_ENV: "preview" }), true);
  assert.equal(investmentsVisible({ VERCEL_ENV: "production" }), false);
  assert.equal(investmentsVisible({ NEXT_PUBLIC_VERCEL_ENV: "production" }), false);
  assert.equal(investmentsVisible({ VERCEL_ENV: "production", JOEHUB_SHOW_INVESTMENTS: "1" }), true);
  assert.equal(investmentsVisible({ VERCEL_ENV: "production", JOEHUB_SHOW_INVESTMENTS: "true" }), false);

  const secret = "investments-route-secret";
  const session = { id: "session-investments", deviceId: "device-investments", createdAt: NOW, expiresAt: NOW + 14 * 86_400_000, revoked: false, owner: "owner-subject", label: "browser" };
  const runtime = createRuntime({ NODE_ENV: "production", JOEHUB_SESSION_SECRET: secret });
  await runtime.store.putSession(session, NOW);
  const headers = { get: (name) => (String(name).toLowerCase() === "cookie" ? `joehub_session=${seal(secret, session.id)}` : "") };
  const call = (env, hdrs = headers) => handleFinanceInvestments(hdrs, { JOEHUB_SESSION_SECRET: secret, ...env }, runtime.store, createLimiter(60), NOW, "203.0.113.9", `http://localhost/api/finance/investments?asOf=${new Date(NOW).toISOString()}`);

  const hidden = await call(PRODUCTION);
  assert.equal(hidden.status, 404);
  assert.equal(JSON.stringify(hidden.body).includes("positions"), false);
  const shown = await call(PREVIEW);
  assert.equal(shown.status, 200);
  assert.equal(shown.body.positions.length, 5);
  const flagged = await call({ ...PRODUCTION, JOEHUB_SHOW_INVESTMENTS: "1" });
  assert.equal(flagged.status, 200);
  const anonymous = await call(PREVIEW, { get: () => "" });
  assert.equal(anonymous.status, 401, "same sign-in gate as the other finance routes");
});
