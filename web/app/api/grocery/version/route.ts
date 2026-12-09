import { apiLimiter, store } from "../../../../lib/store.mjs";
import { handleVersionGet } from "../../../../lib/api.mjs";
import { clientIp, jsonResult } from "../../../../lib/respond";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  return jsonResult(await handleVersionGet("grocery", request.headers, process.env, store, apiLimiter, Date.now(), clientIp(request)));
}
