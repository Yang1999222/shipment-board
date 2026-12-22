/** 补填没登记的采购金额（M1）。入口在进销存页面，但订单归这里写。 */
import { eq } from "drizzle-orm";
import type { AppDb } from "../../db/client.ts";
import { auditLogs, orders } from "../../db/schema.ts";
import { currentActor } from "../../identity.ts";
import { fail, type Done, type StockFail } from "../actionResult.ts";
import { normalizeCurrency } from "../fxRates.ts";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** 补填没登记金额的订单：写订单实付（按商品行摊到件）。只补空的，不覆盖已有的。 */
export async function fillOrderCosts(db: AppDb, raw: unknown, now = new Date()): Promise<Done | StockFail> {
  const items = Array.isArray(raw) ? raw : [];
  if (!items.length || items.length > 500) return fail(400, "没有要补填的订单");
  const clean: { id: string; amount: string; currency: string }[] = [];
  for (const it of items as Record<string, unknown>[]) {
    const amount = String(it?.amount ?? "").replace(/[,，\s]/g, "");
    const currency = normalizeCurrency(String(it?.currency ?? ""));
    if (!UUID.test(String(it?.orderId)) || !currency || !/^\d{1,12}(\.\d{1,4})?$/.test(amount) || Number(amount) <= 0) return fail(400, "金额要大于 0，并选好币种");
    clean.push({ id: String(it.orderId), amount, currency });
  }
  return db.transaction(async (tx) => {
    let changed = 0;
    for (const c of clean) {
      const [o] = await tx.select({ amount: orders.amount, v: orders.rowVersion }).from(orders).where(eq(orders.id, c.id));
      if (!o || (o.amount != null && Number(o.amount) > 0)) continue;
      await tx.update(orders).set({ amount: c.amount, currency: c.currency, rowVersion: o.v + 1, updatedAt: now }).where(eq(orders.id, c.id));
      await tx.insert(auditLogs).values({ actor: currentActor(), action: "order.fill_cost", objectType: "order", objectId: c.id, summary: `补填采购金额 ${c.amount} ${c.currency}`, diff: c });
      changed++;
    }
    return { ok: true as const, changed };
  });
}
