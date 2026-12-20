import { TodayScreen } from "../components/TodayScreen";
import { HomeSkeleton } from "../components/Skeleton";
import { readSkeletonHold } from "../lib/skeleton-gate.mjs";
import { skeletonHoldsEnabled } from "../lib/skeleton-flag.mjs";

export const dynamic = "force-dynamic";

/** TD: Home is Today. The screen reads /api/today once on the client; ?xd= holds a state for review. */
export default async function HomePage({
  searchParams,
}: {
  searchParams?: Promise<Record<string, string | string[] | undefined>>;
}) {
  const params = (await searchParams) || {};
  const xd = typeof params.xd === "string" ? params.xd : "";
  const asOf = typeof params.asOf === "string" ? params.asOf : "";
  const hold = readSkeletonHold(xd ? `?xd=${xd}` : "", skeletonHoldsEnabled());
  if (hold === "skel") return <HomeSkeleton />;
  return <TodayScreen hold={hold} asOf={asOf} />;
}
