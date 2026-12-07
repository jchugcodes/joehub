"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { weekStart } from "../lib/finance.mjs";
import { historyRowHref, historyView } from "../lib/history-view.mjs";
import { txnAmount, txnLine } from "../lib/transactions-view.mjs";
import { Icon } from "./Icon";
import { LoadError } from "./Skeleton";

type Row = {
  id: string;
  payee: string;
  amountCents: number;
  date: string;
  category: string | null;
  type: string;
  meta: string;
  corrected: boolean;
  excluded?: boolean;
};
type Found = { today: string; hidden: string[]; total: number; rows: Row[] };
type Bucket = { slug: string; name: string; hidden: boolean };

const KINDS: [string, string][] = [
  ["expense", "Expense"],
  ["income", "Income"],
  ["transfer", "Transfer"],
  ["refund", "Refund"],
];

const SELECT = "min-h-11 min-w-0 flex-1 rounded-xl border border-line bg-page px-3 text-base text-ink outline-none focus:border-2 focus:border-ink";

/** Is a search or filter on? Transactions shows results instead of the week while it is. */
export function searchActive(q: string, bucket: string, kind: string) {
  return Boolean(q.trim() || bucket || kind);
}

/** Native history keeps the search in the URL without a server round trip; back still works from a row. */
function writeUrl(patch: (next: URLSearchParams) => void) {
  const next = new URLSearchParams(window.location.search);
  patch(next);
  for (const key of ["q", "bucket", "kind"]) if (!next.get(key)) next.delete(key);
  const query = next.toString();
  window.history.replaceState(null, "", query ? `/finance/transactions?${query}` : "/finance/transactions");
}

export function TransactionSearch({ q, bucket, kind, asOf, buckets, offline }: { q: string; bucket: string; kind: string; asOf: string; buckets: Bucket[]; offline: boolean }) {
  const [text, setText] = useState(q);
  const committed = useRef(q);
  const [found, setFound] = useState<(Found & { key: string }) | null>(null);
  const [failed, setFailed] = useState(false);
  const [revision, setRevision] = useState(0);
  const ticket = useRef(0);
  const active = searchActive(q, bucket, kind);
  const key = JSON.stringify([asOf, q.trim(), bucket, kind]);

  // Back and forward change the URL; the field follows unless the change is our own.
  useEffect(() => {
    if (q !== committed.current) {
      committed.current = q;
      setText(q);
    }
  }, [q]);

  // Typing settles for a moment before the URL (and the search) follow.
  useEffect(() => {
    if (text === committed.current) return;
    const timer = window.setTimeout(() => {
      committed.current = text;
      writeUrl((next) => next.set("q", text));
    }, 250);
    return () => window.clearTimeout(timer);
  }, [text]);

  const load = useCallback(async () => {
    const mine = ++ticket.current;
    const params = new URLSearchParams();
    if (asOf) params.set("asOf", asOf);
    if (q.trim()) params.set("q", q.trim());
    if (bucket) params.set("bucket", bucket);
    if (kind) params.set("kind", kind);
    const response = await fetch(`/api/finance/transactions?${params.toString()}`, { cache: "no-store" });
    if (!response.ok) throw new Error("search");
    const body = (await response.json()) as Found;
    if (mine !== ticket.current) return;
    setFound({ ...body, key });
    setFailed(false);
  }, [asOf, q, bucket, kind, key]);

  useEffect(() => {
    if (!active) {
      ticket.current += 1;
      return;
    }
    let gone = false;
    setFailed(false);
    void load().catch(() => {
      if (!gone) setFailed(true);
    });
    return () => {
      gone = true;
    };
  }, [active, load, revision]);

  function clearAll() {
    committed.current = "";
    setText("");
    writeUrl((next) => {
      next.delete("q");
      next.delete("bucket");
      next.delete("kind");
    });
  }

  function setFilter(name: "bucket" | "kind", value: string) {
    writeUrl((next) => next.set(name, value));
  }

  const current = found && found.key === key ? found : null;
  const hidden = new Set(current?.hidden || []);
  const view = current ? historyView(current.rows, hidden, current.today) : null;
  const state = !active ? "idle" : failed ? "error" : !current ? "loading" : current.rows.length ? "results" : "empty";

  return (
    <section className="px-5 pt-3" data-search={state}>
      <div className="relative">
        <Icon name="search" size={16} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-muted" />
        <input
          type="search"
          value={text}
          aria-label="Search transactions"
          placeholder="Search name, note, tag or amount"
          enterKeyHint="search"
          autoComplete="off"
          autoCapitalize="none"
          maxLength={80}
          disabled={offline}
          data-search-input=""
          className="min-h-11 w-full min-w-0 rounded-xl border border-line bg-page pl-9 pr-11 text-base text-ink outline-none focus:border-2 focus:border-ink disabled:opacity-40"
          onChange={(event) => setText(event.target.value)}
        />
        {text ? (
          <button type="button" aria-label="Clear search" data-search-clear="" className="absolute right-0 top-0 grid h-11 w-11 place-items-center text-muted" onClick={clearAll}>
            <Icon name="close" size={16} />
          </button>
        ) : null}
      </div>
      <div className="mt-2 flex gap-2">
        <select aria-label="Bucket" value={bucket} disabled={offline} className={SELECT} onChange={(event) => setFilter("bucket", event.target.value)}>
          <option value="">All buckets</option>
          {buckets.map((item) => (
            <option key={item.slug} value={item.slug}>
              {item.name}
            </option>
          ))}
          <option value="uncategorized">Uncategorized</option>
        </select>
        <select aria-label="Kind" value={kind} disabled={offline} className={SELECT} onChange={(event) => setFilter("kind", event.target.value)}>
          <option value="">All kinds</option>
          {KINDS.map(([value, label]) => (
            <option key={value} value={value}>
              {label}
            </option>
          ))}
        </select>
      </div>
      {state === "loading" ? (
        <p className="py-10 text-center text-body text-muted" role="status" aria-busy="true">
          Searching…
        </p>
      ) : null}
      {state === "error" ? <LoadError onRetry={() => setRevision((value) => value + 1)} /> : null}
      {state === "empty" ? (
        <div className="py-16 text-center" data-state="empty">
          <p className="text-body">No transactions match</p>
          <button type="button" data-search-reset="" className="mt-2 inline-flex min-h-11 items-center text-body font-medium text-accent" onClick={clearAll}>
            Clear search
          </button>
        </div>
      ) : null}
      {state === "results" && view && current ? (
        <div data-search-results={current.total}>
          <p className="mt-4 text-meta text-muted" data-search-count="">
            {current.total === 1 ? "1 transaction" : `${current.total} transactions`}
            {current.total > current.rows.length ? ` · newest ${current.rows.length} shown` : ""}
          </p>
          {view.months.map((month: { key: string; label: string; rows: Row[] }) => (
            <section key={month.key} className="mt-6" data-month={month.key}>
              <h3 className="text-meta text-muted">{month.label}</h3>
              <ul className="mt-1 border-t border-line">
                {month.rows.map((row) => (
                  <li key={row.id} className="border-b border-line">
                    <Link href={historyRowHref({ id: row.id, week: weekStart(row.date) }, asOf)} aria-label={`${row.payee}, ${row.date}`} data-txn={row.id} className="flex min-h-[60px] w-full min-w-0 items-center gap-3 py-2.5 text-ink">
                      <span className="min-w-0 flex-1">
                        <span className="flex items-baseline justify-between gap-3">
                          <span className="min-w-0 truncate text-body">{row.payee}</span>
                          <span className={`shrink-0 text-body font-medium tabular-nums ${row.amountCents > 0 ? "text-gain" : ""}`}>{txnAmount(row.amountCents)}</span>
                        </span>
                        <span className="mt-0.5 block truncate text-meta text-muted" data-txn-line="">
                          {row.date.slice(5).replace("-", "/")} · {txnLine(row, hidden)}
                        </span>
                      </span>
                      <Icon name="chevron" size={16} className="shrink-0 text-inactive" />
                    </Link>
                  </li>
                ))}
              </ul>
            </section>
          ))}
        </div>
      ) : null}
    </section>
  );
}
