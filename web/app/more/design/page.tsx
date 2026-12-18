import { notFound } from "next/navigation";
import { DesignPreview } from "../../../components/DesignPreview";
import { productionNav } from "../../../lib/live-pages.mjs";

/**
 * DS: the design-system pieces with fictional data, for checking on a Vercel preview. Production never
 * shows it: the middleware gate (lib/live-pages.mjs isGatedPath) redirects /more/* there, and this
 * page also answers 404 on its own if it is ever reached in production.
 */
export const dynamic = "force-dynamic";

export default function DesignPage() {
  if (productionNav(process.env)) notFound();
  return <DesignPreview />;
}
