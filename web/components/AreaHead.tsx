import Link from "next/link";
import type { ReactNode } from "react";
import { Icon } from "./Icon";

/**
 * TG2: the header of an area one tap in from Today (Tasks, Grocery). Back to Today, the area's name as the title,
 * and the area's own few controls on the right. The tab bar keeps Today selected on these screens.
 */
export function AreaHead({ title, children, bar }: { title: string; children?: ReactNode; bar?: ReactNode }) {
  return (
    <header className="relative flex min-h-tap items-center gap-1 px-5 pt-1 font-outfit">
      {bar}
      <Link href="/" aria-label="Back to Today" data-area-back="" className="ds-focus -ml-2.5 grid h-11 w-11 shrink-0 place-items-center rounded-pill text-ink">
        <Icon name="back" size={22} />
      </Link>
      <h1 className="min-w-0 flex-1 truncate text-[24px] font-semibold leading-[30px] tracking-[-0.01em]">{title}</h1>
      {children ? <div className="-mr-2.5 flex shrink-0 items-center">{children}</div> : null}
    </header>
  );
}

/** A quiet round icon button for the header (search, add). */
export function HeadButton({ icon, label, onClick, disabled, pressed }: { icon: string; label: string; onClick: () => void; disabled?: boolean; pressed?: boolean }) {
  return (
    <button
      type="button"
      aria-label={label}
      aria-pressed={pressed}
      disabled={disabled}
      onClick={onClick}
      className="ds-focus grid h-11 w-11 place-items-center rounded-pill text-ink disabled:opacity-40"
    >
      <Icon name={icon} size={22} />
    </button>
  );
}
