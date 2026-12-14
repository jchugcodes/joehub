"use client";

import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { Wordmark } from "./Brand";
import { Icon } from "./Icon";
import { OverlayPanel } from "./OverlayPanel";
import { Block, TextLine } from "./Skeleton";
import { useSkeletonPhase } from "./SkeletonHold";
import { cellText, countLabel, isBotTable, previewColumns, rangeLabel, tableTitle } from "../lib/data-display.mjs";

// DV: a read-only look at every table in the hub. No control here changes data.

type TableInfo = { name: string; rows: number };
type Column = { name: string; hidden: boolean };
type Row = Record<string, unknown>;
type Page = { name: string; columns: Column[]; rows: Row[]; total: number; offset: number; limit: number };
type Problem = "" | "offline-db" | "missing" | "error";

const LIMIT = 50;

async function getJson(url: string): Promise<{ ok: true; body: any } | { ok: false; problem: Problem }> {
  let response: Response;
  try {
    response = await fetch(url, { cache: "no-store", headers: { accept: "application/json" } });
  } catch {
    return { ok: false, problem: "error" };
  }
  if (response.ok) return { ok: true, body: await response.json() };
  if (response.status === 404) return { ok: false, problem: "missing" };
  if (response.status === 503) {
    const body = await response.json().catch(() => null);
    if (body && body.detail === "not connected") return { ok: false, problem: "offline-db" };
  }
  return { ok: false, problem: "error" };
}

function tableFromUrl() {
  if (typeof window === "undefined") return "";
  return new URLSearchParams(window.location.search).get("table") || "";
}

function NotConnected() {
  return (
    <div className="reveal px-5 py-16 text-center" data-state="not-connected">
      <p className="text-body text-ink">Database not connected</p>
      <p className="mx-auto mt-2 max-w-[320px] text-meta text-muted">Tables show here once the hub&rsquo;s database is set up.</p>
    </div>
  );
}

function Problem({ problem, onRetry }: { problem: Problem; onRetry: () => void }) {
  if (problem === "offline-db") return <NotConnected />;
  if (problem === "missing") {
    return (
      <div className="reveal px-5 py-16 text-center" data-state="missing">
        <p className="text-body text-ink">That table isn&rsquo;t in the database.</p>
      </div>
    );
  }
  return (
    <div className="reveal px-5 py-16 text-center" data-state="error">
      <p className="text-body">Couldn&rsquo;t load.</p>
      <button type="button" onClick={onRetry} className="mx-auto mt-6 flex h-11 w-full max-w-[280px] items-center justify-center rounded-2xl bg-brand text-body font-medium text-on-brand">
        Retry
      </button>
    </div>
  );
}

function ListSkeleton() {
  return (
    <div data-skeleton="data-tables" aria-busy="true" className="px-5 pt-6 lg:max-w-[600px]">
      <TextLine height={12} width={72} />
      <ul className="card mt-3 divide-y divide-line overflow-hidden">
        {Array.from({ length: 6 }, (_, index) => (
          <li key={index} className="flex min-h-14 items-center gap-3 px-4">
            <TextLine height={13} width="45%" />
            <span className="ml-auto">
              <TextLine height={13} width={48} />
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

function RowsSkeleton({ wide }: { wide: boolean }) {
  if (wide) {
    return (
      <div data-skeleton="data-rows" aria-busy="true" className="card mx-5 mt-5 divide-y divide-line overflow-hidden">
        {Array.from({ length: 8 }, (_, index) => (
          <div key={index} className="flex h-11 items-center gap-6 px-4">
            <TextLine height={13} width="18%" />
            <TextLine height={13} width="24%" />
            <TextLine height={13} width="16%" />
            <TextLine height={13} width="20%" />
          </div>
        ))}
      </div>
    );
  }
  return (
    <div data-skeleton="data-rows" aria-busy="true" className="space-y-3 px-5 pt-5">
      {Array.from({ length: 4 }, (_, index) => (
        <div key={index} className="card space-y-2 px-4 py-3">
          <TextLine height={13} width="60%" />
          <TextLine height={12} width="40%" />
          <Block height={12} width="50%" radius={6} className="block" />
        </div>
      ))}
    </div>
  );
}

function Cell({ value, hidden }: { value: unknown; hidden: boolean }) {
  if (hidden) return <span className="italic text-muted">hidden</span>;
  const text = cellText(value);
  if (!text) return <span className="text-muted">&mdash;</span>;
  return <>{text}</>;
}

function TableList({ tables, onOpen }: { tables: TableInfo[]; onOpen: (name: string) => void }) {
  const bots = tables.filter((table) => isBotTable(table.name));
  const rest = tables.filter((table) => !isBotTable(table.name));
  const group = (label: string, items: TableInfo[]) =>
    items.length ? (
      <section className="pt-6" aria-label={label}>
        <h2 className="text-meta text-muted">{label}</h2>
        <ul className="card mt-2 divide-y divide-line overflow-hidden">
          {items.map((table) => (
            <li key={table.name}>
              <button type="button" data-table={table.name} onClick={() => onOpen(table.name)} className="flex min-h-14 w-full items-center gap-3 px-4 py-2 text-left">
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-body text-ink">{tableTitle(table.name)}</span>
                  {isBotTable(table.name) ? <span className="block truncate text-meta text-muted">{table.name}</span> : null}
                </span>
                <span className="shrink-0 text-meta tabular-nums text-muted" data-row-count={table.rows}>
                  {countLabel(table.rows)}
                </span>
                <Icon name="chevron" size={18} className="shrink-0 text-muted" />
              </button>
            </li>
          ))}
        </ul>
      </section>
    ) : null;
  if (!tables.length) {
    return (
      <p className="reveal px-5 py-16 text-center text-body" data-state="empty">
        No tables yet.
      </p>
    );
  }
  return (
    <div className="reveal px-5 lg:max-w-[600px]" data-tables={tables.length}>
      {group("Bot tables", bots)}
      {group("All other tables", rest)}
    </div>
  );
}

function RowsTable({ page, selected, onOpen }: { page: Page; selected: number; onOpen: (index: number) => void }) {
  return (
    <div className="card mx-5 mt-5 overflow-x-auto" data-layout="table">
      <table className="w-max min-w-full border-collapse text-left text-meta">
        <thead>
          <tr className="border-b border-line">
            {page.columns.map((column) => (
              <th key={column.name} scope="col" className="whitespace-nowrap px-4 py-2.5 font-medium text-muted">
                {column.name}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {page.rows.map((row, index) => (
            <tr
              key={index}
              data-row={index}
              tabIndex={0}
              aria-selected={selected === index}
              onClick={() => onOpen(index)}
              onKeyDown={(event) => {
                if (event.key === "Enter" || event.key === " ") {
                  event.preventDefault();
                  onOpen(index);
                }
              }}
              className={`cursor-pointer border-b border-line last:border-b-0 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-[var(--ink)] ${selected === index ? "row-selected" : ""}`}
            >
              {page.columns.map((column) => (
                <td key={column.name} className="h-11 max-w-[240px] truncate whitespace-nowrap px-4 text-ink">
                  <Cell value={row[column.name]} hidden={column.hidden} />
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function RowCards({ page, onOpen }: { page: Page; onOpen: (index: number) => void }) {
  const preview: string[] = previewColumns(page.columns);
  return (
    <ul className="space-y-3 px-5 pt-5" data-layout="cards">
      {page.rows.map((row, index) => (
        <li key={index}>
          <button type="button" data-row={index} onClick={() => onOpen(index)} className="card flex w-full min-w-0 items-center gap-3 px-4 py-3 text-left">
            <span className="min-w-0 flex-1">
              {preview.map((name, at) => (
                <span key={name} className={`block truncate ${at === 0 ? "text-body text-ink" : "text-meta text-muted"}`}>
                  {at === 0 ? null : <span>{name}: </span>}
                  <Cell value={row[name]} hidden={false} />
                </span>
              ))}
            </span>
            <Icon name="chevron" size={18} className="shrink-0 text-muted" />
          </button>
        </li>
      ))}
    </ul>
  );
}

function RowDetail({ page, row }: { page: Page; row: Row }) {
  return (
    <div className="px-4 pb-8 pt-4">
      <dl className="card divide-y divide-line overflow-hidden">
        {page.columns.map((column) => (
          <div key={column.name} className="px-4 py-3" data-field={column.name}>
            <dt className="text-meta text-muted">{column.name}</dt>
            <dd className="mt-0.5 whitespace-pre-wrap break-words text-body text-ink">
              <Cell value={row[column.name]} hidden={column.hidden} />
            </dd>
          </div>
        ))}
      </dl>
    </div>
  );
}

export function DataViewer() {
  const router = useRouter();
  const [wide, setWide] = useState(false);
  const [table, setTable] = useState("");
  const [tables, setTables] = useState<TableInfo[] | null>(null);
  const [listProblem, setListProblem] = useState<Problem>("");
  const [page, setPage] = useState<Page | null>(null);
  const [rowsProblem, setRowsProblem] = useState<Problem>("");
  const [rowsPending, setRowsPending] = useState(false);
  const [offset, setOffset] = useState(0);
  const [selected, setSelected] = useState(-1);
  const loadId = useRef(0);
  const pushed = useRef(false);

  const listPending = !tables && !listProblem;
  const list = useSkeletonPhase(true, "", listPending, false, Boolean(listProblem));
  const rows = useSkeletonPhase(true, "", rowsPending && !page, false, Boolean(rowsProblem));
  const restartRows = rows.restart;

  useEffect(() => {
    const media = window.matchMedia("(min-width: 1024px)");
    const apply = () => setWide(media.matches);
    apply();
    media.addEventListener("change", apply);
    return () => media.removeEventListener("change", apply);
  }, []);

  const loadTables = useCallback(async () => {
    setListProblem("");
    const result = await getJson("/api/data/tables");
    if (result.ok) setTables(Array.isArray(result.body.tables) ? result.body.tables : []);
    else setListProblem(result.problem);
  }, []);

  const loadRows = useCallback(async (name: string, from: number) => {
    const id = ++loadId.current;
    setRowsProblem("");
    setRowsPending(true);
    const result = await getJson(`/api/data/tables/${encodeURIComponent(name)}?offset=${from}&limit=${LIMIT}`);
    if (id !== loadId.current) return;
    setRowsPending(false);
    if (result.ok) {
      setPage(result.body as Page);
      setOffset(from);
    } else {
      setPage(null);
      setRowsProblem(result.problem);
    }
  }, []);

  const show = useCallback(
    (name: string) => {
      setTable(name);
      setSelected(-1);
      setPage(null);
      setOffset(0);
      if (name) {
        restartRows();
        void loadRows(name, 0);
      } else {
        void loadTables();
      }
    },
    [loadRows, loadTables, restartRows],
  );

  // The open table lives in ?table=, so the phone's back gesture returns to the list.
  useEffect(() => {
    const first = tableFromUrl();
    if (first) show(first);
    else void loadTables();
    const onPop = () => {
      pushed.current = false;
      show(tableFromUrl());
    };
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
    // Runs once on mount.
  }, []);

  function open(name: string) {
    window.history.pushState(null, "", `?table=${encodeURIComponent(name)}`);
    pushed.current = true;
    show(name);
  }

  function back() {
    if (table) {
      if (pushed.current) window.history.back();
      else {
        window.history.replaceState(null, "", window.location.pathname);
        show("");
      }
      return;
    }
    router.push("/more/settings");
  }

  function turn(next: number) {
    setSelected(-1);
    void loadRows(table, Math.max(0, next));
  }

  const listBones = list.phase === "skeleton";
  const rowBones = rows.phase === "skeleton";
  const row = page && selected >= 0 ? page.rows[selected] : null;
  const range = page ? rangeLabel(offset, page.rows.length, page.total) : "";

  const header = (
    <header className="pt-3">
      <p className="px-5 text-meta text-muted">
        <Wordmark />
      </p>
      <div className="flex items-center pl-2 pr-5">
        <button type="button" aria-label="Back" className="inline-flex h-11 w-11 shrink-0 items-center justify-center" onClick={back}>
          <Icon name="back" size={20} />
        </button>
        <h1 className="min-w-0 truncate text-title font-medium" data-title>
          {table ? tableTitle(table) : "Data"}
        </h1>
      </div>
      {table ? (
        <p className="px-5 text-meta text-muted" data-subtitle>
          {isBotTable(table) ? `${table} · ` : ""}
          {page ? countLabel(page.total) : " "} · read-only
        </p>
      ) : (
        <p className="px-5 text-meta text-muted">Every table in the hub, read-only.</p>
      )}
    </header>
  );

  let body: ReactNode = null;
  if (!table) {
    if (listBones) body = <ListSkeleton />;
    else if (listProblem && list.phase === "error") body = <Problem problem={listProblem} onRetry={() => { list.restart(); void loadTables(); }} />;
    else if (tables && list.phase === "ready") body = <TableList tables={tables} onOpen={open} />;
  } else if (rowBones) {
    body = <RowsSkeleton wide={wide} />;
  } else if (rowsProblem && rows.phase !== "pending" && rows.phase !== "skeleton") {
    body = <Problem problem={rowsProblem} onRetry={() => { rows.restart(); void loadRows(table, offset); }} />;
  } else if (page && !page.rows.length && page.total === 0) {
    body = (
      <p className="reveal px-5 py-16 text-center text-body" data-state="empty">
        No rows yet.
      </p>
    );
  } else if (page) {
    body = (
      <div className={`reveal transition-opacity duration-quick ${rowsPending ? "opacity-60" : ""}`} aria-busy={rowsPending || undefined}>
        {wide ? <RowsTable page={page} selected={selected} onOpen={setSelected} /> : <RowCards page={page} onOpen={setSelected} />}
        <nav aria-label="Pages" className="flex items-center gap-2 px-5 pt-4">
          <span className="min-w-0 flex-1 text-meta tabular-nums text-muted" data-range>
            {range}
          </span>
          <button
            type="button"
            data-page="prev"
            disabled={offset === 0 || rowsPending}
            onClick={() => turn(offset - LIMIT)}
            className="inline-flex h-11 min-w-11 items-center justify-center rounded-xl border border-line bg-surface px-4 text-body font-medium disabled:opacity-40"
          >
            Prev
          </button>
          <button
            type="button"
            data-page="next"
            disabled={offset + page.rows.length >= page.total || rowsPending}
            onClick={() => turn(offset + LIMIT)}
            className="inline-flex h-11 min-w-11 items-center justify-center rounded-xl border border-line bg-surface px-4 text-body font-medium disabled:opacity-40"
          >
            Next
          </button>
        </nav>
      </div>
    );
  }

  const panel = (panelWide: boolean) =>
    page && row ? (
      <OverlayPanel wide={panelWide} title={`Row ${(offset + selected + 1).toLocaleString("en-US")}`} onClose={() => setSelected(-1)}>
        <RowDetail page={page} row={row} />
      </OverlayPanel>
    ) : null;

  return (
    <div data-ready="true" className="finance-type min-w-0 pb-6" data-layout={wide ? "panel" : "sheet"}>
      <div className={wide && row ? "flex min-w-0 items-start gap-6" : "min-w-0"}>
        <div className="min-w-0 flex-1">
          {header}
          {body}
        </div>
        {wide ? panel(true) : null}
      </div>
      {!wide ? panel(false) : null}
    </div>
  );
}
