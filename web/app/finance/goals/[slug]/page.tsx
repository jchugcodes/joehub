"use client";

import { useParams } from "next/navigation";
import { FinanceGoals } from "../../../../components/FinanceGoals";

export default function GoalDetailPage() {
  const params = useParams<{ slug: string }>();
  const slug = typeof params.slug === "string" ? params.slug : "";
  return <FinanceGoals selectedSlug={slug} />;
}
