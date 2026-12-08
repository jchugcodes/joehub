"use client";

import { useRouter, useSearchParams } from "next/navigation";
import { useEffect, useState } from "react";
import { Icon } from "./Icon";
import { JobEditor, useJobs } from "./JobsData";
import { JobsViews } from "./JobsViews";
import { JobsTabs } from "./JobsTabs";
import { useOverlayHolds, useOverlays, useSkeletonHolds, useSkeletons } from "./LivePages";
import { OverlayPanel } from "./OverlayPanel";
import { JobsSkeleton, LoadError, RefreshBar } from "./Skeleton";
import { useSkeletonPhase } from "./SkeletonHold";
import { jobDetail } from "../lib/design-fixtures";
import { focusReturnSelector, readOverlayHold } from "../lib/overlay-motion.mjs";
import { readSkeletonHold } from "../lib/skeleton-gate.mjs";

type View = "list" | "loading" | "empty" | "error";

function viewFrom(value: string | null): View {
  if (value === "loading" || value === "empty" || value === "error") return value;
  return "list";
}

export function JobsScreen({ selectedId = "" }: { selectedId?: string }) {
  const router = useRouter();
  const search = useSearchParams();
  const requested = search.get("view");
  const skeletonOn = useSkeletons();
  const holdsOn = useSkeletonHolds();
  const hold = readSkeletonHold(search, holdsOn);
  const overlayOn = useOverlays();
  const overlayHold = readOverlayHold(search, useOverlayHolds());
  const [view, setView] = useState<View>(viewFrom(requested));
  const [wide, setWide] = useState(false);
  const [tone, setTone] = useState("");
  const jobs = useJobs();
  const editorOpen = jobs.mode !== "";
  const { phase, refreshing } = useSkeletonPhase(skeletonOn, hold, view === "loading", view === "list");
  const bones = skeletonOn && (hold === "skel" || (view === "loading" && phase === "skeleton"));
  const showError = skeletonOn && hold === "error";
  const showEmptyHold = skeletonOn && hold === "empty";
  const blocked = bones || showError || showEmptyHold;
  const panelOffline = overlayHold === "offline" || tone === "offline";
  const role = selectedId === jobDetail.id ? jobDetail : null;

  useEffect(() => {
    setView(viewFrom(requested));
  }, [requested]);

  useEffect(() => {
    const media = window.matchMedia("(min-width: 1024px)");
    const apply = () => setWide(media.matches);
    apply();
    media.addEventListener("change", apply);
    return () => media.removeEventListener("change", apply);
  }, []);

  useEffect(() => {
    if (!overlayOn) return;
    const onOffline = () => setTone("offline");
    const onOnline = () => setTone("");
    window.addEventListener("offline", onOffline);
    window.addEventListener("online", onOnline);
    if (typeof navigator !== "undefined" && navigator.onLine === false) setTone("offline");
    return () => {
      window.removeEventListener("offline", onOffline);
      window.removeEventListener("online", onOnline);
    };
  }, [overlayOn]);

  useEffect(() => {
    if (!overlayOn || selectedId) return;
    const back = sessionStorage.getItem("joehub.jobs.return");
    if (!back) return;
    const selector = focusReturnSelector(back);
    const link = selector ? document.querySelector(selector) : null;
    if (link instanceof HTMLElement) link.focus();
    sessionStorage.removeItem("joehub.jobs.return");
  }, [overlayOn, selectedId]);

  function retry() {
    setView("list");
    void jobs.load();
  }

  function closeOverlay() {
    if (selectedId) sessionStorage.setItem("joehub.jobs.return", selectedId);
    const params = new URLSearchParams();
    const xe = search.get("xe");
    if (xe) params.set("xe", xe);
    const query = params.toString();
    router.push(query ? `/jobs?${query}` : "/jobs");
  }

  const list = (
    <div className="min-w-0">
      <header className="relative flex items-start justify-between px-5">
        {refreshing ? <RefreshBar /> : null}
        <div>
          <p className="text-ui-13 text-muted">Jobs</p>
          <h1 className="text-ui-22 font-bold text-ink">Pipeline</h1>
        </div>
      </header>
      {view === "list" && !showError && !showEmptyHold ? <JobsTabs current="Overview" /> : null}
      {overlayOn && panelOffline ? (
        <p role="status" data-state="offline" className="mx-5 mt-3 rounded-2xl bg-table-header px-4 py-3 text-left text-body text-ink dark:bg-white/10">
          You are offline.
        </p>
      ) : null}
      {bones ? <JobsSkeleton /> : null}
      {showError ? <LoadError onRetry={retry} /> : null}
      {showEmptyHold ? <p className="px-5 py-16 text-center text-body" data-state="empty">No jobs.</p> : null}
      {!blocked ? (
        <JobsViews state={jobs} forced={view === "list" ? "" : view} onRetry={retry} />
      ) : null}
    </div>
  );

  const detailBody = (
    <div className="px-5 py-4 text-left text-body text-ink" data-job-detail="true">
      {overlayHold === "error" ? (
        <p role="alert" className="text-body text-ink">Couldn’t load that role.</p>
      ) : role ? (
        <RoleDetail offline={panelOffline} />
      ) : (
        <p className="text-body text-ink">The handoff draws a detail only for Globex. This page does not invent one.</p>
      )}
    </div>
  );

  const detailPanel = (panelWide: boolean) =>
    selectedId && !editorOpen ? (
      <OverlayPanel wide={panelWide} title={role?.title || "Job"} onClose={closeOverlay}>
        {detailBody}
      </OverlayPanel>
    ) : null;

  return (
    <div className="min-w-0" data-layout={wide ? "panel" : "sheet"}>
      <div className={wide && overlayOn && (selectedId || editorOpen) ? "flex min-w-0 items-start gap-6" : "min-w-0"}>
        <div className="min-w-0 flex-1">{list}</div>
        {overlayOn && wide && selectedId ? detailPanel(true) : null}
        {wide && editorOpen ? <JobEditor state={jobs} wide /> : null}
      </div>
      {overlayOn && !wide && selectedId ? detailPanel(false) : null}
      {!wide && editorOpen ? <JobEditor state={jobs} wide={false} /> : null}
    </div>
  );
}

function RoleDetail({ offline }: { offline: boolean }) {
  const current = jobDetail.statuses.indexOf(jobDetail.current);
  return (
    <>
      <div className="flex items-start gap-3">
        <span className="grid h-14 w-14 shrink-0 place-items-center rounded-2xl bg-ink text-ui-22 font-bold text-page">{jobDetail.initial}</span>
        <p className="min-w-0 pt-1 text-body text-muted">{jobDetail.meta}</p>
      </div>
      <section className="card mt-4 p-4" aria-labelledby="job-status">
        <h2 id="job-status" className="text-body font-medium text-ink">
          Status
        </h2>
        <ol className="mt-3 grid grid-cols-4 gap-1">
          {jobDetail.statuses.map((item, index) => {
            const done = index < current;
            const here = index === current;
            return (
              <li key={item} className="min-w-0 text-center">
                <span
                  className={`mx-auto grid h-7 w-7 place-items-center rounded-full ${
                    done ? "bg-support-linkBlue text-white" : here ? "bg-finance-subscriptions text-white" : "bg-line text-muted"
                  }`}
                >
                  {done ? <Icon name="check" size={16} /> : null}
                </span>
                <span className={`mt-1 block text-ui-11 ${here ? "font-bold text-ink" : "text-muted"}`}>{item}</span>
              </li>
            );
          })}
        </ol>
        <p className="mt-3 flex min-h-11 items-center gap-2 text-body text-ink">
          <span className="h-2 w-2 shrink-0 rounded-full bg-finance-subscriptions" />
          {jobDetail.round}
        </p>
      </section>
      <div className="mt-3 grid grid-cols-2 gap-2.5">
        <section className="card min-w-0 p-3 [overflow-wrap:anywhere]">
          <h2 className="text-ui-12 font-semibold text-muted">Fit score</h2>
          <p className="text-ink">
            <span data-fit-score="" className="text-ui-26 font-extrabold tabular-nums text-finance-primary">{jobDetail.fit}</span>
            <span className="text-ui-13 text-muted">/10</span>
          </p>
          <p className="text-ui-11 text-muted">{jobDetail.fitNote}</p>
        </section>
        <section className="card min-w-0 p-3 [overflow-wrap:anywhere]">
          <h2 className="text-ui-12 font-semibold text-muted">Next step</h2>
          <p className="mt-1 text-ui-15 font-bold text-ink">{jobDetail.next}</p>
          <p className="text-ui-12 text-muted">{jobDetail.nextNote}</p>
        </section>
      </div>
      <h2 className="mt-5 text-ui-16 font-bold text-ink">Notes</h2>
      <ul className="mt-2 space-y-2">
        {jobDetail.notes.map((note) => (
          <li key={note.when} className="card p-4">
            <p className="text-ui-11 text-muted">{note.when}</p>
            <p className="mt-1 text-body text-ink">{note.body}</p>
          </li>
        ))}
      </ul>
      {offline ? (
        <p role="status" data-state="offline" className="mt-4 rounded-2xl bg-table-header px-4 py-3 text-left text-body text-ink dark:bg-white/10">
          You are offline.
        </p>
      ) : null}
    </>
  );
}
