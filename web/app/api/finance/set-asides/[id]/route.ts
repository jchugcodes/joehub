import { apiLimiter, store } from "../../../../../lib/store.mjs";
import { handleFinanceDeleteSetAside, handleFinancePatchSetAside } from "../../../../../lib/api.mjs";
import { clientIp, jsonResult } from "../../../../../lib/respond";

export const dynamic = "force-dynamic";

export async function PATCH(request: Request, context: { params: Promise<{ id: string }> }) {
  const { id } = await context.params;
  return jsonResult(await handleFinancePatchSetAside(id, request.headers, process.env, store, apiLimiter, Date.now(), clientIp(request), request));
}

export async function DELETE(request: Request, context: { params: Promise<{ id: string }> }) {
  const { id } = await context.params;
  return jsonResult(await handleFinanceDeleteSetAside(id, request.headers, process.env, store, apiLimiter, Date.now(), clientIp(request)));
}
