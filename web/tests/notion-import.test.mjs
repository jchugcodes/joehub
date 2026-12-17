import assert from "node:assert/strict";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { createClient } from "@libsql/client";
import { compareFinance, hubAsOfDay, notionCents, notionDate, parseArgs, parseCsv, readNotionRecords, relationName, writeRecords } from "../scripts/notion-import.mjs";
import { migrateLibsql } from "../scripts/libsql-migrate.mjs";

const ID = "0123456789abcdef0123456789abcdef";

async function exportDir() {
  const dir = await mkdtemp(path.join(tmpdir(), "notion-"));
  await writeFile(path.join(dir, `Open Loops ${ID}_all.csv`), '﻿Item,Bot,Due,Notes,Priority,Status,Type\n"Decide on the sample, ""big"" one",Cela,"November 27, 2026","Line one\nline two",High,Open,Decide\nSecond loop,Ledger,,,Low,Open,Do\n');
  await writeFile(path.join(dir, `Budget ${ID}_all.csv`), "Category,Group,Montly Limit,Notes,Parent item,Weekly Cap,Yearly Limit\nSample Snacks,Variable spending,$108.33,,Variable Spending (Budget/Variable%20Spending%20abc.md),$25.00,\"$1,299.96\"\n");
  await writeFile(path.join(dir, `Transactions ${ID}_all.csv`), 'Name,Amount,Category,Date,Type\nSample Cafe,$7.63,Dining Out,"October 4, 2026",Expense\nSample Shop,$12.00,Shopping,"October 5, 2026",Expense\n');
  return dir;
}

async function db() {
  const client = createClient({ url: ":memory:" });
  await migrateLibsql({ client, url: ":memory:", test: true });
  return client;
}

test("parses Notion CSV values", () => {
  assert.deepEqual(parseCsv('a,b\n"x, ""y""",2\r\n'), [{ a: 'x, "y"', b: "2" }]);
  assert.equal(notionDate("November 27, 2026"), "2026-11-27");
  assert.equal(notionDate("soon"), null);
  assert.equal(notionCents("$1,299.96"), 129996);
  assert.equal(notionCents("$0.5"), 50);
  assert.equal(notionCents(""), null);
  assert.equal(relationName("Bills & Utilities (Budget/Bills%20x.md)"), "Bills & Utilities");
});

test("maps the export and writes it twice without duplicates", async () => {
  const dir = await exportDir();
  const tables = await readNotionRecords(dir);
  const loops = tables.find((t) => t.table === "open_loops");
  assert.equal(loops.rows.length, 2);
  assert.equal(loops.rows[0].values.due, "2026-11-27");
  assert.equal(loops.rows[0].values.notes, "Line one\nline two");
  const budget = tables.find((t) => t.table === "budget_limits");
  assert.deepEqual(
    { ...budget.rows[0].values },
    { category: "Sample Snacks", group_name: "Variable spending", parent: "Variable Spending", monthly_limit_cents: 10833, yearly_limit_cents: 129996, weekly_cap_cents: 2500, notes: null },
  );
  assert.equal(tables.find((t) => t.table === "ideas").missing, true);

  const client = await db();
  await writeRecords(client, tables, 1000);
  await writeRecords(client, tables, 2000);
  const rows = (await client.execute("SELECT item, updated_by, created_at, updated_at FROM open_loops ORDER BY item")).rows;
  assert.equal(rows.length, 2);
  assert.equal(rows[0].updated_by, "Notion import");
  assert.equal(Number(rows[0].updated_at), 2000);
});

test("finance comparison reads only and reports what the hub lacks", async () => {
  const dir = await exportDir();
  const client = await db();
  await client.execute({
    sql: "INSERT INTO finance_docs (entity, web_id, body) VALUES ('transaction', 't1', ?)",
    args: [JSON.stringify({ id: "t1", payee: "Sample Cafe", date: "2026-10-04", amountCents: -763, type: "expense" })],
  });
  const before = (await client.execute("SELECT count(*) AS n FROM finance_docs")).rows[0].n;
  const result = await compareFinance(dir, client);
  assert.equal(result.transactions.notion, 2);
  assert.deepEqual(result.transactions.missingInHub.map((t) => t.name), ["Sample Shop"]);
  assert.equal((await client.execute("SELECT count(*) AS n FROM finance_docs")).rows[0].n, before);
});

test("finance mode refuses --write", () => {
  assert.throws(() => parseArgs(["--dir", "x", "finance", "--write"]), /read-only/);
  assert.throws(() => parseArgs(["records"]), /usage/);
});

test("hubAsOfDay reads Ledger's epoch ms and date strings as Detroit days", () => {
  // 2026-12-02 03:30 UTC is still Dec 1 in Detroit.
  assert.equal(hubAsOfDay(Date.UTC(2026, 11, 2, 3, 30)), "2026-12-01");
  assert.equal(hubAsOfDay(String(Date.UTC(2026, 11, 2, 18))), "2026-12-02");
  assert.equal(hubAsOfDay("2026-11-20T10:00:00Z"), "2026-11-20");
  assert.equal(hubAsOfDay(null), "");
  assert.equal(hubAsOfDay("soon"), "");
});
