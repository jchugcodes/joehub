import assert from "node:assert/strict";
import test from "node:test";
import { createClient } from "@libsql/client";
import { handleMcp, SHARED_BOTS } from "../lib/mcp.mjs";
import { createRuntime } from "../lib/store.mjs";
import { mintRoleToken } from "../scripts/ingest-token.mjs";
import { migrateLibsql } from "../scripts/libsql-migrate.mjs";

// One shared connector token for every bot: each call names its bot. Every name and id here is made up.

const NOW = Date.parse("2026-12-15T15:00:00.000Z");
const ENV = {
  JOEHUB_BACKEND_TASKS: "sqlite",
  JOEHUB_BACKEND_GROCERY: "sqlite",
  JOEHUB_BACKEND_FINANCE: "sqlite",
  JOEHUB_BACKEND_JOBS: "sqlite",
  JOEHUB_BACKEND_JOURNAL: "sqlite",
  JOEHUB_LIBSQL_URL: "libsql://example.turso.io",
};

async function setup() {
  const client = createClient({ url: ":memory:" });
  await migrateLibsql({ client, url: ":memory:", test: true });
  const token = await mintRoleToken(client, "bots", "Bots", new Date(NOW));
  const store = createRuntime(ENV, { sqliteClient: client }).store;
  return { client, token, store };
}

let nextId = 1;

async function rpc(ctx, method, params) {
  const headers = new Headers({ "content-type": "application/json", authorization: `Bearer ${ctx.token}` });
  const result = await handleMcp({ rawBody: JSON.stringify({ jsonrpc: "2.0", id: nextId++, method, params }), headers, env: ENV, now: NOW, client: ctx.client, appStore: ctx.store });
  assert.equal(result.status, 200);
  return result.body.result;
}

const call = (ctx, name, args) => rpc(ctx, "tools/call", { name, arguments: args });

function payload(result) {
  const text = result.content[0].text;
  return JSON.parse(text.slice(text.indexOf("\n") + 1));
}

test("the shared token lists every bot's tools, each asking which bot is calling", async () => {
  const ctx = await setup();
  try {
    const { tools } = await rpc(ctx, "tools/list", {});
    const names = tools.map((tool) => tool.name);
    for (const name of ["add_task", "save_transactions", "post_roles", "save_investments", "save_records"]) assert.ok(names.includes(name), name);
    assert.equal(new Set(names).size, names.length, "no tool twice");
    for (const tool of tools) {
      assert.equal(tool.inputSchema.required[0], "bot");
      assert.ok(tool.inputSchema.properties.bot.enum.length > 0);
    }
    assert.deepEqual(tools.find((tool) => tool.name === "post_roles").inputSchema.properties.bot.enum, ["Scout"]);
    assert.ok(Object.keys(SHARED_BOTS).includes("Cato"));
  } finally {
    ctx.client.close();
  }
});

test("a call runs as the named bot, in that bot's lane only", async () => {
  const ctx = await setup();
  try {
    const added = await call(ctx, "add_task", { bot: "cato", title: "Sample errand", sourceId: "cato:sample-1" });
    assert.equal(added.isError, undefined);
    const log = await ctx.client.execute("SELECT bot_name, action FROM bot_activity");
    assert.deepEqual(log.rows.map((row) => [String(row.bot_name), String(row.action)]), [["Cato", "mcp:add_task"]]);

    const wrongLane = await call(ctx, "add_task", { bot: "Scout", title: "Nope", sourceId: "scout:nope" });
    assert.equal(wrongLane.isError, true);
    assert.equal(wrongLane.content[0].text, "not allowed");

    const missing = await call(ctx, "add_task", { title: "Nope", sourceId: "x:nope" });
    assert.equal(missing.isError, true);
    assert.deepEqual(payload(missing).fields, ["bot"]);
    const stranger = await call(ctx, "add_task", { bot: "Mallory", title: "Nope", sourceId: "x:nope2" });
    assert.deepEqual(payload(stranger).fields, ["bot"]);

    const found = await call(ctx, "post_roles", { bot: "Scout", roles: [{ company: "Example Co", title: "Analyst (example)", link: "https://jobs.example.com/listing/1" }] });
    assert.equal(found.isError, undefined);
    const jobs = await ctx.store.listJobs();
    const job = (Array.isArray(jobs) ? jobs : jobs.jobs).find((item) => item.company === "Example Co");
    assert.equal(job.source.name, "Scout");
  } finally {
    ctx.client.close();
  }
});

test("Posty can leave an open loop and reach nothing else", async () => {
  const ctx = await setup();
  try {
    const loop = await call(ctx, "save_records", { bot: "Posty", table: "open_loops", upsert: [{ item: "Reply to the sample landlord email", type: "Answer", bot: "Posty" }] });
    assert.equal(loop.isError, undefined);
    assert.equal(payload(loop).added, 1);
    const ideas = await call(ctx, "list_records", { bot: "Posty", table: "ideas" });
    assert.equal(ideas.content[0].text, "not allowed");
    const task = await call(ctx, "add_task", { bot: "Posty", title: "Nope", sourceId: "posty:nope" });
    assert.equal(task.content[0].text, "not allowed");
  } finally {
    ctx.client.close();
  }
});
