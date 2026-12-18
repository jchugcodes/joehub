import type { ReactNode } from "react";
import { Icon } from "./Icon";

/** Empty and error messages: what is safe first, then what to do. `tone="warn"` for errors. */
export function Notice({
  icon,
  title,
  body,
  action,
  onAction,
  tone,
}: {
  icon: string;
  title: string;
  body?: ReactNode;
  action?: string;
  onAction?: () => void;
  tone?: "warn";
}) {
  return (
    <div className="rounded-card bg-surface p-5 font-outfit shadow-raised" role={tone === "warn" ? "alert" : undefined} data-notice={tone || "plain"}>
      <span className={tone === "warn" ? "text-warn" : "text-ink"}>
        <Icon name={icon} size={28} />
      </span>
      <div className="mt-3 text-section font-semibold">{title}</div>
      {body ? <p className="mb-4 mt-1 text-ui-16 text-muted">{body}</p> : null}
      {action && onAction ? (
        <button type="button" onClick={onAction} className="ds-focus inline-flex min-h-tap items-center justify-center rounded-pill bg-ink px-5 font-semibold text-on-ink">
          {action}
        </button>
      ) : null}
    </div>
  );
}
