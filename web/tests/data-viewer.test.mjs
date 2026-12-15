import assert from "node:assert/strict";
import test from "node:test";
import { createClient } from "@libsql/client";
import { BOT_TABLES, previewColumns, rangeLabel, sortTables, tableTitle } from "../lib/data-display.mjs";
import { DATA_PAGE_MAX, handleData, isSecretColumn, readPaging } from "../lib/data-viewer.mjs";
import { decide } from "../lib/gate.mjs";
import { seal } from "../lib/sessions.mjs";
import { mintRoleToken } from "../scripts/ingest-token.mjs";
import { migrateLibsql } from "../scripts/libsql-migrate.mjs";

// Fictional data only.
const NOW = Date.parse("2026-12-14T15:00:00.000Z");
const SECRET = "data-viewer-test-secret-value";
const ENV = { NODE_ENV: "production", VERCEL_ENV: "production", JOEHUB_SESSION_SECRET: SECRET };
const SESSION = {
  id: "session-data",
  deviceId: "device-data",
  createdAt: NOW,
  expiresAt: NOW + 24 * 60 * 60 * 1000,
  revoked: false,
  owner: "owner-subject",
  label: "browser",
};
const COOKIE = seal(SECRET, SESSION.id);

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
  const token = await mintRoleToken(client, "records", "Cela", new Date(NOW));
  return { client, token };
}

function call(ctx, { table, search = "", token, cookie = COOKIE, env = ENV, client = ctx?.client } = {}) {
  const headers = new Headers();
  if (token) headers.set("authorization", `Bearer ${token}`);
  if (cookie) headers.set("cookie", `joehub_session=${cookie}`);
  return handleData({ table, search, headers, env, now: NOW, client, store: sessionStore(), limiter: null, ip: "203.0.113.41" });
}

async function addLoops(client, count) {
  for (let index = 1; index <= count; index += 1) {
    await client.execute({
      sql: "INSERT INTO open_loops (id, item, created_at, updated_at, updated_by) VALUES (?, ?, ?, ?, ?)",
      args: [`loop-${String(index).padStart(3, "0")}`, `Sample loop ${index}`, NOW, NOW, "Cela"],
    });
  }
}

test("lists every table with its row count, bot tables first, then the rest alphabetically", async () => {
  const ctx = await setup();
  try {
    await addLoops(ctx.client, 3);
    await ctx.client.execute({
      sql: "INSERT INTO ideas (id, idea, created_at, updated_at, updated_by) VALUES (?, ?, ?, ?, ?)",
      args: ["idea-1", "Sample idea", NOW, NOW, "Cela"],
    });
    const result = await call(ctx);
    assert.equal(result.status, 200);
    const names = result.body.tables.map((table) => table.name);
    assert.deepEqual(names.slice(0, 5), BOT_TABLES);
    const rest = names.slice(5);
    assert.deepEqual(rest, [...rest].sort());
    assert.ok(rest.includes("principals") && rest.includes("tasks") && rest.includes("schema_migrations"));
    assert.ok(!names.some((name) => name.startsWith("sqlite_")));
    const count = (name) => result.body.tables.find((table) => table.name === name).rows;
    assert.equal(count("open_loops"), 3);
    assert.equal(count("ideas"), 1);
    assert.equal(count("sell_items"), 0);
    assert.equal(count("principals"), 1);
  } finally {
    ctx.client.close();
  }
});

test("pages through a table's rows with offset and limit, 50 by default and at most 200", async () => {
  const ctx = await setup();
  try {
    await addLoops(ctx.client, 120);
    const first = await call(ctx, { table: "open_loops" });
    assert.equal(first.status, 200);
    assert.equal(first.body.total, 120);
    assert.equal(first.body.rows.length, 50);
    assert.equal(first.body.rows[0].id, "loop-001");
    assert.ok(first.body.columns.some((column) => column.name === "item" && column.hidden === false));

    const last = await call(ctx, { table: "open_loops", search: "offset=100&limit=50" });
    assert.equal(last.body.rows.length, 20);
    assert.equal(last.body.rows[0].id, "loop-101");
    assert.equal(last.body.rows[0].item, "Sample loop 101");

    const big = await call(ctx, { table: "open_loops", search: "limit=5000" });
    assert.equal(big.body.limit, DATA_PAGE_MAX);
    assert.equal(big.body.rows.length, 120);

    assert.deepEqual(readPaging("offset=-4&limit=abc"), { offset: 0, limit: 50 });
    assert.deepEqual(readPaging("offset=10&limit=0"), { offset: 10, limit: 50 });

    const empty = await call(ctx, { table: "dream_items" });
    assert.equal(empty.status, 200);
    assert.equal(empty.body.total, 0);
    assert.deepEqual(empty.body.rows, []);
  } finally {
    ctx.client.close();
  }
});

test("an unknown table is 404, and a name is never run as SQL", async () => {
  const ctx = await setup();
  try {
    for (const name of ["nope", "sqlite_master", 'open_loops"; DROP TABLE open_loops; --', "open_loops WHERE 1", "OPEN_LOOPS"]) {
      const result = await call(ctx, { table: name });
      assert.equal(result.status, 404, name);
    }
    const still = await ctx.client.execute("SELECT count(*) AS n FROM open_loops");
    assert.equal(Number(still.rows[0].n), 0);
  } finally {
    ctx.client.close();
  }
});

test("secret columns never leave the server: token hashes, idempotency keys and the like show as hidden", async () => {
  const ctx = await setup();
  try {
    const stored = await ctx.client.execute("SELECT token_sha256 FROM principals");
    const digest = String(stored.rows[0].token_sha256);
    assert.ok(digest.length > 10);
    const principalId = String((await ctx.client.execute("SELECT id FROM principals")).rows[0].id);
    const bodyDigest = "b".repeat(64);
    await ctx.client.execute({
      sql: "INSERT INTO ingest_idempotency (principal_id, entity, idempotency_key, body_sha256, status_code, response_json, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
      args: [principalId, "tasks", "idem-key-sample-123", bodyDigest, 200, "{}", NOW],
    });
    await ctx.client.execute({ sql: "INSERT INTO task_idempotency (key, body, expires_at) VALUES (?, ?, ?)", args: ["task-key-sample-789", "{}", NOW] });

    const principals = await call(ctx, { table: "principals" });
    assert.equal(principals.status, 200);
    const tokenColumn = principals.body.columns.find((column) => column.name === "token_sha256");
    assert.equal(tokenColumn.hidden, true);
    assert.equal(principals.body.rows[0].token_sha256, "hidden");
    assert.ok(!JSON.stringify(principals.body).includes(digest));
    assert.ok(!JSON.stringify(principals.body).includes(ctx.token));

    const ingest = await call(ctx, { table: "ingest_idempotency" });
    const ingestText = JSON.stringify(ingest.body);
    assert.ok(!ingestText.includes("idem-key-sample-123"));
    assert.ok(!ingestText.includes(bodyDigest));
    assert.equal(ingest.body.rows[0].idempotency_key, "hidden");
    assert.equal(ingest.body.rows[0].body_sha256, "hidden");
    assert.equal(ingest.body.rows[0].entity, "tasks");

    const tasks = await call(ctx, { table: "task_idempotency" });
    assert.ok(!JSON.stringify(tasks.body).includes("task-key-sample-789"));

    // Every column in the schema whose name looks like a credential is hidden.
    const listed = await call(ctx);
    for (const { name } of listed.body.tables) {
      const page = await call(ctx, { table: name });
      for (const column of page.body.columns) {
        if (/token|hash|secret|password|key_sha|sha256|idempotency_key/i.test(column.name)) assert.equal(column.hidden, true, `${name}.${column.name}`);
      }
    }
    assert.equal(isSecretColumn("users", "password"), true);
    assert.equal(isSecretColumn("users", "api_secret"), true);
    assert.equal(isSecretColumn("finance_blobs", "key"), false);
    assert.equal(isSecretColumn("open_loops", "item"), false);
  } finally {
    ctx.client.close();
  }
});

test("Joe's session only: no session is 401 and a bot's bearer token never gets in", async () => {
  const ctx = await setup();
  try {
    assert.equal((await call(ctx, { cookie: "" })).status, 401);
    assert.equal((await call(ctx, { cookie: seal(SECRET, "other-session") })).status, 401);
    assert.equal((await call(ctx, { cookie: "", token: ctx.token })).status, 401);
    assert.equal((await call(ctx, { cookie: "", token: ctx.token, table: "principals" })).status, 401);
    // A bearer header is refused even alongside a good session.
    assert.equal((await call(ctx, { token: ctx.token })).status, 401);
    // The middleware sends a bearer-only request to the session check too, unlike /api/records.
    const env = { ...ENV, JOEHUB_ALLOWED_EMAIL: "owner@example.com" };
    const request = new Request("http://127.0.0.1/api/data/tables", { headers: { authorization: `Bearer ${ctx.token}` } });
    const decision = await decide(request, env, NOW);
    assert.notEqual(decision.type, "next");
  } finally {
    ctx.client.close();
  }
});

test("without libSQL configured the answer is 503 not connected", async () => {
  const result = await handleData({
    headers: new Headers({ cookie: `joehub_session=${COOKIE}` }),
    env: ENV,
    now: NOW,
    store: sessionStore(),
    limiter: null,
    ip: "203.0.113.41",
  });
  assert.equal(result.status, 503);
  assert.equal(result.body.detail, "not connected");
});

test("display helpers: friendly titles, ordering, range and card previews", () => {
  assert.equal(tableTitle("open_loops"), "Open Loops");
  assert.equal(tableTitle("sell_items"), "Sell Inventory");
  assert.equal(tableTitle("dream_items"), "Dream List");
  assert.equal(tableTitle("ideas"), "Ideas");
  assert.equal(tableTitle("budget_limits"), "Budget limits");
  assert.equal(tableTitle("tasks"), "tasks");
  const sorted = sortTables([{ name: "tasks" }, { name: "ideas" }, { name: "accounts" }, { name: "open_loops" }]).map((table) => table.name);
  assert.deepEqual(sorted, ["open_loops", "ideas", "accounts", "tasks"]);
  assert.equal(rangeLabel(0, 50, 120), "1–50 of 120");
  assert.equal(rangeLabel(100, 20, 120), "101–120 of 120");
  assert.equal(rangeLabel(0, 0, 0), "");
  const columns = ["id", "item", "status", "token_sha256", "notes", "created_at"].map((name) => ({ name, hidden: name === "token_sha256" }));
  assert.deepEqual(previewColumns(columns), ["item", "status", "notes"]);
});
