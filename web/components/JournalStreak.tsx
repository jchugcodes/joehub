"use client";

import { useEffect, useMemo, useState, type CSSProperties } from "react";
import { FillTile } from "./FillTile";
import { dayLabel, entriesInRange, streakSummary } from "../lib/journal-streaks.mjs";
import { levelMix, writingGrid } from "../lib/journal-view.mjs";
import { STREAK_FLOOR_DAYS } from "../lib/today.mjs";

/**
 * LC and JJ: the look back, from Joe's saved entries only. The streak and the longest run are FillTiles that fill
 * toward the longest run (a week until there is one). The grid is the last 28 Detroit days, today last; darker means
 * more written that day. Tap a tile or a written day to see the entries it is based on. Bot check-ins count too; a
 * deleted entry drops out because this is computed from the list.
 */
type Entry = { id: string; text: string; createdAt: number; day: string; author: string };
type Pick = { id: string; title: string; start: string; end: string };
type Cell = { day: string; count: number; chars: number; level: number; today: boolean };

const PINK = "var(--data-pink)";

function short(day: string) {
  const parsed = new Date(`${day}T12:00:00Z`);
  return new Intl.DateTimeFormat("en-US", { timeZone: "UTC", month: "short", day: "numeric" }).format(parsed);
}

function range(start: string, end: string) {
  if (start === end) return short(start);
  return `${short(start)} – ${short(end)}`;
}

function days(n: number) {
  return `${n} ${n === 1 ? "day" : "days"}`;
}

export function JournalStreak({ entries }: { entries: Entry[] }) {
  const [pick, setPick] = useState<Pick | null>(null);
  // "Today" is re-read when the page comes back to the front, so a page left open past Detroit midnight catches up.
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const refresh = () => setNow(Date.now());
    document.addEventListener("visibilitychange", refresh);
    window.addEventListener("focus", refresh);
    return () => {
      document.removeEventListener("visibilitychange", refresh);
      window.removeEventListener("focus", refresh);
    };
  }, []);
  const summary = useMemo(() => streakSummary(entries, now), [entries, now]);
  const grid = useMemo(() => writingGrid(entries, now) as { cells: Cell[]; written: number }, [entries, now]);
  const { current, longest, todayPending } = summary;
  const goal = Math.max(STREAK_FLOOR_DAYS, longest ? longest.length : 0);
  const based = pick ? entriesInRange(entries, pick.start, pick.end) : [];

  function choose(next: Pick) {
    setPick((open) => (open && open.id === next.id ? null : next));
  }

  return (
    <div className="font-outfit text-ink" data-streak-card="" data-today={todayPending ? "open" : "written"}>
      <div className="grid grid-cols-2 gap-2">
        <FillTile
          icon="journal"
          name="Streak"
          color={PINK}
          pct={current ? Math.round((current.length / goal) * 100) : 0}
          value={current ? current.length : 0}
          sub={`${current && current.length === 1 ? "day" : "days"} in a row`}
          label={`Current streak: ${days(current ? current.length : 0)}${todayPending ? ", today not written yet" : ", written today"}`}
          pressed={current ? pick?.id === "current" : undefined}
          onClick={current ? () => choose({ id: "current", title: "Current streak", start: current.start, end: current.end }) : undefined}
          data={current ? { "data-streak-current": "" } : { "data-streak-none": "" }}
        />
        <FillTile
          icon="flag"
          name="Longest"
          color="var(--data-violet)"
          pct={longest ? 100 : 0}
          value={longest ? longest.length : 0}
          sub={longest ? range(longest.start, longest.end) : "no streak yet"}
          label={longest ? `Longest streak: ${days(longest.length)}, ${range(longest.start, longest.end)}` : "No streak yet"}
          pressed={longest ? pick?.id === "longest" : undefined}
          onClick={longest ? () => choose({ id: "longest", title: "Longest streak", start: longest.start, end: longest.end }) : undefined}
          data={{ "data-streak-longest": "" }}
        />
      </div>

      <div className="mt-2 rounded-card bg-surface p-4 shadow-raised">
        <div className="flex items-baseline justify-between gap-3">
          <h2 className="text-section font-semibold">Last 28 days</h2>
          <span className="text-meta tabular-nums text-muted-strong" data-streak-count="">
            {grid.written} of 28
          </span>
        </div>
        <div className="ds-heat mt-3" role="group" aria-label={`Writing over the last 28 days: ${days(grid.written)} with an entry`}>
          {grid.cells.map((cell) => {
            const name = `${dayLabel(cell.day)}${cell.today ? ", today" : ""}`;
            const style = { "--c": PINK, "--v": levelMix(cell.level) } as CSSProperties;
            if (cell.count === 0) {
              return (
                <span key={cell.day} data-day={cell.day} data-written="no" data-today={cell.today ? "true" : undefined} role="img" aria-label={`${name}, no entry`}>
                  <i style={style} />
                </span>
              );
            }
            return (
              <button
                key={cell.day}
                type="button"
                data-day={cell.day}
                data-written="yes"
                data-level={cell.level}
                data-today={cell.today ? "true" : undefined}
                aria-pressed={pick?.id === cell.day}
                aria-label={`${name}, ${cell.count} ${cell.count === 1 ? "entry" : "entries"}`}
                onClick={() => choose({ id: cell.day, title: dayLabel(cell.day), start: cell.day, end: cell.day })}
                className="ds-focus"
              >
                <i style={style} />
              </button>
            );
          })}
        </div>
      </div>

      {pick ? (
        <div className="mt-2 rounded-card bg-surface p-4 shadow-raised" data-streak-based="" role="region" aria-label={`Entries for ${pick.title}`}>
          <div className="flex min-h-tap items-center justify-between gap-3">
            <p className="font-semibold">
              {pick.title}: {based.length} {based.length === 1 ? "entry" : "entries"}
            </p>
            <button type="button" onClick={() => setPick(null)} className="ds-focus inline-flex min-h-tap items-center font-medium text-accent">
              Close
            </button>
          </div>
          {pick.start !== pick.end ? <p className="text-meta text-muted-strong">{range(pick.start, pick.end)}</p> : null}
          <ul className="mt-2 space-y-2">
            {based.map((entry) => (
              <li key={entry.id} data-streak-entry={entry.id} className="rounded-ds-md bg-well p-3">
                <p className="text-meta font-semibold text-muted-strong">{dayLabel(entry.day)}</p>
                <p className="mt-1 whitespace-pre-wrap text-ink [overflow-wrap:anywhere]">{entry.text}</p>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </div>
  );
}
