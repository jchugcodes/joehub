import assert from "node:assert/strict";
import test from "node:test";
import { createClient } from "@libsql/client";
import { decide } from "../lib/gate.mjs";
import { INGEST_ROLES } from "../lib/ingest.mjs";
import { RECORD_TABLES, handleRecords } from "../lib/records.mjs";
import { seal } from "../lib/sessions.mjs";
import { mintRoleToken, roleName } from "../scripts/ingest-token.mjs";
import { migrateLibsql } from "../scripts/libsql-migrate.mjs";

// Fictional data only.
const NOW = Date.parse("2026-12-14T15:00:00.000Z");
const SECRET = "records-test-secret-value";
const SESSION = {
  id: "session-records",
  deviceId: "device-records",
  createdAt: NOW,
  expiresAt: NOW + 24 * 60 * 60 * 1000,
  revoked: false,
  owner: "owner-subject",
  label: "browser",
};

function sessionStore() {
  return {
    async getSession(id) {
      return id === SESSION.id ? SESSION : null;
    },
  };
}

async function setup() {
  const client = createClient({ url: ":memory:" });
  await migrateLibsql({ client, url: ":memory:", test: true });
  const cela = await mintRoleToken(client, "records", "Cela", new Date(NOW));
  const tinker = await mintRoleToken(client, "records", "Tinker", new Date(NOW));
  const scout = await mintRoleToken(client, "role-finder", "Scout", new Date(NOW));
  return { client, cela, tinker, scout };
}

function call(ctx, { method = "POST", table = "open_loops", body, raw, token, cookie, now = NOW, env, limit } = {}) {
  const headers = new Headers();
  if (token) headers.set("authorization", `Bearer ${token}`);
  if (cookie) headers.set("cookie", `joehub_session=${cookie}`);
  return handleRecords({
    method,
    table,
    rawBody: raw ?? (body === undefined ? "" : JSON.stringify(body)),
    headers,
    env: env || { NODE_ENV: "production", VERCEL_ENV: "production", JOEHUB_SESSION_SECRET: SECRET },
    now,
    client: ctx.client,
    store: sessionStore(),
    limiter: null,
    ip: "203.0.113.40",
    limit,
  });
}

test("migration 012 adds the five bot tables with the shared columns", async () => {
  const ctx = await setup();
  try {
    const versions = await ctx.client.execute("SELECT version FROM schema_migrations ORDER BY version");
    assert.equal(String(versions.rows.at(-1).version), "012_bot_tables.sql");
    for (const [table, spec] of Object.entries(RECORD_TABLES)) {
      const info = await ctx.client.execute(`PRAGMA table_info(${table})`);
      const names = info.rows.map((row) => String(row.name));
      assert.deepEqual(names.sort(), ["id", ...Object.keys(spec.columns), "created_at", "updated_at", "updated_by"].sort(), table);
    }
    assert.ok(INGEST_ROLES.includes("records"));
    assert.equal(roleName("records"), "records");
  } finally {
    ctx.client.close();
  }
});

test("a records token inserts, updates and reads rows, stamped with its display name", async () => {
  const ctx = await setup();
  try {
    const first = await call(ctx, {
      token: ctx.cela,
      body: {
        upsert: [
          { id: "loop-1", item: "Pick a paint color", type: "Decide", bot: "Cela", priority: "High", due: "2026-12-20" },
          { item: "Answer the sample question", status: "Open" },
        ],
      },
    });
    assert.equal(first.status, 200);
    assert.equal(first.body.saved.length, 2);
    assert.deepEqual(first.body.saved[0], { id: "loop-1", created: true });
    assert.equal(first.body.saved[1].created, true);
    assert.match(first.body.saved[1].id, /^[0-9a-f-]{36}$/);

    const later = NOW + 60_000;
    const second = await call(ctx, { token: ctx.tinker, now: later, body: { upsert: [{ id: "loop-1", status: "Done", notes: "" }] } });
    assert.equal(second.status, 200);
    assert.deepEqual(second.body.saved, [{ id: "loop-1", created: false }]);

    const read = await call(ctx, { method: "GET", token: ctx.cela });
    assert.equal(read.status, 200);
    assert.equal(read.body.rows.length, 2);
    const loop = read.body.rows.find((row) => row.id === "loop-1");
    assert.equal(loop.item, "Pick a paint color");
    assert.equal(loop.status, "Done");
    assert.equal(loop.due, "2026-12-20");
    assert.equal(loop.notes, null);
    assert.equal(loop.created_at, NOW);
    assert.equal(loop.updated_at, later);
    assert.equal(loop.updated_by, "Tinker");
    // Open loops come before done ones.
    assert.equal(read.body.rows[1].id, "loop-1");
  } finally {
    ctx.client.close();
  }
});

test("money is stored as integer cents and budget categories are unique", async () => {
  const ctx = await setup();
  try {
    const sold = await call(ctx, {
      table: "sell_items",
      token: ctx.cela,
      body: { upsert: [{ id: "sell-1", item: "Sample bike", asking_cents: 25000, floor_cents: 20000, sold_date: "2026-12-01", sold_cents: 22000 }] },
    });
    assert.equal(sold.status, 200);
    const rows = (await call(ctx, { method: "GET", table: "sell_items", token: ctx.cela })).body.rows;
    assert.equal(rows[0].asking_cents, 25000);
    assert.equal(typeof rows[0].sold_cents, "number");

    const budget = await call(ctx, {
      table: "budget_limits",
      token: ctx.cela,
      body: {
        upsert: [
          { id: "b-food", category: "Food", group_name: "Living", monthly_limit_cents: 60000 },
          { id: "b-coffee", category: "Coffee", group_name: "Living", parent: "Food", weekly_cap_cents: 1500 },
        ],
      },
    });
    assert.equal(budget.status, 200);
    const ordered = (await call(ctx, { method: "GET", table: "budget_limits", token: ctx.cela })).body.rows.map((row) => row.id);
    assert.deepEqual(ordered, ["b-food", "b-coffee"]);
    const repeat = await call(ctx, { table: "budget_limits", token: ctx.cela, body: { upsert: [{ category: "Food" }] } });
    assert.equal(repeat.status, 409);
    const count = await ctx.client.execute("SELECT count(*) AS n FROM budget_limits");
    assert.equal(Number(count.rows[0].n), 2);
  } finally {
    ctx.client.close();
  }
});

test("delete removes rows and reports only ids that existed", async () => {
  const ctx = await setup();
  try {
    await call(ctx, { table: "ideas", token: ctx.cela, body: { upsert: [{ id: "idea-1", idea: "Sample idea", added: "2026-11-02" }, { id: "idea-2", idea: "Other idea" }] } });
    const gone = await call(ctx, { table: "ideas", token: ctx.cela, body: { delete: ["idea-1", "idea-missing"] } });
    assert.equal(gone.status, 200);
    assert.deepEqual(gone.body, { saved: [], deleted: ["idea-1"] });
    const rows = (await call(ctx, { method: "GET", table: "ideas", token: ctx.cela })).body.rows;
    assert.deepEqual(rows.map((row) => row.id), ["idea-2"]);
  } finally {
    ctx.client.close();
  }
});

test("validation rejects bad money, dates, missing fields, unknown fields and big batches, writing nothing", async () => {
  const ctx = await setup();
  try {
    const cases = [
      [{ table: "sell_items", body: { upsert: [{ item: "Lamp", asking_cents: 12.5 }] } }, ["upsert[0].asking_cents"]],
      [{ table: "sell_items", body: { upsert: [{ item: "Lamp", floor_cents: -1 }] } }, ["upsert[0].floor_cents"]],
      [{ table: "sell_items", body: { upsert: [{ item: "Lamp", sold_cents: "100" }] } }, ["upsert[0].sold_cents"]],
      [{ body: { upsert: [{ item: "Call", due: "12/20/2026" }] } }, ["upsert[0].due"]],
      [{ body: { upsert: [{ item: "Call", due: "2026-02-30" }] } }, ["upsert[0].due"]],
      [{ body: { upsert: [{ status: "Open" }] } }, ["upsert[0].item"]],
      [{ body: { upsert: [{ item: "  " }] } }, ["upsert[0].item"]],
      [{ body: { upsert: [{ item: "Call", owner: "Someone" }] } }, ["upsert[0].owner"]],
      [{ body: { upsert: [{ item: "Call", id: "has spaces" }] } }, ["upsert[0].id"]],
      [{ body: { upsert: [{ item: "Call" }], extra: true } }, ["extra"]],
      [{ body: { delete: [42] } }, ["delete[0]"]],
      [{ body: {} }, ["body"]],
      [{ raw: "not json" }, ["body"]],
    ];
    for (const [input, fields] of cases) {
      const result = await call(ctx, { token: ctx.cela, ...input });
      assert.equal(result.status, 400, JSON.stringify(input));
      assert.deepEqual(result.body.fields, fields, JSON.stringify(input));
    }
    const many = Array.from({ length: 101 }, (_, index) => ({ item: `Item ${index}` }));
    const big = await call(ctx, { token: ctx.cela, body: { upsert: many } });
    assert.equal(big.status, 400);
    const hundred = await call(ctx, { token: ctx.cela, body: { upsert: many.slice(0, 100) } });
    assert.equal(hundred.status, 200);

    // A batch with one new row missing its required field writes none of it.
    const mixed = await call(ctx, { token: ctx.cela, body: { upsert: [{ id: "keep-out", item: "Fine" }, { id: "new-no-item", status: "Open" }] } });
    assert.equal(mixed.status, 400);
    assert.deepEqual(mixed.body.fields, ["upsert[1].item"]);
    const count = await ctx.client.execute("SELECT count(*) AS n FROM open_loops");
    assert.equal(Number(count.rows[0].n), 100);

    const unknown = await call(ctx, { table: "principals", token: ctx.cela, method: "GET" });
    assert.equal(unknown.status, 404);
    const unknownPost = await call(ctx, { table: "nope", token: ctx.cela, body: { delete: ["x"] } });
    assert.equal(unknownPost.status, 404);
  } finally {
    ctx.client.close();
  }
});

test("only the records role gets in; a missing or bad token is 401", async () => {
  const ctx = await setup();
  try {
    assert.equal((await call(ctx, { method: "GET", token: ctx.scout })).status, 403);
    assert.equal((await call(ctx, { token: ctx.scout, body: { upsert: [{ item: "x" }] } })).status, 403);
    assert.equal((await call(ctx, { method: "GET", token: "jht_wrong" })).status, 401);
    assert.equal((await call(ctx, { method: "GET" })).status, 401);
    // A bad bearer token is not rescued by a session cookie.
    assert.equal((await call(ctx, { method: "GET", token: "jht_wrong", cookie: seal(SECRET, SESSION.id) })).status, 401);
    const limited = await call(ctx, { method: "GET", token: ctx.cela, limit: 0 });
    assert.equal(limited.status, 429);
    assert.ok(limited.retryAfter > 0);
  } finally {
    ctx.client.close();
  }
});

test("Joe's session reads and writes, stamped Joe", async () => {
  const ctx = await setup();
  try {
    const cookie = seal(SECRET, SESSION.id);
    const saved = await call(ctx, { table: "dream_items", cookie, body: { upsert: [{ id: "d-1", item: "Sample trip", group_name: "Travel", est_cost_cents: 300000, est_range: "$2K–$4K pp" }] } });
    assert.equal(saved.status, 200);
    const read = await call(ctx, { method: "GET", table: "dream_items", cookie });
    assert.equal(read.status, 200);
    assert.equal(read.body.rows[0].updated_by, "Joe");
    assert.equal(read.body.rows[0].est_range, "$2K–$4K pp");
    assert.equal((await call(ctx, { method: "GET", cookie: seal(SECRET, "other-session") })).status, 401);
  } finally {
    ctx.client.close();
  }
});

test("without libSQL configured the endpoint is 503", async () => {
  const result = await handleRecords({ method: "GET", table: "ideas", headers: new Headers(), env: {}, now: NOW });
  assert.equal(result.status, 503);
});

test("the gate lets a bearer token through to the route and still wants a session otherwise", async () => {
  const env = { NODE_ENV: "production", VERCEL_ENV: "production" };
  const bot = await decide(new Request("http://127.0.0.1/api/records/ideas", { headers: { authorization: "Bearer jht_x" } }), env, NOW);
  assert.equal(bot.type, "next");
  const plain = await decide(new Request("http://127.0.0.1/api/records/ideas"), env, NOW);
  assert.notEqual(plain.type, "next");
});
