"use client";

import { useEffect, useMemo, useState } from "react";
import { dayLabel, entriesInRange, streakSummary } from "../lib/journal-streaks.mjs";

/**
 * LC: Joe's streak and the last four weeks, from his saved entries only. A day counts when it has at least one
 * entry; a day without one stays empty. Tap the current streak, the longest, or a written day to see the entries
 * it is based on. Bot check-ins count too; a deleted entry drops out because this is computed from the list.
 */
type Entry = { id: string; text: string; createdAt: number; day: string; author: string };
type Pick = { id: string; title: string; start: string; end: string };

const WEEKDAYS = ["M", "T", "W", "T", "F", "S", "S"];
const CARD_BTN = "min-h-11 rounded-xl px-2 py-1 text-left";

function short(day: string) {
  const parsed = new Date(`${day}T12:00:00Z`);
  return new Intl.DateTimeFormat("en-US", { timeZone: "UTC", month: "short", day: "numeric" }).format(parsed);
}

function range(start: string, end: string) {
  if (start === end) return `${short(start)}, ${start.slice(0, 4)}`;
  return `${short(start)} – ${short(end)}, ${end.slice(0, 4)}`;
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
  const { current, longest, recent, todayPending } = summary;
  const written = recent.filter((cell) => cell.count > 0).length;
  const based = pick ? entriesInRange(entries, pick.start, pick.end) : [];

  function choose(next: Pick) {
    setPick((open) => (open && open.id === next.id ? null : next));
  }

  return (
    <div className="card mt-2 p-4 text-left" data-streak-card="">
      <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
        {current ? (
          <button type="button" data-streak-current="" aria-pressed={pick?.id === "current"} onClick={() => choose({ id: "current", title: "Current streak", start: current.start, end: current.end })} className={`${CARD_BTN} ${pick?.id === "current" ? "bg-page" : ""}`}>
            <span className="block text-ui-13 text-muted">Current streak</span>
            <span className="block text-ui-26 font-bold leading-tight text-ink">{days(current.length)}</span>
            <span className="block text-ui-13 text-muted">{todayPending ? "Today not written yet" : "Written today"}</span>
          </button>
        ) : (
          <div className="px-2 py-1" data-streak-none="">
            <span className="block text-ui-13 text-muted">Current streak</span>
            <span className="block text-ui-26 font-bold leading-tight text-ink">0 days</span>
            <span className="block text-ui-13 text-muted">{todayPending ? "Today not written yet" : "Written today"}</span>
          </div>
        )}
        {longest ? (
          <button type="button" data-streak-longest="" aria-pressed={pick?.id === "longest"} onClick={() => choose({ id: "longest", title: "Longest streak", start: longest.start, end: longest.end })} className={`${CARD_BTN} ${pick?.id === "longest" ? "bg-page" : ""}`}>
            <span className="block text-ui-13 text-muted">Longest</span>
            <span className="block text-ui-26 font-bold leading-tight text-ink">{days(longest.length)}</span>
            <span className="block text-ui-13 text-muted">{range(longest.start, longest.end)}</span>
          </button>
        ) : null}
      </div>

      <div className="-mx-4 mt-3 grid grid-cols-7 text-center" role="group" aria-label="Last four weeks">
        {WEEKDAYS.map((label, index) => (
          <span key={index} className="text-ui-12 text-muted" aria-hidden="true">
            {label}
          </span>
        ))}
        {recent.map((cell) => {
          if (cell.future) return <span key={cell.day} aria-hidden="true" className="h-11" />;
          const date = Number(cell.day.slice(8));
          const today = cell.day === summary.today;
          const name = `${dayLabel(cell.day)}${today ? ", today" : ""}`;
          if (cell.count === 0) {
            return (
              <span key={cell.day} data-day={cell.day} data-written="no" role="img" aria-label={`${name}, no entry`} className="grid h-11 place-items-center">
                <span className={`grid h-8 w-8 place-items-center rounded-full border text-ui-12 text-muted ${today ? "border-ink" : "border-line"}`}>{date}</span>
              </span>
            );
          }
          const open = pick?.id === cell.day;
          return (
            <button
              key={cell.day}
              type="button"
              data-day={cell.day}
              data-written="yes"
              aria-pressed={open}
              aria-label={`${name}, ${cell.count} ${cell.count === 1 ? "entry" : "entries"}`}
              onClick={() => choose({ id: cell.day, title: dayLabel(cell.day), start: cell.day, end: cell.day })}
              className="grid h-11 place-items-center"
            >
              <span className={`grid h-8 w-8 place-items-center rounded-full border border-ink bg-ink text-ui-12 text-page ${open ? "outline outline-2 outline-offset-2 outline-ink" : ""}`}>{date}</span>
            </button>
          );
        })}
      </div>
      <p className="mt-2 text-ui-13 text-muted" data-streak-count="">
        Written on {days(written)} of the last 4 weeks. Empty days have no entry.
      </p>

      {pick ? (
        <div className="mt-3 border-t border-line pt-3" data-streak-based="" role="region" aria-label={`Entries for ${pick.title}`}>
          <div className="flex min-h-11 items-center justify-between gap-3">
            <p className="text-ui-14 font-semibold text-ink">
              {pick.title}: {based.length} {based.length === 1 ? "entry" : "entries"}
            </p>
            <button type="button" onClick={() => setPick(null)} className="action-link min-h-11">
              Close
            </button>
          </div>
          {pick.start !== pick.end ? <p className="text-ui-13 text-muted">{range(pick.start, pick.end)}</p> : null}
          <ul className="mt-2 space-y-2">
            {based.map((entry) => (
              <li key={entry.id} data-streak-entry={entry.id} className="rounded-2xl bg-page p-3">
                <p className="text-ui-12 font-semibold text-muted">{dayLabel(entry.day)}</p>
                <p className="mt-1 whitespace-pre-wrap text-ui-15 text-ink [overflow-wrap:anywhere]">{entry.text}</p>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </div>
  );
}
