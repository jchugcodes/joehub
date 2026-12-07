import { apiLimiter, store } from "../../../../../lib/store.mjs";
import { handleFinanceSaveAccountGroups } from "../../../../../lib/api.mjs";
import { clientIp, jsonResult } from "../../../../../lib/respond";

export const dynamic = "force-dynamic";

// Saves the whole list of account groups at once (name, accounts, hidden), so a repeat is harmless.
export async function PUT(request: Request) {
  return jsonResult(await handleFinanceSaveAccountGroups(request.headers, process.env, store, apiLimiter, Date.now(), clientIp(request), request));
}
