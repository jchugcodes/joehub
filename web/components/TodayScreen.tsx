"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import { detroitHeading } from "../lib/detroit-date.mjs";
import { FillTile } from "./FillTile";
import { HeroCard } from "./HeroCard";
import { HomeSkeleton } from "./Skeleton";
import { Icon } from "./Icon";
import { useProductionNav } from "./LivePages";
import { Moment } from "./Moment";
import { Money } from "./Money";
import { Notice } from "./Notice";
import { Ticks } from "./Ticks";

type Task = { id: string; title: string; status: string; dueDate?: string; project?: string; createdAt: number };
type Failed = { failed: true };
type MoneyPart = { empty: boolean; safeCents: number; perDayCents: number; days: number; short: boolean; pct: number };
type GroceryPart = { left: number; total: number; pct: number };
type Interview = { id: string; company: string; title: string; at: string; label: string; days: number; pct: number };
type InterviewPart = { next: Interview | null };
type JournalPart = { days: number; longest: number; todayPending: boolean; pct: number };
type Body = {
  today: string;
  tasks: Task[];
  doneToday: number;
  money: MoneyPart | Failed;
  grocery: GroceryPart | Failed;
  interview: InterviewPart | Failed;
  journal: JournalPart | Failed;
};
type Undo = { task: Task; at: number };

const QUIET_RELOAD_MS = 60_000;

function ok<T extends object>(part: T | Failed | undefined | null): T | null {
  return part && !("failed" in part) ? (part as T) : null;
}

function plural(count: number, one: string, many: string) {
  return count === 1 ? one : many;
}

/**
 * TD Today: Home. One task at a time (the Tasks page's order), then a tile for each part of life. Done completes the
 * task and the next one slides in, with Undo. An empty list turns the hero into a Moment. On desktop the full task
 * list sits beside the hero. One read (/api/today) feeds it all; it reads again only after a save from the Add sheet
 * or when the screen comes back after a minute away. No polling: the API is rate limited.
 */
export function TodayScreen({ hold = "", asOf = "" }: { hold?: string; asOf?: string }) {
  const router = useRouter();
  const production = useProductionNav();
  const [data, setData] = useState<Body | null>(null);
  const [failed, setFailed] = useState(false);
  const [skip, setSkip] = useState(0);
  const [undo, setUndo] = useState<Undo | null>(null);
  const [actionError, setActionError] = useState("");
  const [wide, setWide] = useState(false);
  const loadedAt = useRef(0);
  const acting = useRef(false);
  // Mirrors acting so Done and Undo show as unavailable while a save is in flight, instead of ignoring taps.
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const response = await fetch(`/api/today${asOf ? `?asOf=${encodeURIComponent(asOf)}` : ""}`, { cache: "no-store" });
      if (!response.ok) throw new Error(String(response.status));
      const body = (await response.json()) as Body;
      if (!body || !Array.isArray(body.tasks)) throw new Error("bad body");
      loadedAt.current = Date.now();
      setData(body);
      setFailed(false);
    } catch {
      setFailed(true);
    }
  }, [asOf]);

  useEffect(() => {
    if (hold === "error") {
      setFailed(true);
      return;
    }
    void load();
    const onAdded = () => void load();
    const onVisible = () => {
      if (document.visibilityState === "visible" && Date.now() - loadedAt.current > QUIET_RELOAD_MS) void load();
    };
    window.addEventListener("joehub-added", onAdded);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      window.removeEventListener("joehub-added", onAdded);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [load, hold]);

  useEffect(() => {
    const media = window.matchMedia("(min-width: 1024px)");
    const apply = () => setWide(media.matches);
    apply();
    media.addEventListener("change", apply);
    return () => media.removeEventListener("change", apply);
  }, []);

  // The Undo note stays a few seconds, then goes.
  useEffect(() => {
    if (!undo) return;
    const timer = setTimeout(() => setUndo(null), 6000);
    return () => clearTimeout(timer);
  }, [undo]);

  async function complete(task: Task) {
    if (!data || acting.current) return;
    acting.current = true;
    setBusy(true);
    setActionError("");
    const before = data;
    // The next task slides in at once; a failed save puts this one back.
    setData({ ...before, tasks: before.tasks.filter((item) => item.id !== task.id), doneToday: before.doneToday + 1 });
    try {
      const response = await fetch(`/api/tasks/${encodeURIComponent(task.id)}/complete`, { method: "POST" });
      if (response.status === 404) {
        setActionError("That task is no longer here.");
        setData({ ...before, tasks: before.tasks.filter((item) => item.id !== task.id) });
        return;
      }
      if (!response.ok) throw new Error(String(response.status));
      setUndo({ task, at: Date.now() });
    } catch {
      setData(before);
      setActionError("That didn’t save. The task is still open.");
    } finally {
      acting.current = false;
      setBusy(false);
    }
  }

  async function reopen(task: Task) {
    if (acting.current) return;
    acting.current = true;
    setBusy(true);
    setUndo(null);
    try {
      const response = await fetch(`/api/tasks/${encodeURIComponent(task.id)}/reopen`, { method: "POST" });
      if (!response.ok) throw new Error(String(response.status));
      setData((current) => (current ? { ...current, tasks: [task, ...current.tasks.filter((item) => item.id !== task.id)], doneToday: Math.max(0, current.doneToday - 1) } : current));
      setSkip(0);
    } catch {
      setActionError("Undo didn’t save. The task is still done.");
    } finally {
      acting.current = false;
      setBusy(false);
    }
  }

  function retry() {
    setFailed(false);
    void load();
  }

  const empty = hold === "empty";
  const tasks = empty ? [] : data?.tasks || [];
  const settingsHref = production ? "/more/settings" : "/more";
  const now = asOf && Number.isFinite(Date.parse(asOf)) ? Date.parse(asOf) : Date.now();

  return (
    <div className="mx-auto w-full max-w-[1080px] font-outfit text-ink" data-today={failed && !data ? "error" : !data && !empty ? "loading" : tasks.length ? "ok" : "empty"}>
      <header className="flex min-h-tap items-center justify-between px-5 pt-1 lg:max-w-[600px]">
        <h1 className="text-[22px] font-semibold leading-[28px] tracking-[-0.01em]">{detroitHeading(now)}</h1>
        <Link href={settingsHref} aria-label="Settings" data-today-settings="" className="ds-focus -mr-2.5 grid h-11 w-11 place-items-center rounded-pill text-ink">
          <Icon name="more" size={24} />
        </Link>
      </header>
      {failed && !data ? (
        <div className="reveal px-5 pb-10 pt-2 lg:max-w-[600px]" data-state="error">
          <Notice tone="warn" icon="alert" title="Today didn’t load" body="Your data is safe. Try again in a moment." action="Retry" onAction={retry} />
        </div>
      ) : !data && !empty ? (
        <HomeSkeleton header={false} />
      ) : (
        <div className={wide ? "flex min-w-0 items-start gap-6 pr-5" : ""}>
          <div className="reveal min-w-0 flex-1 space-y-3 px-5 pb-10 pt-2 lg:max-w-[600px] lg:pr-0" data-reveal="today">
            {actionError ? (
              <p role="alert" className="flex min-h-tap items-center gap-2 rounded-card bg-surface px-4 py-2 font-medium text-warn shadow-raised" data-today-error="">
                <Icon name="alert" size={20} className="shrink-0" />
                {actionError}
              </p>
            ) : null}
            <UpNext
              tasks={tasks}
              doneToday={empty ? 0 : data?.doneToday || 0}
              skip={skip}
              wide={wide}
              onSkip={() => setSkip((value) => value + 1)}
              onDone={complete}
              busy={busy}
              onAll={() => router.push("/tasks")}
            />
            <Tiles data={empty ? null : data} wide={wide} go={(href) => router.push(href)} />
          </div>
          {wide ? <TaskList tasks={tasks} onDone={complete} busy={busy} /> : null}
        </div>
      )}
      {undo ? (
        <div className="pointer-events-none fixed inset-x-0 bottom-[calc(var(--primary-nav-height,84px)+12px)] z-30 flex justify-center px-4">
          <div role="status" data-today-undo={undo.task.id} className="reveal pointer-events-auto flex min-h-tap w-full max-w-md items-center justify-between gap-3 rounded-card bg-surface pl-4 font-outfit text-ui-16 font-medium shadow-floating">
            <span className="flex min-w-0 items-center gap-2">
              <Icon name="check" size={20} className="shrink-0" />
              <span className="truncate">Done</span>
            </span>
            <button type="button" disabled={busy} onClick={() => void reopen(undo.task)} className="ds-focus inline-flex min-h-tap shrink-0 items-center gap-1.5 px-4 font-semibold text-accent">
              <Icon name="undo" size={18} />
              Undo
            </button>
          </div>
        </div>
      ) : null}
    </div>
  );
}

function UpNext({
  tasks,
  doneToday,
  skip,
  wide,
  onSkip,
  onDone,
  busy = false,
  onAll,
}: {
  tasks: Task[];
  doneToday: number;
  skip: number;
  wide: boolean;
  onSkip: () => void;
  onDone: (task: Task) => void;
  busy?: boolean;
  onAll: () => void;
}) {
  if (!tasks.length) {
    const total = doneToday;
    return (
      <div data-hero="moment">
        <Moment
          notch={<b>Clear</b>}
          title={total ? "Day’s done." : "All clear."}
          body={total ? `${total} of ${total} finished` : "Nothing on the list."}
          button="See tasks"
          count={Math.min(40, Math.max(12, total * 4))}
          onClose={onAll}
        />
      </div>
    );
  }
  const task = tasks[skip % tasks.length];
  const total = doneToday + tasks.length;
  return (
    <div data-hero="task" data-task-id={task.id}>
      <HeroCard
        notch={
          <>
            <b>{tasks.length} left</b>
          </>
        }
        label="Up next"
        action={{ label: "All tasks", icon: "list", onClick: onAll }}
      >
        <h2 key={task.id} className={`reveal mb-5 mt-1 text-[36px] font-semibold leading-[39px] tracking-[-0.025em] [overflow-wrap:anywhere] [text-wrap:balance] ${wide ? "" : "min-h-[78px]"}`} data-hero-task="">
          {task.title}
        </h2>
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            disabled={busy}
            onClick={() => onDone(task)}
            data-hero-done=""
            className="ds-focus inline-flex min-h-tap items-center justify-center gap-2 rounded-pill bg-on-hero px-5 font-semibold text-hero transition-transform duration-quick active:scale-[0.98] motion-reduce:active:scale-100"
          >
            <Icon name="check" size={20} />
            Done
          </button>
          {tasks.length > 1 ? (
            <button
              type="button"
              onClick={onSkip}
              data-hero-next=""
              className="ds-focus inline-flex min-h-tap items-center justify-center rounded-pill bg-white/[0.12] px-5 font-semibold text-on-hero transition-transform duration-quick active:scale-[0.98] motion-reduce:active:scale-100"
            >
              Next
            </button>
          ) : null}
        </div>
        <div className="mt-4">
          <Ticks
            count={Math.min(40, Math.max(8, total))}
            height={20}
            label={`${doneToday} of ${total} done today`}
            parts={[
              { value: doneToday, color: "var(--brand)" },
              { value: tasks.length, color: "var(--hero-low)" },
            ]}
          />
        </div>
      </HeroCard>
    </div>
  );
}

function Tiles({ data, wide, go }: { data: Body | null; wide: boolean; go: (href: string) => void }) {
  const money = ok<MoneyPart>(data?.money);
  const grocery = ok<GroceryPart>(data?.grocery);
  const interview = ok<InterviewPart>(data?.interview);
  const journal = ok<JournalPart>(data?.journal);
  const next = interview?.next || null;
  // Matches Finance Now: whole dollars rounded down when there is room, the shortfall rounded when short.
  const safe = money ? (money.short ? Math.round(Math.abs(money.safeCents) / 100) : Math.floor(money.safeCents / 100)) : 0;
  return (
    <div className={`grid gap-2 ${wide ? "grid-cols-4" : "grid-cols-2"}`} data-tiles="">
      <div data-tile="money" data-state={!money ? "failed" : money.empty ? "empty" : money.short ? "short" : "ok"}>
        <FillTile
          icon="finance"
          name="Money"
          color="var(--brand)"
          pct={money && !money.empty ? money.pct : 0}
          over={Boolean(money && money.short)}
          value={!money ? "–" : money.empty ? "–" : <Money value={money.short ? -safe : safe} />}
          sub={!money ? "didn’t load" : money.empty ? "add an account" : money.short ? "short" : "safe to spend"}
          onClick={() => go("/finance")}
        />
      </div>
      <div data-tile="grocery" data-left={grocery ? grocery.left : ""}>
        <FillTile
          icon="groceries"
          name="Grocery"
          color="var(--data-cyan)"
          pct={grocery ? grocery.pct : 0}
          value={grocery ? grocery.left : "–"}
          sub={!grocery ? "didn’t load" : grocery.total === 0 ? "list is empty" : grocery.left === 0 ? "all in the cart" : plural(grocery.left, "item left", "items left")}
          onClick={() => go("/grocery")}
        />
      </div>
      <div data-tile="interview" data-job-id={next ? next.id : ""}>
        <FillTile
          icon="jobs"
          name={next ? next.company || "Interview" : "Jobs"}
          color="var(--data-blue)"
          pct={next ? next.pct : 0}
          value={next ? next.label : interview ? "None" : "–"}
          sub={next ? "interview" : interview ? "no interview set" : "didn’t load"}
          onClick={() => go(next ? `/jobs/${encodeURIComponent(next.id)}` : "/jobs")}
        />
      </div>
      <div data-tile="journal" data-streak={journal ? journal.days : ""}>
        <FillTile
          icon="journal"
          name="Journal"
          color="var(--data-pink)"
          pct={journal ? journal.pct : 0}
          value={journal ? journal.days : "–"}
          sub={!journal ? "didn’t load" : journal.days === 0 ? "start a streak" : plural(journal.days, "day in a row", "days in a row")}
          onClick={() => go("/journal")}
        />
      </div>
    </div>
  );
}

/** Desktop only: the full task list beside the hero, each with its own Done. */
function TaskList({ tasks, onDone, busy = false }: { tasks: Task[]; onDone: (task: Task) => void; busy?: boolean }) {
  return (
    <aside className="w-[360px] shrink-0 pt-1" aria-labelledby="today-tasks-title" data-today-list={tasks.length}>
      <div className="flex min-h-tap items-center justify-between">
        <h2 id="today-tasks-title" className="text-section font-semibold">
          Tasks
        </h2>
        <Link href="/tasks" className="ds-focus inline-flex min-h-tap items-center font-medium text-accent">
          See all
        </Link>
      </div>
      {tasks.length ? (
        <ul className="mt-1 rounded-card bg-surface px-4 py-1 shadow-raised">
          {tasks.map((task) => (
            <li key={task.id} className="flex min-h-row items-center gap-3 border-t border-line py-2 first:border-t-transparent" data-today-task={task.id}>
              <button
                type="button"
                aria-label={`Mark done: ${task.title}`}
                disabled={busy}
                onClick={() => onDone(task)}
                className="ds-focus -mx-2 grid h-11 w-11 shrink-0 place-items-center rounded-pill"
              >
                <span className="grid h-6 w-6 place-items-center rounded-full border-2 border-line-strong" aria-hidden="true" />
              </button>
              <span className="min-w-0 flex-1 truncate font-medium">{task.title}</span>
            </li>
          ))}
        </ul>
      ) : (
        <p className="mt-1 text-muted-strong">Nothing on the list.</p>
      )}
    </aside>
  );
}
