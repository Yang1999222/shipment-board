/**
 * 批量表格导入（v2.14.0）。
 *
 *   POST /api/import/table  {fileName?, rows: TableImportRow[]} → {results}
 */
import type { Route } from "../http/router.ts";
import { send } from "../http/respond.ts";
import { checkRateLimit } from "../rateLimit.ts";
import { readJsonBody } from "../requestGuard.ts";
import { importTable, MAX_IMPORT_ROWS, type TableImportRow } from "../services/tableImport.ts";

export const tableImportRoutes: Route[] = [
  {
    method: "POST",
    pattern: "/api/import/table",
    handle: async ({ req, res, db }) => {
      const limited = checkRateLimit("table_import");
      if (!limited.ok) {
        send(res, 429, { ok: false, code: "rate_limited", message: limited.message });
        return;
      }
      const body = (await readJsonBody(req, 4 * 1024 * 1024)) as Record<string, unknown>;
      const rows = Array.isArray(body.rows) ? body.rows : null;
      if (!rows || !rows.length) {
        send(res, 400, { ok: false, code: "invalid_field", message: "表格里没有可导入的行" });
        return;
      }
      if (rows.length > MAX_IMPORT_ROWS) {
        send(res, 400, { ok: false, code: "too_many", message: `一次最多导入 ${MAX_IMPORT_ROWS} 行` });
        return;
      }
      const clean: TableImportRow[] = rows.map((r, i) => {
        const o = (r && typeof r === "object" ? r : {}) as Record<string, unknown>;
        const str = (k: string) => (typeof o[k] === "string" ? (o[k] as string) : o[k] == null ? null : String(o[k]));
        const q = o.quantity == null || o.quantity === "" ? null : Number(o.quantity);
        return {
          row: Number.isInteger(o.row) ? (o.row as number) : i + 2,
          orderNo: str("orderNo"),
          platform: str("platform"),
          orderedAt: str("orderedAt"),
          name: str("name") || "",
          quantity: q,
          unitPrice: str("unitPrice"),
          amount: str("amount"),
          currency: str("currency"),
          trackingNo: str("trackingNo"),
          carrier: str("carrier"),
          forwarder: str("forwarder"),
          warehouse: str("warehouse"),
        };
      });
      const results = await importTable(db, clean);
      send(res, 200, { ok: true, results });
    },
  },
];
