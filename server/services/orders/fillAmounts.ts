/** 补填没登记的采购金额（M1）。入口在进销存页面，但订单归这里写。 */
import type { MailedAmount, UnpricedOrder, UnpricedOrders } from "../../../shared/contracts/stock.ts";
import { defaultCurrency } from "../../../shared/domain/orderPaste.ts";
import { holdsMoney } from "../../../shared/domain/stock.ts";
import { eq } from "drizzle-orm";
import type { AppDb } from "../../db/client.ts";
import { auditLogs, orders } from "../../db/schema.ts";
import { currentActor } from "../../identity.ts";
import { fail, type Done, type StockFail } from "../actionResult.ts";
import { normalizeCurrency } from "../fxRates.ts";
import { keptOrders, mailAmounts } from "../mailIngest/amounts.ts";
import type { StockData } from "../stock/view.ts";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** 哪些单没登记金额：件的成本是空的，订单上也没有金额。最近下单在前，和亚马逊的订单页一个顺序。 */
export async function unpricedOrders(db: AppDb, data: StockData): Promise<UnpricedOrders> {
  const rows = new Map((await db.select({ id: orders.id, orderNo: orders.orderNo, platform: orders.platform, amount: orders.amount, currency: orders.currency }).from(orders)).map((o) => [o.id, o]));
  const groups = new Map<string, StockData["units"]>();
  for (const u of data.units) if (!u.surplus) groups.set(u.orderId, [...(groups.get(u.orderId) ?? []), u]);
  const list: Omit<UnpricedOrder, "mailed">[] = [];
  let noRate = 0;
  for (const [orderId, units] of groups) {
    const missing = units.filter((u) => u.cost?.total == null && u.saleState !== "written_off");
    const o = rows.get(orderId);
    if (!missing.length || !o) continue;
    if (o.amount != null) {
      noRate++;
      continue;
    }
    const u = missing[0]!;
    list.push({
      orderId, orderNo: u.orderNo, platform: u.platform, name: u.name, kinds: new Set(units.map((x) => x.name)).size, pieces: units.length,
      thumb: u.thumb, orderedDay: u.orderedDay, dayRecorded: u.dayRecorded, currency: defaultCurrency(u.platform, normalizeCurrency(o.currency)), held: missing.some(holdsMoney),
    });
  }
  const [mailed, kept] = await Promise.all([mailAmounts(db, list.map((o) => rows.get(o.orderId)!)), keptOrders(db)]);
  const clues = (id: string): MailedAmount[] => {
    const v = kept.has(id) ? undefined : mailed.get(id);
    return [...(v?.paid ? [{ ...v.paid, what: "合计" }] : []), ...(v?.maybe ?? [])].map((m) => ({ amount: String(m.amount), currency: m.currency, what: m.what }));
  };
  return { ok: true, orders: list.map((o) => ({ ...o, mailed: clues(o.orderId) })), noRate };
}

/** 补填没登记金额的订单：写订单实付（按商品行摊到件）。只补空的，不覆盖已有的。 */
export async function fillOrderCosts(db: AppDb, raw: unknown, now = new Date()): Promise<Done | StockFail> {
  const items = Array.isArray(raw) ? raw : [];
  if (!items.length || items.length > 500) return fail(400, "没有要补填的订单");
  const clean: { id: string; amount: string; currency: string }[] = [];
  for (const it of items as Record<string, unknown>[]) {
    // 逗号只当千分位：「49,99」不能变成 4999
    const text = String(it?.amount ?? "").replace(/，/g, ",").replace(/\s/g, "");
    const amount = /^\d{1,3}(,\d{3})+(\.\d+)?$/.test(text) ? text.replace(/,/g, "") : text;
    const currency = normalizeCurrency(String(it?.currency ?? ""));
    if (!UUID.test(String(it?.orderId)) || !currency || !/^\d{1,12}(\.\d{1,4})?$/.test(amount) || Number(amount) <= 0) return fail(400, "金额要大于 0，并选好币种");
    if (currency === "JPY" && !Number.isInteger(Number(amount))) return fail(400, "日元金额没有小数");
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
