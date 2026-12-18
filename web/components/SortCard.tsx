import Link from "next/link";
import type { CSSProperties } from "react";
import { Icon } from "./Icon";

export type FanCard = { icon: string; color: string };

/**
 * The Sort card: how many transactions wait to be sorted and an ink Sort button; the whole card opens the deck.
 * Now links to Activity's deck; Activity opens it in place. `fan` shows the first two guesses as tilted cards.
 */
export function SortCard({ count, href, onOpen, fan }: { count: number; href?: string; onOpen?: () => void; fan?: FanCard[] }) {
  const className = "ds-sortcard ds-focus flex w-full items-center gap-3.5 rounded-card bg-surface py-3 pl-4 pr-3 text-left text-ink shadow-raised hover:text-ink focus:text-ink";
  const body = (
    <>
      {fan && fan.length ? (
        <span className="ds-fan" aria-hidden="true">
          {[fan[1] || fan[0], fan[0]].map((card, at) => (
            <span key={at} style={{ "--c": card.color } as CSSProperties}>
              <Icon name={card.icon} size={18} />
            </span>
          ))}
        </span>
      ) : (
        <span className="grid h-11 w-11 shrink-0 place-items-center rounded-ds-sm bg-well" aria-hidden="true">
          <Icon name="swipe" size={20} />
        </span>
      )}
      <span className="flex-1 text-section font-semibold">{count} to sort</span>
      <span className="inline-flex min-h-tap items-center rounded-pill bg-ink px-5 font-semibold text-on-ink">Sort</span>
    </>
  );
  if (href) {
    return (
      <Link href={href} className={className} data-sort-card={count}>
        {body}
      </Link>
    );
  }
  return (
    <button type="button" className={className} onClick={onOpen} data-sort-card={count} data-txn-action="review">
      {body}
    </button>
  );
}
