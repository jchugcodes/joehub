import assert from "node:assert/strict";
import test from "node:test";
import { createClient } from "@libsql/client";
import { handleMcp, MCP_ROLE_TABLES } from "../lib/mcp.mjs";
import { RECORD_TABLES } from "../lib/records.mjs";
import { mintRoleToken } from "../scripts/ingest-token.mjs";
import { migrateLibsql } from "../scripts/libsql-migrate.mjs";

// The NR bot tables on the connector. Every name and amount here is made up.

const NOW = Date.parse("2026-12-15T15:00:00.000Z");
const ENV = { JOEHUB_LIBSQL_URL: "libsql://example.turso.io" };

async function setup() {
  const client = createClient({ url: ":memory:" });
  await migrateLibsql({ client, url: ":memory:", test: true });
  const tokens = {
    cato: await mintRoleToken(client, "task-writer", "Cato", new Date(NOW)),
    ledger: await mintRoleToken(client, "finance-writer", "Ledger", new Date(NOW)),
    scout: await mintRoleToken(client, "role-finder", "Scout", new Date(NOW)),
    sella: await mintRoleToken(client, "records", "Sella", new Date(NOW)),
  };
  return { client, tokens };
}

let nextId = 1;

async function call(ctx, who, name, args) {
  const headers = new Headers({ "content-type": "application/json", authorization: `Bearer ${ctx.tokens[who]}` });
  const result = await handleMcp({
    rawBody: JSON.stringify({ jsonrpc: "2.0", id: nextId++, method: "tools/call", params: { name, arguments: args } }),
    headers,
    env: ENV,
    now: NOW,
    client: ctx.client,
  });
  assert.equal(result.status, 200);
  return result.body.result;
}

function payload(result) {
  const text = result.content[0].text;
  return JSON.parse(text.slice(text.indexOf("\n") + 1));
}

test("every table a role is given exists", () => {
  for (const tables of Object.values(MCP_ROLE_TABLES)) for (const table of tables) assert.ok(RECORD_TABLES[table], table);
});

test("Cato adds and changes open loops, and the rows read back under his name", async () => {
  const ctx = await setup();
  try {
    const saved = await call(ctx, "cato", "save_records", { table: "open_loops", upsert: [{ item: "Return the sample library book", due: "2026-12-20" }] });
    assert.equal(saved.isError, undefined);
    assert.equal(payload(saved).added, 1);
    const id = payload(saved).ids[0];
    const changed = await call(ctx, "cato", "save_records", { table: "open_loops", upsert: [{ id, status: "Done" }] });
    assert.deepEqual({ added: payload(changed).added, changed: payload(changed).changed }, { added: 0, changed: 1 });
    const listed = payload(await call(ctx, "cato", "list_records", { table: "open_loops" }));
    assert.equal(listed.count, 1);
    assert.equal(listed.rows[0].status, "Done");
    assert.equal(listed.rows[0].item, "Return the sample library book");
    assert.equal(listed.rows[0].updated_by, "Cato");
    const log = await ctx.client.execute("SELECT bot_name, action, detail FROM bot_activity WHERE action = 'mcp:save_records'");
    assert.equal(log.rows.length, 2);
    assert.ok(log.rows.every((row) => !String(row.detail).includes("library")));
  } finally {
    ctx.client.close();
  }
});

test("each role reaches only its own tables; Ledger and Scout can leave open loops", async () => {
  const ctx = await setup();
  try {
    const ledgerOther = await call(ctx, "ledger", "list_records", { table: "ideas" });
    assert.equal(ledgerOther.isError, true);
    assert.match(ledgerOther.content[0].text, /not allowed/);
    const ledgerOwn = await call(ctx, "ledger", "save_records", { table: "budget_limits", upsert: [{ category: "Sample dining", monthly_limit_cents: 20_000 }] });
    assert.equal(ledgerOwn.isError, undefined);
    const scout = await call(ctx, "scout", "list_records", { table: "ideas" });
    assert.match(scout.content[0].text, /not allowed/);
    const scoutLoop = await call(ctx, "scout", "save_records", { table: "open_loops", upsert: [{ item: "Answer the sample recruiter", type: "Answer", bot: "Scout" }] });
    assert.equal(payload(scoutLoop).added, 1);
    const ledgerLoop = await call(ctx, "ledger", "save_records", { table: "open_loops", upsert: [{ item: "Check the sample card balance", type: "Do", bot: "Ledger" }] });
    assert.equal(payload(ledgerLoop).added, 1);
    const scoutBudget = await call(ctx, "scout", "save_records", { table: "budget_limits", upsert: [{ category: "Sample fun" }] });
    assert.match(scoutBudget.content[0].text, /not allowed/);
    const sella = await call(ctx, "sella", "save_records", { table: "sell_items", upsert: [{ item: "Sample lamp", asking_cents: 4_000, floor_cents: 3_000 }] });
    assert.equal(payload(sella).added, 1);
  } finally {
    ctx.client.close();
  }
});

test("bad rows save nothing and name the field; unknown tables and deletes are refused", async () => {
  const ctx = await setup();
  try {
    const bad = await call(ctx, "cato", "save_records", {
      table: "sell_items",
      upsert: [{ item: "Sample chair" }, { item: "Sample desk", asking_cents: 12.5 }],
    });
    assert.equal(bad.isError, true);
    assert.deepEqual(payload(bad).fields, ["upsert[1].asking_cents"]);
    assert.equal(payload(await call(ctx, "cato", "list_records", { table: "sell_items" })).count, 0);
    const missing = await call(ctx, "cato", "save_records", { table: "ideas", upsert: [{ category: "Sample" }] });
    assert.deepEqual(payload(missing).fields, ["upsert[0].idea"]);
    const unknown = await call(ctx, "cato", "list_records", { table: "principals" });
    assert.deepEqual(payload(unknown).fields, ["table"]);
    const del = await call(ctx, "cato", "save_records", { table: "ideas", upsert: [{ idea: "Sample" }], delete: ["x"] });
    assert.deepEqual(payload(del).fields, ["delete"]);
  } finally {
    ctx.client.close();
  }
});
