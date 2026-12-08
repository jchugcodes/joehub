import assert from "node:assert/strict";
import test from "node:test";
import { createClient } from "@libsql/client";
import { installMemoryFinance } from "../lib/finance.mjs";
import { handleIngest } from "../lib/ingest.mjs";
import { investmentsVisible } from "../lib/investments-flag.mjs";
import { parseInvestmentsPayload } from "../lib/investments.mjs";
import { createSqliteStore } from "../lib/store-sqlite.mjs";
import { createUpstashStore } from "../lib/store-upstash.mjs";
import { mintIngestToken } from "../scripts/ingest-token.mjs";
import { migrateLibsql } from "../scripts/libsql-migrate.mjs";
import { startFakeUpstash } from "./support/fakes.mjs";

// Fictional figures only. "Now" is Fri Nov 20, 2026, 12:00 ET.
const NOW = Date.parse("2026-11-20T12:00:00-05:00");
const PRODUCTION = { VERCEL_ENV: "production" };

function payload() {
  return {
    asOf: "2026-11-20T09:00:00-05:00",
    positions: [
      { accountId: "acct-a", accountName: "Retirement (example)", name: "Index fund (example)", valueCents: 250_000, costCents: 200_000, asOf: "2026-11-20T09:00:00-05:00" },
      { accountId: "acct-b", name: "Growth fund (example)", symbol: "XGRO", valueCents: 90_000, asOf: "2026-11-20T09:00:00-05:00" },
    ],
    history: [
      { date: "2026-09-30", valueCents: 320_000, contributedCents: 300_000 },
      { date: "2026-10-31", valueCents: null, contributedCents: null },
      { date: "2026-11-20", valueCents: 340_000, contributedCents: 310_000 },
    ],
    dividends: [{ date: "2026-09-17", name: "Index fund (example)", amountCents: 4_400 }],
    plan: { name: "Steady plan (example)", summary: "Broad index funds.", targets: [{ label: "Stocks", targetPct: 80, currentPct: 78.5 }, { label: "Bonds", targetPct: 20 }], updatedAt: "2026-11-20T09:00:00-05:00" },
  };
}

async function setup(store) {
  const client = createClient({ url: ":memory:" });
  await migrateLibsql({ client, url: ":memory:", test: true });
  const archer = await mintIngestToken(client, "archer", new Date(NOW));
  const cato = await mintIngestToken(client, "cato", new Date(NOW));
  const post = (token, body, { raw, env = PRODUCTION } = {}) => {
    const headers = new Headers();
    if (token) headers.set("authorization", `Bearer ${token}`);
    return handleIngest({ entity: "investments", rawBody: raw ?? JSON.stringify(body), headers, env, now: NOW, client, store });
  };
  return { client, archer, cato, post };
}

test("a good write reads back the same on the memory store, replacing the whole snapshot", async () => {
  const store = installMemoryFinance({});
  const { client, archer, post } = await setup(store);
  try {
    const saved = await post(archer, payload());
    assert.deepEqual(saved, { status: 200, body: { saved: true, asOf: "2026-11-20T09:00:00-05:00" } });
    const read = await store.financeInvestments(NOW);
    assert.deepEqual(read.positions.map((p) => [p.accountId, p.name, p.valueCents, p.asOf]), [
      ["acct-a", "Index fund (example)", 250_000, "2026-11-20T09:00:00-05:00"],
      ["acct-b", "Growth fund (example)", 90_000, "2026-11-20T09:00:00-05:00"],
    ]);
    assert.deepEqual(read.history.map((p) => [p.date, p.valueCents]), [["2026-09-30", 320_000], ["2026-10-31", null], ["2026-11-20", 340_000]]);
    assert.equal(read.dividends[0].amountCents, 4_400);
    assert.equal(read.plan.targets.length, 2);
    assert.equal(read.stale, false);
    const second = payload();
    second.positions = [second.positions[1]];
    second.history = [];
    second.plan = null;
    assert.equal((await post(archer, second)).status, 200);
    const again = await store.financeInvestments(NOW);
    assert.equal(again.positions.length, 1, "replaced, not merged");
    assert.equal(again.history.length, 0);
    assert.equal(again.plan, null);
  } finally {
    client.close();
  }
});

test("writing while the page is hidden leaves the flag and env alone", async () => {
  const store = installMemoryFinance({});
  const env = { ...PRODUCTION };
  const { client, archer, post } = await setup(store);
  try {
    assert.equal(investmentsVisible(env), false);
    assert.equal((await post(archer, payload(), { env })).status, 200);
    assert.deepEqual(env, PRODUCTION, "no env var touched");
    assert.equal(investmentsVisible(env), false, "still hidden");
  } finally {
    client.close();
  }
});

test("bad payloads get a 400 that names the field, and nothing is saved", async () => {
  const store = installMemoryFinance({});
  const { client, archer, post } = await setup(store);
  try {
    const cases = [
      [(b) => { b.surprise = 1; }, "surprise"],
      [(b) => { delete b.asOf; }, "asOf"],
      [(b) => { b.asOf = "yesterday"; }, "asOf"],
      [(b) => { delete b.plan; }, "plan"],
      [(b) => { b.positions[1].valueCents = 12.5; }, "positions[1].valueCents"],
      [(b) => { b.positions[0].valueCents = "100"; }, "positions[0].valueCents"],
      [(b) => { b.positions[0].asOf = ""; }, "positions[0].asOf"],
      [(b) => { delete b.positions[0].asOf; }, "positions[0].asOf"],
      [(b) => { b.positions[0].extra = true; }, "positions[0].extra"],
      [(b) => { b.history[0].date = "2026-02-30"; }, "history[0].date"],
      [(b) => { b.history[2].date = "2026-09-30"; }, "history[2].date"],
      [(b) => { b.history[0].contributedCents = 1.5; }, "history[0].contributedCents"],
      [(b) => { b.dividends[0].amountCents = 0; }, "dividends[0].amountCents"],
      [(b) => { b.plan.targets[0].targetPct = 120; }, "plan.targets[0].targetPct"],
      [(b) => { b.plan.updatedAt = 5; }, "plan.updatedAt"],
      [(b) => { b.positions = {}; }, "positions"],
    ];
    for (const [change, field] of cases) {
      const body = payload();
      change(body);
      const result = await post(archer, body);
      assert.equal(result.status, 400, field);
      assert.ok(result.body.fields.includes(field), `${field} in ${JSON.stringify(result.body.fields)}`);
    }
    for (const raw of ["not json", "[]", "null", "5"]) {
      assert.deepEqual((await post(archer, null, { raw })).body, { fields: ["body"] }, raw);
    }
    assert.equal((await store.financeInvestments(NOW)).positions.some((p) => p.accountId === "acct-a"), false, "nothing saved");
    assert.equal(parseInvestmentsPayload(payload()).ok, true);
  } finally {
    client.close();
  }
});

test("a bot token is required, and only Archer's", async () => {
  const store = installMemoryFinance({});
  const { client, cato, archer, post } = await setup(store);
  try {
    assert.equal((await post("", payload())).status, 401);
    assert.equal((await post("jht_wrong", payload())).status, 401);
    assert.equal((await post(cato, payload())).status, 403);
    const onTasks = await handleIngest({ entity: "tasks", rawBody: "{}", headers: new Headers({ authorization: `Bearer ${archer}`, "idempotency-key": "k" }), env: { JOEHUB_BACKEND_TASKS: "sqlite" }, now: NOW, client });
    assert.equal(onTasks.status, 403, "Archer writes investments only");
    assert.equal((await store.financeInvestments(NOW)).positions.some((p) => p.accountId === "acct-a"), false);
  } finally {
    client.close();
  }
});

test("upstash store: one SET of the whole key, read back the same", async () => {
  const fake = await startFakeUpstash();
  const { client, archer } = await setup(null);
  try {
    const store = createUpstashStore({ url: fake.url, token: fake.token, env: PRODUCTION });
    const send = (token, body) => handleIngest({ entity: "investments", rawBody: JSON.stringify(body), headers: new Headers({ authorization: `Bearer ${token}` }), env: PRODUCTION, now: NOW, client, store });
    assert.equal((await send(archer, payload())).status, 200);
    assert.equal(fake.commands.filter((args) => args[0] === "SET" && String(args[1]).endsWith("joehub:finance:investments")).length, 1);
    const read = await store.financeInvestments(NOW);
    assert.equal(read.positions.length, 2);
    assert.equal(read.plan.name, "Steady plan (example)");
  } finally {
    client.close();
    await fake.stop();
  }
});

test("libsql store: the row is written whole and survives a finance bundle rewrite", async () => {
  const db = createClient({ url: ":memory:" });
  await migrateLibsql({ client: db, url: ":memory:", test: true });
  const store = createSqliteStore({ client: db, url: "libsql://example.turso.io", env: { VERCEL_ENV: "preview" } });
  const { client, archer } = await setup(store);
  try {
    const send = (body) => handleIngest({ entity: "investments", rawBody: JSON.stringify(body), headers: new Headers({ authorization: `Bearer ${archer}` }), env: PRODUCTION, now: NOW, client, store });
    assert.equal((await send(payload())).status, 200);
    const second = payload();
    second.positions = [second.positions[0]];
    assert.equal((await send(second)).status, 200);
    assert.equal((await store.financeInvestments(NOW)).positions.length, 1, "replaced, not merged");
    await store.financeOverview(NOW);
    const made = await store.financeCreateIncome({ name: "Paycheck (example)", amountCents: 100, nextDate: "2026-11-27", recurrence: "weekly", accountId: "acct-checking" }, NOW);
    assert.equal(made.status, 201);
    const rows = await db.execute({ sql: "SELECT body FROM finance_blobs WHERE key = 'investments'", args: [] });
    assert.equal(rows.rows.length, 1);
    const read = await store.financeInvestments(NOW);
    assert.deepEqual(read.positions.map((p) => p.valueCents), [250_000]);
    assert.equal(read.plan.targets[1].currentPct, undefined);
  } finally {
    client.close();
    db.close();
  }
});
