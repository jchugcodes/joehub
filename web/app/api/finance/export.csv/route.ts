import { apiLimiter, store } from "../../../../lib/store.mjs";
import { handleFinanceExport } from "../../../../lib/api.mjs";
import { clientIp, jsonResult } from "../../../../lib/respond";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const result: { status: number; body?: unknown; csv?: string; filename?: string } = await handleFinanceExport(
    request.headers,
    process.env,
    store,
    apiLimiter,
    Date.now(),
    clientIp(request),
    request.url,
  );
  if (typeof result.csv !== "string") return jsonResult({ status: result.status, body: result.body });
  return new Response(result.csv, {
    status: 200,
    headers: {
      "content-type": "text/csv; charset=utf-8",
      "content-disposition": `attachment; filename="${result.filename}"`,
      "cache-control": "no-store",
    },
  });
}
