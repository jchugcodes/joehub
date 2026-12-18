import { apiLimiter, store } from "../../../../lib/store.mjs";
import { handleFinancePlan, handleFinanceSavePlan } from "../../../../lib/api.mjs";
import { clientIp, jsonResult } from "../../../../lib/respond";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  return jsonResult(await handleFinancePlan(request.headers, process.env, store, apiLimiter, Date.now(), clientIp(request), request.url));
}

export async function PATCH(request: Request) {
  return jsonResult(await handleFinanceSavePlan(request.headers, process.env, store, apiLimiter, Date.now(), clientIp(request), request));
}
