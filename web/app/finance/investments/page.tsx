import { notFound } from "next/navigation";
import { FinanceInvestments } from "../../../components/FinanceInvestments";
import { investmentsVisible } from "../../../lib/investments-flag.mjs";

export const dynamic = "force-dynamic";

// Hidden in production unless JOEHUB_SHOW_INVESTMENTS=1. Not in any nav.
export default function InvestmentsPage() {
  if (!investmentsVisible(process.env)) notFound();
  return <FinanceInvestments />;
}
