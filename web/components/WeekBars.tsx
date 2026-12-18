/**
 * FX: spending for the last seven days. Tap a bar to filter, tap it again to clear. The last day (today) is ink
 * until another day is picked. Labels are each day's whole dollars; the figure above is the cents total (lib/activity.mjs).
 */
export type WeekBar = { date: string; cents: number; dollars: number; day: string; last: boolean; share: number };

const MAX_BAR = 108;

function label(dollars: number) {
  return dollars < 0 ? `−$${Math.abs(dollars).toLocaleString("en-US")}` : `$${dollars.toLocaleString("en-US")}`;
}

export function WeekBars({ bars, sel, onSel, names }: { bars: WeekBar[]; sel: string; onSel: (date: string) => void; names: Record<string, string> }) {
  return (
    <div className="ds-wbars" role="group" aria-label="Spending by day" data-week-bars={bars.length}>
      {bars.map((bar) => {
        const on = sel ? sel === bar.date : bar.last;
        return (
          <button
            key={bar.date}
            type="button"
            className="ds-focus"
            aria-pressed={sel === bar.date}
            aria-label={`${names[bar.date] || bar.date}, ${label(bar.dollars)}`}
            data-bar={bar.date}
            data-cents={bar.cents}
            data-on={on ? "true" : "false"}
            onClick={() => onSel(sel === bar.date ? "" : bar.date)}
          >
            <span>{label(bar.dollars)}</span>
            <i aria-hidden="true" style={{ height: Math.max(4, Math.round(bar.share * MAX_BAR)) }} />
            <span>{bar.day}</span>
          </button>
        );
      })}
    </div>
  );
}
