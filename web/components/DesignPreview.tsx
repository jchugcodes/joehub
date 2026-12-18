"use client";

import Link from "next/link";
import { useState } from "react";
import { AppearanceControl } from "./AppearanceControl";
import { BrandMark, Wordmark } from "./Brand";
import { FillTile } from "./FillTile";
import { HeroCard } from "./HeroCard";
import { Icon } from "./Icon";
import { Legend } from "./Legend";
import { ListRow } from "./ListRow";
import { Moment } from "./Moment";
import { Money } from "./Money";
import { ProgressBar } from "./ProgressBar";
import { StackBar } from "./StackBar";
import { Ticks } from "./Ticks";
import { ICON_NAMES } from "../lib/icons.mjs";

/* Every name and number here is fictional. The repo is public. */
const c = (name: string) => `var(--${name})`;

const ROLES = ["page", "surface", "well", "ink", "muted", "muted-strong", "line", "line-strong", "brand", "accent", "warn", "gain", "hero", "hero-muted", "hero-mid", "hero-low"];
const DATA = ["data-blue", "data-gold", "data-cyan", "data-pink", "data-violet", "data-slate"];

const TILES = [
  { icon: "groceries", name: "Groceries", left: 46, cap: 110, color: c("data-blue") },
  { icon: "dining", name: "Dining", left: -12, cap: 60, color: c("data-gold") },
  { icon: "transport", name: "Gas", left: 14, cap: 45, color: c("data-cyan") },
  { icon: "ticket", name: "Fun", left: 32, cap: 50, color: c("data-pink") },
];

function Block({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="space-y-2" aria-label={title}>
      <h2 className="flex min-h-tap items-center text-section font-semibold">{title}</h2>
      {children}
    </section>
  );
}

export function DesignPreview() {
  const [moment, setMoment] = useState(false);
  const [spent, setSpent] = useState<number[]>(TILES.map((tile) => tile.cap - tile.left));
  const [asked, setAsked] = useState(true);

  return (
    <div data-ready="true" data-design-preview="true" className="min-w-0 bg-page pb-10 font-outfit text-ink">
      <header className="px-5 pt-3">
        <p className="text-meta text-muted-strong">
          <Wordmark />
        </p>
        <div className="flex min-h-14 items-center justify-between gap-3">
          <h1 className="text-tab-title">Design system</h1>
          <Link href="/more" className="ds-focus inline-flex min-h-tap items-center font-medium text-accent">
            More
          </Link>
        </div>
        <p className="text-meta text-muted-strong">Preview only. Fictional data. Not shown in production.</p>
        <div className="mt-3">
          <AppearanceControl />
        </div>
      </header>

      <div className="mt-3 space-y-3 px-5">
        {moment ? (
          <Moment
            notch={<><b>Dec 17</b></>}
            title="All sorted."
            body="Five sorted in nine seconds."
            button="Done"
            onClose={() => setMoment(false)}
          />
        ) : (
          <HeroCard
            notch={<><b>7 days</b> to payday</>}
            label="Safe to spend"
            value={<Money value={358} />}
            caption={<><b>$51 a day</b> gets you there</>}
            action={{ label: "Show the small win", onClick: () => setMoment(true) }}
          >
            <Ticks
              count={40}
              label="$358 safe, $440 bills first, $300 set aside"
              parts={[
                { value: 358, color: c("brand") },
                { value: 440, color: c("hero-mid") },
                { value: 300, color: c("hero-low") },
              ]}
            />
            <Legend
              items={[
                { name: "Safe", value: "$358", color: c("brand") },
                { name: "Bills first", value: "$440", color: c("hero-mid") },
                { name: "Set aside", value: "$300", color: c("hero-low") },
              ]}
            />
          </HeroCard>
        )}

        <Block title="This week">
          <div className="grid grid-cols-2 gap-2">
            {TILES.map((tile, at) => {
              const left = tile.cap - spent[at];
              const over = left < 0;
              return (
                <FillTile
                  key={tile.name}
                  icon={tile.icon}
                  name={tile.name}
                  value={<Money value={Math.abs(left)} />}
                  sub={over ? `over $${tile.cap}` : `left of $${tile.cap}`}
                  pct={((tile.cap - Math.max(left, 0)) / tile.cap) * 100}
                  color={tile.color}
                  over={over}
                  onClick={() => setSpent((now) => now.map((value, i) => (i === at ? (value >= tile.cap + 12 ? 0 : value + 15) : value)))}
                />
              );
            })}
          </div>
          <p className="text-meta text-muted-strong">Tap a tile to spend $15 in it.</p>
        </Block>

        <Block title="Ticks">
          <div className="card p-4 pb-5">
            <Ticks count={30} label="18 of 30" parts={[{ value: 18, color: c("brand") }, { value: 12, color: c("well") }]} />
            <Ticks count={7} height={14} label="4 of 7" parts={[{ value: 4, color: c("ink") }, { value: 3, color: c("well") }]} />
          </div>
        </Block>

        <Block title="Where it goes">
          <div className="card p-4">
            <StackBar
              label="$1,880 paycheck: $1,150 rent, $440 buckets, $140 goals, $150 not planned yet"
              parts={[
                { name: "Rent", value: 1150, color: c("data-slate") },
                { name: "Buckets", value: 440, color: c("data-blue") },
                { name: "Goals", value: 140, color: c("data-gold") },
                { name: "Open", value: 150, color: c("line-strong"), hatch: true },
              ]}
            />
            <Legend
              items={[
                { name: "Rent", value: "$1,150", color: c("data-slate") },
                { name: "Buckets", value: "$440", color: c("data-blue") },
                { name: "Goals", value: "$140", color: c("data-gold") },
                { name: "Open", value: "$150", color: c("line-strong") },
              ]}
            />
          </div>
        </Block>

        <Block title="Rows">
          <div className="card px-4 py-1">
            <ListRow icon="groceries" color={c("data-blue")} title="Fresh Fare Market" sub="Groceries · Thu, Dec 17" value="−$38" />
            <ListRow
              icon="dining"
              color={c("data-gold")}
              ask={asked}
              title="Corner Roast"
              sub={asked ? "Dining? Tap to confirm" : "Dining · Thu, Dec 17"}
              value="−$6"
              onClick={() => setAsked((now) => !now)}
            />
            <ListRow icon="income" color={c("gain")} title="Paycheck" sub="Wed, Dec 16" value="+$1,880" valueClass="gain" />
            <ListRow icon="groceries" color={c("data-blue")} title="Groceries" sub="$268 of $440" chevron>
              <ProgressBar pct={61} color={c("data-blue")} label="$268 of $440" />
            </ListRow>
            <ListRow icon="dining" color={c("data-gold")} title="Dining" sub="$271 of $240" valueClass="warn" value="Over">
              <ProgressBar pct={113} color={c("warn")} label="$271 of $240, over" />
            </ListRow>
          </div>
        </Block>

        <Block title="Icons">
          <div className="card grid grid-cols-4 gap-2 p-4">
            {ICON_NAMES.map((name: string) => (
              <div key={name} className="flex flex-col items-center gap-1 py-1" data-icon-cell={name}>
                <Icon name={name} size={24} />
                <span className="max-w-full truncate text-ui-11 text-muted">{name}</span>
              </div>
            ))}
          </div>
        </Block>

        <Block title="Mark">
          <div className="card flex items-end gap-4 p-4">
            <BrandMark size={16} />
            <BrandMark size={32} />
            <BrandMark size={64} label="joehub" />
            <span className="text-ink">
              <Wordmark height={28} />
            </span>
          </div>
        </Block>

        <Block title="Type">
          <div className="card space-y-2 p-4">
            <div className="text-score">
              <Money value={358} />
            </div>
            <div className="text-figure">
              <Money value={46} />
            </div>
            <div className="text-figure-sm">
              <Money value={658} />
            </div>
            <div className="text-headline">Book dentist cleaning</div>
            <div className="text-section font-semibold">This week</div>
            <div className="text-ui-16 font-medium">Fresh Fare Market</div>
            <div className="text-meta text-muted">Thu, Dec 17</div>
          </div>
        </Block>

        <Block title="Color">
          <div className="grid grid-cols-4 gap-2">
            {[...ROLES, ...DATA].map((name) => (
              <div key={name} className="space-y-1">
                <div className="h-11 rounded-ds-sm shadow-raised" style={{ background: c(name), boxShadow: "inset 0 0 0 1px var(--line)" }} />
                <div className="truncate text-ui-11 text-muted-strong">{name}</div>
              </div>
            ))}
          </div>
        </Block>
      </div>
    </div>
  );
}
