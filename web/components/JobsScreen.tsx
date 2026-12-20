"use client";

import { useSearchParams } from "next/navigation";
import { useEffect, useState } from "react";
import { JobEditor, useJobs } from "./JobsData";
import { Icon } from "./Icon";
import { JobsViews, jobsPhase } from "./JobsViews";
import { useOverlayHolds, useOverlays, useSkeletonHolds, useSkeletons } from "./LivePages";
import { JobsSkeleton, LoadError, RefreshBar } from "./Skeleton";
import { useSkeletonPhase } from "./SkeletonHold";
import { focusReturnSelector, readOverlayHold } from "../lib/overlay-motion.mjs";
import { readSkeletonHold } from "../lib/skeleton-gate.mjs";

type View = "list" | "loading" | "empty" | "error";

function viewFrom(value: string | null): View {
  if (value === "loading" || value === "empty" || value === "error") return value;
  return "list";
}

export function JobsScreen() {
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
    if (!overlayOn) return;
    const back = sessionStorage.getItem("joehub.jobs.return");
    if (!back) return;
    const selector = focusReturnSelector(back);
    const link = selector ? document.querySelector(selector) : null;
    if (link instanceof HTMLElement) link.focus();
    sessionStorage.removeItem("joehub.jobs.return");
  }, [overlayOn]);

  function retry() {
    setView("list");
    void jobs.load();
  }

  const forced = view === "list" ? "" : view;
  const listPhase = jobsPhase(jobs, forced);
  const canAdd = !blocked && (listPhase === "list" || listPhase === "empty");

  const list = (
    <div className="min-w-0 font-outfit text-ink">
      <header className="relative flex min-h-tap items-center justify-between gap-3 px-5">
        {refreshing ? <RefreshBar /> : null}
        <h1 className="text-[22px] font-semibold leading-[28px] tracking-[-0.01em]">Jobs</h1>
        {canAdd ? (
          <button
            type="button"
            data-add-job=""
            onClick={jobs.openAdd}
            className="ds-focus -mr-1 inline-flex min-h-tap items-center gap-1.5 rounded-pill bg-well px-4 font-semibold text-ink"
          >
            <Icon name="plus" size={18} />
            Add job
          </button>
        ) : null}
      </header>
      {overlayOn && panelOffline ? (
        <p role="status" data-state="offline" className="mx-5 mt-3 rounded-2xl bg-table-header px-4 py-3 text-left text-body text-ink dark:bg-white/10">
          You are offline.
        </p>
      ) : null}
      {bones ? <JobsSkeleton /> : null}
      {showError ? <LoadError onRetry={retry} /> : null}
      {showEmptyHold ? <p className="px-5 py-16 text-center text-body" data-state="empty">No jobs.</p> : null}
      {!blocked ? <JobsViews state={jobs} forced={forced} onRetry={retry} wide={wide} /> : null}
    </div>
  );

  return (
    <div className="min-w-0" data-layout={wide ? "panel" : "sheet"}>
      <div className={wide && editorOpen ? "flex min-w-0 items-start gap-6" : "min-w-0"}>
        <div className="min-w-0 flex-1">{list}</div>
        {wide && editorOpen ? <JobEditor state={jobs} wide /> : null}
      </div>
      {!wide && editorOpen ? <JobEditor state={jobs} wide={false} /> : null}
    </div>
  );
}
