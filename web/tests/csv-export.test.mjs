import assert from "node:assert/strict";
import test from "node:test";
import { exportRange, raw, toCsv, transactionsCsv } from "../lib/csv-export.mjs";
import { handleFinanceExport } from "../lib/api.mjs";
import { installMemoryFinance, SEED_ACCOUNTS, SEED_CATEGORIES } from "../lib/finance.mjs";
import { createLimiter } from "../lib/ratelimit.mjs";
import { createStore, login } from "../lib/sessions.mjs";

const NOW = Date.parse("2026-12-07T17:00:00Z");
const env = { JOEHUB_DEV_AUTH: "1", JOEHUB_SESSION_SECRET: "csv-export-secret-value", NODE_ENV: "development" };

function row(id, payee, date, extra = {}) {
  return { id, payee, date, category: "groceries", type: "expense", amountCents: -1250, createdAt: 1, ...extra };
}

function lines(csv) {
  return csv.split("\r\n").slice(0, -1);
}

test("toCsv quotes commas, quotes and newlines", () => {
  const csv = toCsv([["a,b", 'say "hi"', "two\nlines", "plain", null]]);
  assert.equal(csv, '"a,b","say ""hi""","two\nlines",plain,\r\n');
});

test("toCsv guards formula starts but leaves raw numbers alone", () => {
  const csv = toCsv([["=SUM(A1)", "+1", "-x", "@cmd", "\tTab", "safe", raw("-12.50")]]);
  assert.equal(csv, "'=SUM(A1),'+1,'-x,'@cmd,'\tTab,safe,-12.50\r\n");
});

test("transactionsCsv writes the header, signed amounts, bucket and account names", () => {
  const txns = [
    row("a", "Corner, Deli", "2026-11-09"),
    row("b", "Payroll", "2026-11-10", { type: "income", category: null, amountCents: 235_000, accountId: "acct-checking" }),
    row("c", "=HYPERLINK(1)", "2026-11-08", { category: null }),
  ];
  const out = lines(transactionsCsv(txns, SEED_ACCOUNTS, { categories: SEED_CATEGORIES }));
  assert.equal(out[0], "date,name,amount,kind,bucket,account,note,tags,excluded,reviewed,corrected");
  assert.equal(out[1], "2026-11-10,Payroll,2350.00,income,,Everyday checking,,,no,no,no");
  assert.equal(out[2], '2026-11-09,"Corner, Deli",-12.50,expense,Groceries,,,,no,no,no');
  assert.equal(out[3], "2026-11-08,'=HYPERLINK(1),-12.50,expense,Uncategorized,,,,no,no,no");
});

test("transactionsCsv shows corrected values and the flags", () => {
  const txns = [
    row("a", "Raw name", "2026-11-09", {
      correction: { payee: "Fixed name", amountCents: -2000, category: "transport" },
      excluded: true,
      reviewed: true,
      note: "line one\nline two",
      tags: ["trip", "work"],
    }),
  ];
  const out = transactionsCsv(txns, [], { categories: SEED_CATEGORIES });
  assert.equal(out, 'date,name,amount,kind,bucket,account,note,tags,excluded,reviewed,corrected\r\n2026-11-09,Fixed name,-20.00,expense,Gas & Transport,,"line one\nline two",trip; work,yes,yes,yes\r\n');
});

test("transactionsCsv filters by an inclusive date range", () => {
  const txns = [row("a", "One", "2026-11-01"), row("b", "Two", "2026-11-15"), row("c", "Three", "2026-11-30")];
  const names = (options) => lines(transactionsCsv(txns, [], options)).slice(1).map((line) => line.split(",")[1]);
  assert.deepEqual(names({}), ["Three", "Two", "One"]);
  assert.deepEqual(names({ from: "2026-11-15" }), ["Three", "Two"]);
  assert.deepEqual(names({ to: "2026-11-15" }), ["Two", "One"]);
  assert.deepEqual(names({ from: "2026-11-02", to: "2026-11-29" }), ["Two"]);
});

test("exportRange rejects bad or backwards dates", () => {
  assert.equal(exportRange(new URLSearchParams("from=2026-02-30")).field, "from");
  assert.equal(exportRange(new URLSearchParams("to=nope")).field, "to");
  assert.equal(exportRange(new URLSearchParams("from=2026-11-10&to=2026-11-01")).field, "from");
  assert.deepEqual(exportRange(new URLSearchParams("")), { from: "", to: "" });
});

test("the export route handler returns a CSV file, and a 401 without a session", async () => {
  const store = createStore();
  installMemoryFinance(store);
  const session = login({ username: "synthetic", password: "synthetic", device_label: "csv" }, env, store, NOW);
  const headers = new Headers({ cookie: `joehub_session=${session.cookie}` });
  const url = "http://127.0.0.1/api/finance/export.csv";
  const ok = await handleFinanceExport(headers, env, store, createLimiter(60), NOW, "direct", url);
  assert.equal(ok.status, 200);
  assert.equal(ok.filename, "joehub-transactions-2026-12-07.csv");
  const out = lines(ok.csv);
  assert.equal(out[0], "date,name,amount,kind,bucket,account,note,tags,excluded,reviewed,corrected");
  assert.ok(out.some((line) => line.startsWith("2026-11-10,Joe's Pizza,-32.40,expense,Dining Out,Everyday checking")));
  assert.ok(out.some((line) => line.includes("Shell (example),-22.18,expense,Gas & Transport,Everyday card")));

  const ranged = await handleFinanceExport(headers, env, store, createLimiter(60), NOW, "direct", `${url}?from=2026-11-10&to=2026-11-10`);
  assert.ok(lines(ranged.csv).slice(1).every((line) => line.startsWith("2026-11-10,")));

  const bad = await handleFinanceExport(headers, env, store, createLimiter(60), NOW, "direct", `${url}?from=bad`);
  assert.equal(bad.status, 400);
  assert.equal(bad.csv, undefined);

  const anonymous = await handleFinanceExport(new Headers(), env, store, createLimiter(60), NOW, "direct", url);
  assert.equal(anonymous.status, 401);
  assert.equal(anonymous.csv, undefined);
});
