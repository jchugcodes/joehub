// Notion retirement (NR): bring a Notion CSV export into JoeHub.
//
//   node scripts/notion-import.mjs --dir "<export>/Databases" records          # dry run: what would be written
//   node scripts/notion-import.mjs --dir "<export>/Databases" records --write  # upsert the five bot tables
//   node scripts/notion-import.mjs --dir "<export>/Databases" finance          # read-only Finance comparison
//
// Needs JOEHUB_LIBSQL_URL and JOEHUB_LIBSQL_AUTH_TOKEN in the environment (never in a file in the repo).
// `records` upserts by a stable id made from the table and the Notion title, so a re-run updates rather than duplicates.
// `finance` never writes. It prints what Notion has that the hub lacks, so Joe can decide what to add.
import { createHash } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { createClient } from "@libsql/client";
import { detroitYmd } from "../lib/finance.mjs";
import { localLibsqlUrl, readLibsqlConfig } from "../lib/libsql-config.mjs";
import { RECORD_TABLES } from "../lib/records.mjs";

const IMPORTER = "Notion import";
const MONTHS = ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"];

/** A hub balanceAsOf as a YYYY-MM-DD Detroit day: Ledger stores epoch ms, manual edits may store a date string. */
export function hubAsOfDay(value) {
  if (Number.isFinite(value)) return detroitYmd(value);
  const text = String(value ?? "").trim();
  if (/^\d+$/.test(text)) return detroitYmd(Number(text));
  return /^\d{4}-\d{2}-\d{2}/.test(text) ? text.slice(0, 10) : "";
}

/** RFC 4180 CSV: quoted fields, doubled quotes, CRLF or LF. Returns objects keyed by the header row. */
export function parseCsv(text) {
  const src = String(text).replace(/^﻿/, "");
  const rows = [];
  let row = [];
  let field = "";
  let quoted = false;
  for (let i = 0; i < src.length; i += 1) {
    const ch = src[i];
    if (quoted) {
      if (ch === '"' && src[i + 1] === '"') {
        field += '"';
        i += 1;
      } else if (ch === '"') quoted = false;
      else field += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ",") {
      row.push(field);
      field = "";
    } else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && src[i + 1] === "\n") i += 1;
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
    } else field += ch;
  }
  if (field !== "" || row.length) {
    row.push(field);
    rows.push(row);
  }
  const [header = [], ...body] = rows.filter((r) => r.some((cell) => cell !== ""));
  return body.map((cells) => Object.fromEntries(header.map((name, index) => [name.trim(), (cells[index] ?? "").trim()])));
}

/** "November 27, 2026" (Notion) or "2026-11-27" to "2026-11-27"; anything else is null. */
export function notionDate(value) {
  const text = String(value || "").trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(text)) return text;
  const match = /^([A-Za-z]+) (\d{1,2}), (\d{4})/.exec(text);
  if (!match) return null;
  const month = MONTHS.indexOf(match[1].toLowerCase());
  if (month < 0) return null;
  return `${match[3]}-${String(month + 1).padStart(2, "0")}-${match[2].padStart(2, "0")}`;
}

/** "$1,299.96" to 129996; blank or unreadable is null. Negative amounts keep their sign. */
export function notionCents(value) {
  const text = String(value || "").replace(/[$,\s]/g, "");
  if (!text || !/^-?\d+(\.\d{1,2})?$/.test(text)) return null;
  const negative = text.startsWith("-");
  const [whole, frac = ""] = text.replace("-", "").split(".");
  const cents = Number(whole) * 100 + Number(frac.padEnd(2, "0"));
  return negative ? -cents : cents;
}

/** Notion relation text "Bills & Utilities (Budget/Bills%20...md)" to "Bills & Utilities". */
export function relationName(value) {
  const text = String(value || "").trim();
  if (!text) return null;
  return text.replace(/\s*\([^()]*\.md\)\s*$/, "").trim() || null;
}

function text(value) {
  const out = String(value ?? "").trim();
  return out || null;
}

function stableId(table, title) {
  return `notion-${createHash("sha256").update(`${table}\n${title}`).digest("hex").slice(0, 24)}`;
}

// Each Notion database: its file name prefix, the hub table, and how one CSV row becomes one hub row.
export const NOTION_TABLES = [
  {
    file: "Open Loops",
    table: "open_loops",
    map: (r) => ({ item: text(r.Item), status: text(r.Status), type: text(r.Type), bot: text(r.Bot), priority: text(r.Priority), due: notionDate(r.Due), notes: text(r.Notes) }),
  },
  {
    file: "Sell Inventory",
    table: "sell_items",
    map: (r) => ({
      item: text(r.Item),
      category: text(r.Category),
      status: text(r.Status),
      platform: text(r.Platform),
      asking_cents: notionCents(r["Asking price"]),
      floor_cents: notionCents(r.Floor),
      listing_link: text(r["Listing link"]),
      sold_date: notionDate(r["Sold date"]),
      sold_cents: notionCents(r["Sold price"]),
      notes: text(r.Notes),
    }),
  },
  {
    file: "Dream List",
    table: "dream_items",
    map: (r) => ({ item: text(r.Item), group_name: text(r.Group), status: text(r.Status), est_cost_cents: notionCents(r["Est. Cost"]), est_range: text(r["Est. Range"]), notes: text(r.Notes) }),
  },
  {
    file: "Bustler · Idea Bank",
    table: "ideas",
    map: (r) => ({
      idea: text(r.Idea),
      category: text(r.Category),
      status: text(r.Status),
      summary: text(r.Summary),
      open_questions: text(r["Open questions"]),
      verdict: text(r.Verdict),
      added: notionDate(r.Added),
    }),
  },
  {
    file: "Budget",
    table: "budget_limits",
    map: (r) => ({
      category: text(r.Category),
      group_name: text(r.Group),
      parent: relationName(r["Parent item"]),
      // The Notion column is spelled "Montly Limit"; accept the corrected spelling too.
      monthly_limit_cents: notionCents(r["Montly Limit"] ?? r["Monthly Limit"]),
      yearly_limit_cents: notionCents(r["Yearly Limit"]),
      weekly_cap_cents: notionCents(r["Weekly Cap"]),
      notes: text(r.Notes),
    }),
  },
];

async function findCsv(dir, prefix) {
  const names = await readdir(dir);
  // Notion writes "<Name> <id>.csv" (current view) and "<Name> <id>_all.csv" (every row). Prefer _all.
  const pick = (suffix) => names.find((name) => name.startsWith(`${prefix} `) && /^[0-9a-f]{32}$/.test(name.slice(prefix.length + 1).replace(suffix, "")));
  const found = pick("_all.csv") || pick(".csv");
  return found ? path.join(dir, found) : null;
}

/** Reads every mapped database in the export into hub rows, dropping negative money and rows without a title. */
export async function readNotionRecords(dir) {
  const out = [];
  for (const spec of NOTION_TABLES) {
    const file = await findCsv(dir, spec.file);
    if (!file) {
      out.push({ ...spec, rows: [], missing: true });
      continue;
    }
    const required = RECORD_TABLES[spec.table].required;
    const rows = [];
    const seen = new Set();
    for (const raw of parseCsv(await readFile(file, "utf8"))) {
      const values = spec.map(raw);
      for (const [key, value] of Object.entries(values)) if (key.endsWith("_cents") && value != null && value < 0) values[key] = null;
      if (!values[required]) continue;
      let id = stableId(spec.table, values[required]);
      for (let n = 2; seen.has(id); n += 1) id = stableId(spec.table, `${values[required]}#${n}`);
      seen.add(id);
      rows.push({ id, values });
    }
    out.push({ ...spec, rows, missing: false });
  }
  return out;
}

/** Upserts the rows into the five tables in one transaction. Rows the hub already has are updated in place. */
export async function writeRecords(client, tables, now = Date.now()) {
  const tx = await client.transaction("write");
  const counts = {};
  try {
    for (const spec of tables) {
      counts[spec.table] = 0;
      for (const row of spec.rows) {
        const names = Object.keys(row.values);
        const cols = ["id", ...names, "created_at", "updated_at", "updated_by"];
        const updates = [...names, "updated_at", "updated_by"].map((name) => `${name} = excluded.${name}`);
        await tx.execute({
          sql: `INSERT INTO ${spec.table} (${cols.join(", ")}) VALUES (${cols.map(() => "?").join(", ")})
                ON CONFLICT(id) DO UPDATE SET ${updates.join(", ")}`,
          args: [row.id, ...names.map((name) => row.values[name]), now, now, IMPORTER],
        });
        counts[spec.table] += 1;
      }
    }
    await tx.commit();
  } catch (error) {
    await tx.rollback().catch(() => {});
    throw error;
  } finally {
    tx.close();
  }
  return counts;
}

function lastFour(value) {
  const match = /(\d{4})\D*$/.exec(String(value || ""));
  return match ? match[1] : "";
}

/** Read-only: what the Notion finance databases hold that the hub does not. Matching is loose on purpose. */
export async function compareFinance(dir, client) {
  const read = async (prefix) => {
    const file = await findCsv(dir, prefix);
    return file ? parseCsv(await readFile(file, "utf8")) : [];
  };
  const docs = await client.execute("SELECT entity, body FROM finance_docs");
  const hub = { transaction: [], account: [], bill: [] };
  for (const row of docs.rows) {
    const entity = String(row.entity);
    if (hub[entity]) hub[entity].push(JSON.parse(String(row.body)));
  }
  const blobs = await client.execute("SELECT key, body FROM finance_blobs WHERE key = 'goals'");
  const hubGoals = blobs.rows[0] ? JSON.parse(String(blobs.rows[0].body)) : [];

  // Transactions: same day and same absolute amount counts as a match, each hub row used once.
  const notionTxns = (await read("Transactions")).map((r) => ({ name: r.Name, date: notionDate(r.Date), cents: Math.abs(notionCents(r.Amount) ?? 0), type: r.Type }));
  const pool = new Map();
  for (const t of hub.transaction) {
    const key = `${t.date}|${Math.abs(Number(t.amountCents) || 0)}`;
    pool.set(key, (pool.get(key) || 0) + 1);
  }
  const missingTxns = [];
  for (const t of notionTxns) {
    const key = `${t.date}|${t.cents}`;
    if (pool.get(key) > 0) pool.set(key, pool.get(key) - 1);
    else missingTxns.push(t);
  }
  const notionDates = notionTxns.map((t) => t.date).filter(Boolean).sort();
  const first = notionDates[0];
  const last = notionDates[notionDates.length - 1];
  const hubOnly = [];
  for (const [key, left] of pool) {
    const [date] = key.split("|");
    if (left > 0 && first && date >= first && date <= last) hubOnly.push({ date, count: left });
  }

  // Accounts and loans: match by last four digits, then by name; report Notion balances that are newer.
  const notionAccounts = [
    ...(await read("Accounts")).map((r) => ({ name: r.Account, last4: r["Last 4"] || lastFour(r.Account), cents: notionCents(r.Balance), asOf: notionDate(r["As of"]), status: r.Status })),
    ...(await read("Loans")).map((r) => ({ name: `Loan ${r.Loan}`, last4: "", cents: notionCents(r.Balance), asOf: notionDate(r["As of"]), status: r.Status })),
  ];
  const accounts = notionAccounts.map((n) => {
    const match = hub.account.find((a) => (n.last4 && a.mask === n.last4) || String(a.name || "").toLowerCase() === String(n.name || "").toLowerCase());
    if (!match) return { ...n, hub: null };
    const hubAsOf = hubAsOfDay(match.balanceAsOf);
    return { ...n, hub: { name: match.name, cents: match.balanceCents, asOf: hubAsOf }, newer: Boolean(n.asOf && (!hubAsOf || n.asOf > hubAsOf)), differs: n.cents != null && n.cents !== match.balanceCents };
  });

  const hubBillNames = new Set(hub.bill.map((b) => String(b.name || "").toLowerCase()));
  const bills = (await read("Subscriptions & Bills")).map((r) => ({ name: r.Name, cents: notionCents(r.Amount), active: r.Active, inHub: hubBillNames.has(String(r.Name || "").toLowerCase()) }));
  const hubGoalNames = new Set(hubGoals.map((g) => String(g.name || g.title || "").toLowerCase()));
  const goals = (await read("Goals Funds")).map((r) => ({ name: r.Goal, inHub: hubGoalNames.has(String(r.Goal || "").toLowerCase()) }));

  return {
    transactions: { notion: notionTxns.length, hub: hub.transaction.length, range: [first, last], missingInHub: missingTxns, hubOnlyInRange: hubOnly },
    accounts: { notion: notionAccounts.length, hub: hub.account.length, unmatched: accounts.filter((a) => !a.hub), newerInNotion: accounts.filter((a) => a.hub && a.newer && a.differs) },
    bills: { notion: bills.length, hub: hub.bill.length, missingInHub: bills.filter((b) => !b.inHub) },
    goals: { notion: goals.length, hub: hubGoals.length, missingInHub: goals.filter((g) => !g.inHub) },
  };
}

export function parseArgs(argv) {
  const args = { dir: "", mode: "", write: false, test: false };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--dir") args.dir = argv[(i += 1)] || "";
    else if (arg === "--write") args.write = true;
    else if (arg === "--test") args.test = true;
    else if (arg === "records" || arg === "finance") args.mode = arg;
    else throw new Error(`unknown argument: ${arg}`);
  }
  if (!args.dir || !args.mode) throw new Error('usage: notion-import.mjs --dir "<export>/Databases" records|finance [--write]');
  if (args.mode === "finance" && args.write) throw new Error("finance is read-only; --write is not allowed");
  return args;
}

export async function run(argv, env, log = (line) => process.stdout.write(`${line}\n`)) {
  const args = parseArgs(argv);
  const { url, authToken } = readLibsqlConfig(env);
  if (!url) throw new Error("refusing to run: JOEHUB_LIBSQL_URL is missing");
  if (!args.test && localLibsqlUrl(url)) throw new Error("refusing to run: :memory: and file: URLs need --test");
  const client = createClient({ url, ...(authToken ? { authToken } : {}) });
  try {
    if (args.mode === "finance") {
      log(JSON.stringify(await compareFinance(args.dir, client), null, 2));
      return;
    }
    const tables = await readNotionRecords(args.dir);
    for (const spec of tables) log(`${spec.table}: ${spec.missing ? "no CSV found" : `${spec.rows.length} rows`}`);
    if (!args.write) {
      log("Dry run. Add --write to save.");
      return;
    }
    const counts = await writeRecords(client, tables);
    for (const spec of tables) {
      const found = await client.execute(`SELECT count(*) AS n FROM ${spec.table}`);
      log(`${spec.table}: wrote ${counts[spec.table]}, table now has ${Number(found.rows[0].n)}`);
    }
  } finally {
    client.close();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  run(process.argv.slice(2), process.env).catch((error) => {
    process.stderr.write(`${error instanceof Error ? error.message : "notion import failed"}\n`);
    process.exitCode = 1;
  });
}
