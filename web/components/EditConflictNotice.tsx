"use client";

/** GF: shown at the top of an open edit when the item changed (or was removed) elsewhere. Never replaces the draft by itself. */
export function EditConflictNotice({
  kind,
  noun,
  onKeep,
  onLatest,
  onClose,
}: {
  kind: "changed" | "gone";
  noun: string;
  onKeep: () => void;
  onLatest: () => void;
  onClose: () => void;
}) {
  const button = "inline-flex min-h-11 items-center rounded-xl border border-line px-4 text-body font-medium text-ink";
  return (
    <div role="status" data-conflict={kind} className="rounded-2xl border border-line bg-page px-4 py-3">
      <p className={`text-body font-medium ${kind === "gone" ? "text-warn" : "text-ink"}`}>
        {kind === "gone" ? `This ${noun} was removed${noun === "task" ? " or finished" : ""} elsewhere.` : `This ${noun} was changed elsewhere.`}
      </p>
      <p className="mt-1 text-meta text-muted">
        {kind === "gone" ? "Your edits are still here, but they can't be saved." : "Your edits are still here and haven't been replaced."}
      </p>
      <div className="mt-3 flex flex-wrap gap-2">
        {kind === "gone" ? (
          <button type="button" data-conflict-action="close" onClick={onClose} className={button}>
            Close
          </button>
        ) : (
          <>
            <button type="button" data-conflict-action="keep" onClick={onKeep} className={button}>
              Keep my edits
            </button>
            <button type="button" data-conflict-action="latest" onClick={onLatest} className={button}>
              Load latest
            </button>
          </>
        )}
      </div>
    </div>
  );
}
