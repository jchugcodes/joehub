import { apiLimiter, store } from "../../../../lib/store.mjs";
import { handleFinanceInvestments } from "../../../../lib/api.mjs";
import { clientIp, jsonResult } from "../../../../lib/respond";

export const dynamic = "force-dynamic";

// Read-only on purpose. Archer's save functions come later.
export async function GET(request: Request) {
  return jsonResult(await handleFinanceInvestments(request.headers, process.env, store, apiLimiter, Date.now(), clientIp(request), request.url));
}
