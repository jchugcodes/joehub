import { apiLimiter, store } from "../../../lib/store.mjs";
import { handleJobsGet, handleJobsPost } from "../../../lib/api.mjs";
import { clientIp, jsonResult } from "../../../lib/respond";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  return jsonResult(await handleJobsGet(request.headers, process.env, store, apiLimiter, Date.now(), clientIp(request)));
}

export async function POST(request: Request) {
  let body: unknown = null;
  try {
    body = await request.json();
  } catch {
    body = null;
  }
  return jsonResult(await handleJobsPost(body, request.headers, process.env, store, apiLimiter, Date.now(), clientIp(request)));
}
