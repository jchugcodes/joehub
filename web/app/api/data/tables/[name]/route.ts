import { handleData } from "../../../../../lib/data-viewer.mjs";
import { apiLimiter, store } from "../../../../../lib/store.mjs";
import { clientIp, jsonResult } from "../../../../../lib/respond";

export const dynamic = "force-dynamic";

export async function GET(request: Request, context: { params: Promise<{ name: string }> }) {
  const { name } = await context.params;
  try {
    const result = await handleData({
      table: name,
      search: new URL(request.url).searchParams,
      headers: request.headers,
      env: process.env,
      now: Date.now(),
      store,
      limiter: apiLimiter,
      ip: clientIp(request),
    });
    return jsonResult({ status: typeof result.status === "number" ? result.status : 503, body: result.body ?? { detail: "unavailable" } });
  } catch {
    return jsonResult({ status: 503, body: { detail: "unavailable" } });
  }
}
