/**
 * v3.1 卖出表格导入（R2.6、§7.2）。浏览器读文件、挑出要用的几列，这里不收文件，也不收买家资料。
 *
 *   POST /api/sales/import/preview  { channelId, rows: ImportRow[], choices?, returns? } → ImportPreview
 *   POST /api/sales/import/commit   ImportCommitBody → ImportCommitResult；
 *        库存和预览时不一样：409 { code: "stock_changed", message, preview }，一笔都没写
 */
import { send } from "../http/respond.ts";
import type { Route, RouteContext } from "../http/router.ts";
import { checkRateLimit } from "../rateLimit.ts";
import { readJsonBody } from "../requestGuard.ts";
import { commitSalesImport, previewSalesImport } from "../services/sales/import.ts";
import { projectForRole } from "../services/stock/redact.ts";
import type { AppDb } from "../db/client.ts";

const route = (verb: "preview" | "commit", run: (db: AppDb, body: Record<string, unknown>) => Promise<{ ok: boolean; status?: number }>): Route => ({
  method: "POST",
  pattern: `/api/sales/import/${verb}`,
  helper: true,
  handle: async ({ req, res, db }: RouteContext) => {
    const limited = checkRateLimit(`sales_import_${verb}`);
    if (!limited.ok) return send(res, 429, { ok: false, code: "rate_limited", message: limited.message });
    const body = await readJsonBody(req, 4 * 1024 * 1024);
    const r = await run(db, (body && typeof body === "object" && !Array.isArray(body) ? body : {}) as Record<string, unknown>);
    send(res, r.ok ? 200 : (r.status ?? 400), projectForRole(r));
  },
});

export const salesImportRoutes: Route[] = [route("preview", previewSalesImport), route("commit", commitSalesImport)];
