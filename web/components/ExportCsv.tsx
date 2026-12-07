"use client";

import { useState } from "react";

/** FH: one quiet action that downloads every transaction as a CSV file. A failed export changes nothing and says so. */
export function ExportCsv({ offline = false }: { offline?: boolean }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function run() {
    if (busy || offline) return;
    setBusy(true);
    setError("");
    try {
      const response = await fetch("/api/finance/export.csv", { cache: "no-store" });
      if (!response.ok) throw new Error("export failed");
      const blob = await response.blob();
      const match = /filename="([^"]+)"/.exec(response.headers.get("content-disposition") || "");
      const link = document.createElement("a");
      const href = URL.createObjectURL(blob);
      link.href = href;
      link.download = match ? match[1] : "joehub-transactions.csv";
      document.body.appendChild(link);
      link.click();
      link.remove();
      URL.revokeObjectURL(href);
    } catch {
      setError("Couldn’t export. Try again.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="mt-8 flex flex-col items-center pb-2" data-export="csv">
      <button
        type="button"
        disabled={busy || offline}
        aria-busy={busy || undefined}
        onClick={() => void run()}
        className="inline-flex min-h-11 min-w-11 items-center justify-center px-3 text-body text-muted transition-opacity duration-base ease-fade disabled:opacity-40"
      >
        {busy ? "Exporting…" : "Export CSV"}
      </button>
      {error ? (
        <p role="alert" className="text-meta text-muted" data-export-error="">
          {error}
        </p>
      ) : null}
    </div>
  );
}
