/**
 * 下单日期空着的单，按订单号记上（成本按下单那天的汇率折人民币，要有它才准）。
 * 日期从两处来：下单确认信的收信时间（mailIngest/orderDays.ts）、从亚马逊订单页粘贴的文字。
 * 只填空的；已经有日期的、人在编辑里改过或清空过的都不动。拆成「号-2」的跟着整单。
 */
import { and, eq, isNotNull, isNull } from "drizzle-orm";
import { orderNoKey, wholeOrderNo } from "../../../shared/domain/orderNo.ts";
import type { AppDb } from "../../db/client.ts";
import { auditLogs, orders } from "../../db/schema.ts";
import { currentActor } from "../../identity.ts";
import { fail, type Done, type StockFail } from "../actionResult.ts";
import { shanghaiDay } from "../fxRates.ts";
import { asFieldLocks } from "./writes.ts";

const keysOf = (no: string | null) => [orderNoKey(no), orderNoKey(wholeOrderNo(no))].filter(Boolean);

/** 还没有下单日期、可以自动记的单 */
export async function undatedOrders(db: AppDb): Promise<{ id: string; keys: string[]; v: number }[]> {
  const rows = await db.select({ id: orders.id, no: orders.orderNo, locks: orders.fieldLocks, v: orders.rowVersion }).from(orders).where(and(isNull(orders.orderedAt), isNotNull(orders.orderNo)));
  return rows.filter((o) => !asFieldLocks(o.locks).orderedAt?.locked).map((o) => ({ id: o.id, keys: keysOf(o.no), v: o.v })).filter((o) => o.keys.length);
}

export async function writeOrderDays(db: AppDb, undated: Awaited<ReturnType<typeof undatedOrders>>, days: ReadonlyMap<string, Date>, by: { actor: string; action: string; from: string }, now = new Date()): Promise<number> {
  let changed = 0;
  for (const o of undated) {
    const orderedAt = o.keys.map((k) => days.get(k)).find(Boolean);
    if (!orderedAt) continue;
    const done = await db.update(orders).set({ orderedAt, rowVersion: o.v + 1, updatedAt: now }).where(and(eq(orders.id, o.id), isNull(orders.orderedAt))).returning({ id: orders.id });
    if (!done.length) continue;
    changed++;
    const day = shanghaiDay(orderedAt);
    await db.insert(auditLogs).values({ actor: by.actor, action: by.action, objectType: "order", objectId: o.id, summary: `从${by.from}记上下单日期 ${day}`, diff: { orderedAt: orderedAt.toISOString() } });
  }
  return changed;
}

/** 「补价格」里粘贴的订单页认出来的日期。原文不上传，只传订单号和日期。 */
export async function fillOrderDaysByNo(db: AppDb, raw: unknown, now = new Date()): Promise<Done | StockFail> {
  const items = Array.isArray(raw) ? (raw as Record<string, unknown>[]) : [];
  if (!items.length || items.length > 500) return fail(400, "没有要记的下单日期");
  const days = new Map<string, Date>();
  for (const it of items) {
    const [key, day] = [orderNoKey(String(it?.orderNo ?? "")), String(it?.day ?? "")];
    const at = /^20\d{2}-\d{2}-\d{2}$/.test(day) ? new Date(`${day}T00:00:00Z`) : null;
    if (!key || !at || Number.isNaN(at.getTime()) || at.toISOString().slice(0, 10) !== day || day > shanghaiDay(now)) return fail(400, "下单日期看不懂，或是将来的日子");
    days.set(key, at);
  }
  return db.transaction(async (raw) => {
    const tx = raw as unknown as AppDb;
    return { ok: true as const, changed: await writeOrderDays(tx, await undatedOrders(tx), days, { actor: currentActor(), action: "order.fill_day", from: "粘贴的订单页" }, now) };
  });
}
