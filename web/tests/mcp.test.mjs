import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { createClient } from "@libsql/client";
import { decide } from "../lib/gate.mjs";
import { handleMcp, LIST_TASKS_CAP, MCP_ROLE_TOOLS } from "../lib/mcp.mjs";
import { mintRoleToken, revokeIngestToken } from "../scripts/ingest-token.mjs";
import { migrateLibsql } from "../scripts/libsql-migrate.mjs";

const NOW = Date.parse("2026-12-10T15:00:00.000Z");

function envSqlite() {
  return { JOEHUB_BACKEND_TASKS: "sqlite", VERCEL_ENV: "production" };
}

async function setup() {
  const client = createClient({ url: ":memory:" });
  await migrateLibsql({ client, url: ":memory:", test: true });
  const cato = await mintRoleToken(client, "task-writer", "Cato", new Date(NOW));
  const scout = await mintRoleToken(client, "role-finder", "Scout", new Date(NOW));
  return { client, cato, scout };
}

let nextId = 1;

async function rpc(ctx, method, params, { token, pathToken, env, limit, raw, notify = false, now = NOW } = {}) {
  const headers = new Headers({ "content-type": "application/json" });
  if (token) headers.set("authorization", `Bearer ${token}`);
  const message = { jsonrpc: "2.0", method };
  if (params !== undefined) message.params = params;
  if (!notify) message.id = nextId++;
  return handleMcp({
    rawBody: raw ?? JSON.stringify(message),
    headers,
    pathToken,
    env: env || envSqlite(),
    now,
    client: ctx.client,
    limit,
  });
}

async function call(ctx, token, name, args, options = {}) {
  const result = await rpc(ctx, "tools/call", { name, arguments: args }, { token, ...options });
  assert.equal(result.status, 200);
  return result.body.result;
}

function payload(result) {
  const text = result.content[0].text;
  const json = text.slice(text.indexOf("\n") + 1);
  return JSON.parse(json);
}

test("initialize echoes a supported protocol version and names the server", async () => {
  const ctx = await setup();
  try {
    const first = await rpc(ctx, "initialize", { protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "test" } }, { token: ctx.cato });
    assert.equal(first.status, 200);
    assert.equal(first.body.jsonrpc, "2.0");
    assert.equal(first.body.result.protocolVersion, "2025-03-26");
    assert.deepEqual(first.body.result.capabilities, { tools: {} });
    assert.equal(first.body.result.serverInfo.name, "joehub");
    const unknown = await rpc(ctx, "initialize", { protocolVersion: "1999-01-01" }, { token: ctx.cato });
    assert.equal(unknown.body.result.protocolVersion, "2025-06-18");
    const ping = await rpc(ctx, "ping", undefined, { token: ctx.cato });
    assert.deepEqual(ping.body.result, {});
  } finally {
    ctx.client.close();
  }
});

test("notifications answer 202 with no body, unknown methods -32601, batches are refused", async () => {
  const ctx = await setup();
  try {
    const note = await rpc(ctx, "notifications/initialized", undefined, { token: ctx.cato, notify: true });
    assert.equal(note.status, 202);
    assert.equal(note.body, null);
    const other = await rpc(ctx, "notifications/cancelled", { requestId: 1 }, { token: ctx.cato, notify: true });
    assert.equal(other.status, 202);
    const unknown = await rpc(ctx, "resources/list", undefined, { token: ctx.cato });
    assert.equal(unknown.body.error.code, -32601);
    const batch = await rpc(ctx, "ping", undefined, { token: ctx.cato, raw: JSON.stringify([{ jsonrpc: "2.0", id: 1, method: "ping" }]) });
    assert.equal(batch.status, 400);
    assert.match(batch.body.error.message, /Batches/);
    const broken = await rpc(ctx, "ping", undefined, { token: ctx.cato, raw: "{" });
    assert.equal(broken.status, 400);
    assert.equal(broken.body.error.code, -32700);
  } finally {
    ctx.client.close();
  }
});

test("a missing, bad or revoked token gets 401; the path token works and is never echoed", async () => {
  const ctx = await setup();
  try {
    const none = await rpc(ctx, "initialize", {});
    assert.equal(none.status, 401);
    assert.equal(none.body.error.message, "authentication required");
    const bad = await rpc(ctx, "tools/list", {}, { token: "jht_not-a-real-token" });
    assert.equal(bad.status, 401);
    const badPath = await rpc(ctx, "tools/list", {}, { pathToken: "jht_not-a-real-token" });
    assert.equal(badPath.status, 401);
    assert.doesNotMatch(JSON.stringify(badPath.body), /jht_/);
    const viaPath = await rpc(ctx, "tools/list", {}, { pathToken: ctx.cato });
    assert.equal(viaPath.status, 200);
    assert.equal(viaPath.body.result.tools.length, MCP_ROLE_TOOLS["task-writer"].length);
    await revokeIngestToken(ctx.client, "Cato", new Date(NOW));
    const revoked = await rpc(ctx, "tools/list", {}, { token: ctx.cato });
    assert.equal(revoked.status, 401);
  } finally {
    ctx.client.close();
  }
});

test("tools/list shows only the caller's role tools and other tools are not allowed", async () => {
  const ctx = await setup();
  try {
    assert.deepEqual(MCP_ROLE_TOOLS["task-writer"], ["add_task", "update_task", "list_tasks", "list_grocery", "add_grocery_item", "check_grocery_item", "add_journal_entry", "list_records", "save_records"]);
    const cato = await rpc(ctx, "tools/list", {}, { token: ctx.cato });
    assert.deepEqual(cato.body.result.tools.map((tool) => tool.name), ["add_task", "update_task", "list_tasks", "list_grocery", "add_grocery_item", "check_grocery_item", "add_journal_entry", "list_records", "save_records"]);
    const add = cato.body.result.tools.find((tool) => tool.name === "add_task");
    assert.deepEqual(add.inputSchema.required, ["title", "sourceId"]);
    const scout = await rpc(ctx, "tools/list", {}, { token: ctx.scout });
    assert.deepEqual(scout.body.result.tools.map((tool) => tool.name), ["post_roles", "list_records", "save_records"]);
    const refused = await call(ctx, ctx.scout, "add_task", { title: "Sample", sourceId: "scout:1" });
    assert.equal(refused.isError, true);
    assert.equal(refused.content[0].text, "not allowed");
    const unknown = await call(ctx, ctx.cato, "delete_everything", {});
    assert.equal(unknown.content[0].text, "not allowed");
    const tasks = await ctx.client.execute("SELECT COUNT(*) AS n FROM tasks WHERE source_id IS NOT NULL");
    assert.equal(Number(tasks.rows[0].n), 0);
  } finally {
    ctx.client.close();
  }
});

test("add_task saves a task, records the bot, and a repeat sourceId updates the same task", async () => {
  const ctx = await setup();
  try {
    const first = await call(ctx, ctx.cato, "add_task", {
      title: "Return the sample library book",
      dueDate: "2026-12-12",
      priority: "High",
      sourceId: "cato:sample-1",
    });
    assert.equal(first.isError, undefined);
    assert.match(first.content[0].text, /^Added the task/);
    const added = payload(first);
    assert.equal(added.updated, false);
    const again = await call(ctx, ctx.cato, "add_task", { title: "Return the sample book", status: "Doing", sourceId: "cato:sample-1" });
    assert.match(again.content[0].text, /^Updated the task/);
    assert.equal(payload(again).task.id, added.task.id);
    const rows = await ctx.client.execute({ sql: "SELECT id, body FROM tasks WHERE source_id = ?", args: ["cato:sample-1"] });
    assert.equal(rows.rows.length, 1);
    const body = JSON.parse(String(rows.rows[0].body));
    assert.equal(body.title, "Return the sample book");
    assert.equal(body.status, "Doing");
    assert.equal(body.dueDate, "2026-12-12");
    const activity = await ctx.client.execute("SELECT bot_name, action, detail, last_modified_by FROM bot_activity ORDER BY action");
    assert.deepEqual(
      activity.rows.map((row) => [row.bot_name, row.action, row.detail, row.last_modified_by]),
      [
        ["Cato", "mcp:add_task", `tasks:${added.task.id}`, "Cato"],
        ["Cato", "mcp:update_task", `tasks:${added.task.id}`, "Cato"],
      ],
    );
  } finally {
    ctx.client.close();
  }
});

test("add_task names bad fields and saves nothing", async () => {
  const ctx = await setup();
  try {
    const bad = await call(ctx, ctx.cato, "add_task", { title: "", dueDate: "12/12/2026", status: "Done", color: "red" });
    assert.equal(bad.isError, true);
    assert.deepEqual(payload(bad).fields, ["color", "dueDate", "sourceId", "status", "title"]);
    const noSource = await call(ctx, ctx.cato, "add_task", { title: "Sample" });
    assert.deepEqual(payload(noSource).fields, ["sourceId"]);
    const notObject = await call(ctx, ctx.cato, "add_task", "title");
    assert.deepEqual(payload(notObject).fields, ["arguments"]);
    const count = await ctx.client.execute("SELECT COUNT(*) AS n FROM tasks WHERE source_id IS NOT NULL");
    assert.equal(Number(count.rows[0].n), 0);
    const activity = await ctx.client.execute("SELECT COUNT(*) AS n FROM bot_activity");
    assert.equal(Number(activity.rows[0].n), 0);
  } finally {
    ctx.client.close();
  }
});

test("add_task files a project under a list with the same name", async () => {
  const ctx = await setup();
  try {
    await ctx.client.execute({
      sql: "INSERT INTO lists (id, name, color, created_at, updated_at) VALUES (?, ?, '', ?, ?)",
      args: ["list-home", "Home", NOW, NOW],
    });
    await call(ctx, ctx.cato, "add_task", { title: "Water the sample plant", project: "home", sourceId: "cato:plant" });
    const row = await ctx.client.execute({ sql: "SELECT body FROM tasks WHERE source_id = ?", args: ["cato:plant"] });
    assert.equal(JSON.parse(String(row.rows[0].body)).project, "list-home");
    const listed = payload(await call(ctx, ctx.cato, "list_tasks", {}));
    assert.equal(listed.tasks.find((task) => task.sourceId === "cato:plant").list, "Home");
  } finally {
    ctx.client.close();
  }
});

test("update_task changes a task found by sourceId and keeps Done for Joe", async () => {
  const ctx = await setup();
  try {
    await call(ctx, ctx.cato, "add_task", { title: "Book a sample appointment", sourceId: "cato:appt" });
    const changed = await call(ctx, ctx.cato, "update_task", { sourceId: "cato:appt", status: "Blocked", dueDate: "2026-12-20", notes: "" });
    assert.equal(changed.isError, undefined);
    assert.equal(payload(changed).task.status, "Blocked");
    assert.equal(payload(changed).task.dueDate, "2026-12-20");
    const done = await call(ctx, ctx.cato, "update_task", { sourceId: "cato:appt", status: "Done" });
    assert.equal(done.isError, true);
    assert.deepEqual(payload(done).fields, ["status"]);
    const missing = await call(ctx, ctx.cato, "update_task", { sourceId: "cato:nope", title: "Other" });
    assert.equal(missing.isError, true);
    assert.match(missing.content[0].text, /No task has that sourceId/);
    const empty = await call(ctx, ctx.cato, "update_task", { sourceId: "cato:appt" });
    assert.equal(empty.isError, true);
    const badDate = await call(ctx, ctx.cato, "update_task", { sourceId: "cato:appt", dueDate: "soon" });
    assert.deepEqual(payload(badDate).fields, ["dueDate"]);
    const row = await ctx.client.execute({ sql: "SELECT body FROM tasks WHERE source_id = ?", args: ["cato:appt"] });
    const body = JSON.parse(String(row.rows[0].body));
    assert.equal(body.status, "Blocked");
    assert.equal(body.dueDate, "2026-12-20");
  } finally {
    ctx.client.close();
  }
});

test("list_tasks returns open tasks, filters by due_by, and caps the count", async () => {
  const ctx = await setup();
  try {
    await call(ctx, ctx.cato, "add_task", { title: "Sample due soon", dueDate: "2026-12-11", sourceId: "cato:a" });
    await call(ctx, ctx.cato, "add_task", { title: "Sample due later", dueDate: "2026-12-30", sourceId: "cato:b" });
    await call(ctx, ctx.cato, "add_task", { title: "Sample due first", dueDate: "2026-12-09", sourceId: "cato:c" });
    await call(ctx, ctx.cato, "add_task", { title: "Sample no date", sourceId: "cato:d" });
    const id = (await ctx.client.execute({ sql: "SELECT id FROM tasks WHERE source_id = ?", args: ["cato:a"] })).rows[0].id;
    const { createSqliteStore } = await import("../lib/store-sqlite.mjs");
    await createSqliteStore({ client: ctx.client, env: envSqlite() }).completeTask(String(id), NOW);
    const all = payload(await call(ctx, ctx.cato, "list_tasks", {}));
    assert.equal(all.tasks.some((task) => task.title === "Sample due soon"), false);
    assert.equal(all.tasks.every((task) => task.status !== "Done"), true);
    const due = await call(ctx, ctx.cato, "list_tasks", { due_by: "2026-12-15" });
    assert.match(due.content[0].text, /^1 open task due by 2026-12-15/);
    assert.deepEqual(payload(due).tasks.map((task) => task.title), ["Sample due first"]);
    const bad = await call(ctx, ctx.cato, "list_tasks", { due_by: "tomorrow" });
    assert.deepEqual(payload(bad).fields, ["due_by"]);
    for (let index = 0; index < LIST_TASKS_CAP + 5; index += 1) {
      await ctx.client.execute({
        sql: "INSERT INTO tasks (id, body, status, created_at, completed_at, source_id) VALUES (?, ?, 'To do', ?, NULL, NULL)",
        args: [`bulk-${index}`, JSON.stringify({ id: `bulk-${index}`, title: `Bulk ${index}`, status: "To do", createdAt: NOW, updatedAt: NOW }), NOW],
      });
    }
    const capped = payload(await call(ctx, ctx.cato, "list_tasks", {}));
    assert.equal(capped.tasks.length, LIST_TASKS_CAP);
    assert.ok(capped.count > LIST_TASKS_CAP);
  } finally {
    ctx.client.close();
  }
});

test("task tools need Tasks on the hub database", async () => {
  const ctx = await setup();
  try {
    const off = await call(ctx, ctx.cato, "add_task", { title: "Sample", sourceId: "cato:off" }, { env: { VERCEL_ENV: "production" } });
    assert.equal(off.isError, true);
    assert.equal(off.content[0].text, "tasks not on the hub database yet");
    const listed = await rpc(ctx, "tools/list", {}, { token: ctx.cato, env: { VERCEL_ENV: "production" } });
    assert.equal(listed.body.result.tools.length, MCP_ROLE_TOOLS["task-writer"].length);
  } finally {
    ctx.client.close();
  }
});

test("the connector shares the per-bot rate limit and answers 429 with Retry-After", async () => {
  const ctx = await setup();
  try {
    assert.equal((await rpc(ctx, "ping", undefined, { token: ctx.cato, limit: 2 })).status, 200);
    assert.equal((await rpc(ctx, "ping", undefined, { token: ctx.cato, limit: 2 })).status, 200);
    const limited = await rpc(ctx, "ping", undefined, { token: ctx.cato, limit: 2 });
    assert.equal(limited.status, 429);
    assert.ok(limited.retryAfter >= 1);
    assert.equal((await rpc(ctx, "ping", undefined, { token: ctx.scout, limit: 2 })).status, 200);
  } finally {
    ctx.client.close();
  }
});

test("the session gate lets the connector through and the routes only POST", async () => {
  const env = { VERCEL_ENV: "production" };
  assert.equal((await decide(new Request("http://127.0.0.1/api/mcp"), env, NOW)).type, "next");
  assert.equal((await decide(new Request("http://127.0.0.1/api/mcp/jht_sample"), env, NOW)).type, "next");
  const sibling = await decide(new Request("http://127.0.0.1/api/mcpx"), env, NOW);
  assert.notEqual(sibling.type, "next");
  for (const file of ["../app/api/mcp/route.ts", "../app/api/mcp/[token]/route.ts"]) {
    const route = await readFile(new URL(file, import.meta.url), "utf8");
    assert.match(route, /export async function POST/);
    assert.match(route, /export async function GET\(\) \{\n  return mcpMethodNotAllowed\(\);/);
    assert.doesNotMatch(route, /console\./);
  }
  const shared = await readFile(new URL("../lib/mcp-route.ts", import.meta.url), "utf8");
  assert.doesNotMatch(shared, /console\./);
});
