/**
 * JJ: the pure logic behind the Jobs screen (components/JobsViews.tsx).
 *
 * - The hero is the next interview: the soonest `interviewAt` still ahead on an open pipeline job
 *   (lib/today.mjs's nextInterview, the same rule Today's tile uses). Found roles stay in the inbox, so they are
 *   left out here too.
 * - The Scout card counts what waits in the inbox's To review (lib/jobs.mjs's inboxBucket): found roles and
 *   blocked jobs with no decision and no snooze.
 * - The pipeline is one bar per stage; tap one to filter.
 * - Each row carries ticks for how far the job got: one per stage, filled through its own.
 */
import { JOB_STAGES, countByStage, inboxBucket, pipelineJobs } from "./jobs.mjs";
import { nextInterview } from "./today.mjs";

export const STAGE_NAMES = { saved: "Saved", applied: "Applied", interviewing: "Interviewing", offer: "Offer" };
/** The tallest pipeline bar, in px; an empty stage keeps a 4px stub so the row still reads as a chart. */
export const FUNNEL_MAX_PX = 64;
const FUNNEL_MIN_PX = 4;

/**
 * How far a job got: `filled` of `total` ticks, one per stage. `tone` says how to color them: "open" while it is
 * live, "won" once accepted, "closed" for any other outcome (it stopped where it was). An unknown stage counts as
 * the first one.
 */
export function stageTicks(job) {
  const at = JOB_STAGES.indexOf(job && job.stage);
  const filled = (at < 0 ? 0 : at) + 1;
  const outcome = job && job.outcome ? String(job.outcome) : "";
  const tone = !outcome ? "open" : outcome === "accepted" ? "won" : "closed";
  const stage = STAGE_NAMES[JOB_STAGES[filled - 1]];
  return { filled, total: JOB_STAGES.length, tone, label: `${stage}, stage ${filled} of ${JOB_STAGES.length}` };
}

/** The pipeline: each stage's count and its bar height, scaled to the busiest stage. */
export function funnelBars(jobs) {
  const counts = countByStage(pipelineJobs(jobs));
  const most = Math.max(0, ...counts.map((item) => item.count));
  return counts.map((item) => ({
    stage: item.stage,
    name: STAGE_NAMES[item.stage],
    count: item.count,
    px: most ? Math.max(FUNNEL_MIN_PX, Math.round((item.count / most) * FUNNEL_MAX_PX)) : FUNNEL_MIN_PX,
  }));
}

/** How many inbox items wait for a decision today (Detroit day key). */
export function inboxWaiting(jobs, today) {
  return (Array.isArray(jobs) ? jobs : []).filter((job) => job && inboxBucket(job, today) === "new").length;
}

/** The hero: the next interview (or null) and how many pipeline jobs are still open. */
export function jobsHero(jobs, now = Date.now()) {
  const pipeline = pipelineJobs(jobs);
  return { next: nextInterview(pipeline, now), open: pipeline.filter((job) => !job.outcome).length };
}

/** The jobs a stage chip shows: all of them with no stage picked. */
export function jobsInStage(jobs, stage) {
  const list = Array.isArray(jobs) ? jobs : [];
  return stage ? list.filter((job) => job.stage === stage) : list;
}
