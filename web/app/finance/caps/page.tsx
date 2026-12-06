import { redirect } from "next/navigation";
import { capsPath } from "../../../lib/spending-href.mjs";

export const dynamic = "force-dynamic";

/** Caps are edited in a sheet over Spending's week view; this keeps old links working. */
export default async function CapsRedirect({
  searchParams,
}: {
  searchParams?: Promise<Record<string, string | string[] | undefined>>;
}) {
  redirect(capsPath((await searchParams) || {}));
}
