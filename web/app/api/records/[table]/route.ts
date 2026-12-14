import { withIngestHeaders } from "../../../../lib/ingest.mjs";
import { handleRecords } from "../../../../lib/records.mjs";
import { apiLimiter, store } from "../../../../lib/store.mjs";
import { clientIp, jsonResult } from "../../../../lib/respond";

export const dynamic = "force-dynamic";

async function respond(request: Request, table: string, method: "GET" | "POST") {
  const rawBody = method === "POST" ? await request.text() : "";
  try {
    const result = await handleRecords({
      method,
      table,
      rawBody,
      headers: request.headers,
      env: process.env,
      now: Date.now(),
      store,
      limiter: apiLimiter,
      ip: clientIp(request),
    });
    const status = typeof result.status === "number" ? result.status : 503;
    const body = result.body ?? { detail: "unavailable" };
    return withIngestHeaders(jsonResult({ status, body }), result);
  } catch {
    return jsonResult({ status: 503, body: { detail: "unavailable" } });
  }
}

export async function GET(request: Request, context: { params: Promise<{ table: string }> }) {
  const { table } = await context.params;
  return respond(request, table, "GET");
}

export async function POST(request: Request, context: { params: Promise<{ table: string }> }) {
  const { table } = await context.params;
  return respond(request, table, "POST");
}
