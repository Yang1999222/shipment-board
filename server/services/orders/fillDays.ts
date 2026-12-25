/**
 * 下单日期空着的单，按订单号记上（成本按下单那天的汇率折人民币，要有它才准）。
 * 日期从两处来：下单确认信的收信时间（mailIngest/orderDays.ts）、从亚马逊订单页粘贴的文字。
 * 只填空的；已经有日期的、人在编辑里改过或清空过的都不动。拆成「号-2」的跟着整单。
 * 存的是北京那天的零点（UTC 写法），和编辑里选日期一样，按哪个时区看都是同一天。
 */
import { and, eq, inArray, isNotNull, sql } from "drizzle-orm";
import { orderNoKey, wholeOrderNo } from "../../../shared/domain/orderNo.ts";
import type { AppDb } from "../../db/client.ts";
import { auditLogs, orders } from "../../db/schema.ts";
import { currentActor } from "../../identity.ts";
import { fail, type Done, type StockFail } from "../actionResult.ts";
import { shanghaiDay } from "../fxRates.ts";
import { asFieldLocks } from "./writes.ts";

export const MAIL_DAY = "order.mail_day";
const dayStart = (day: string) => new Date(`${day}T00:00:00Z`);

/** `days`：订单号（统一写法）→ 北京日期。`mail`：从信里来的，信比录入还晚的不记，更早的信能把信记的日期往前改。 */
export async function writeOrderDays(db: AppDb, days: ReadonlyMap<string, string>, by: "mail" | "paste", now = new Date()): Promise<number> {
  if (!days.size) return 0;
  const rows = await db.select({ id: orders.id, no: orders.orderNo, at: orders.orderedAt, created: orders.createdAt, locks: orders.fieldLocks, v: orders.rowVersion }).from(orders).where(isNotNull(orders.orderNo));
  const hits = rows.flatMap((o) => {
    const day = days.get(orderNoKey(o.no)) ?? days.get(orderNoKey(wholeOrderNo(o.no)));
    if (!day || asFieldLocks(o.locks).orderedAt?.locked) return [];
    if (by === "paste") return o.at ? [] : [{ ...o, day }];
    return day <= shanghaiDay(o.created) && (!o.at || day < shanghaiDay(o.at)) ? [{ ...o, day }] : [];
  });
  const dated = hits.filter((o) => o.at).map((o) => o.id);
  const byMail = new Map(dated.length ? (await db.select({ id: auditLogs.objectId, at: sql<string>`max(${auditLogs.diff}->>'orderedAt')` }).from(auditLogs).where(and(inArray(auditLogs.objectId, dated), eq(auditLogs.action, MAIL_DAY))).groupBy(auditLogs.objectId)).map((l) => [l.id, l.at]) : []);
  let changed = 0;
  for (const o of hits) {
    // 已经有日期的，只有信记上的才往前改
    if (o.at && !byMail.has(o.id)) continue;
    const orderedAt = dayStart(o.day);
    const done = await db.update(orders).set({ orderedAt, rowVersion: o.v + 1, updatedAt: now }).where(and(eq(orders.id, o.id), eq(orders.rowVersion, o.v))).returning({ id: orders.id });
    if (!done.length) continue;
    changed++;
    await db.insert(auditLogs).values({
      actor: by === "mail" ? "mail_job" : currentActor(), action: by === "mail" ? MAIL_DAY : "order.fill_day", objectType: "order", objectId: o.id,
      summary: `从${by === "mail" ? "订单确认信" : "粘贴的订单页"}记上下单日期 ${o.day}`, diff: { orderedAt: orderedAt.toISOString() },
    });
  }
  return changed;
}

/** 「补价格」里粘贴的订单页认出来的日期。原文不上传，只传订单号和日期。 */
export async function fillOrderDaysByNo(db: AppDb, raw: unknown, now = new Date()): Promise<Done | StockFail> {
  const items = Array.isArray(raw) ? (raw as Record<string, unknown>[]) : [];
  if (!items.length || items.length > 500) return fail(400, "没有要记的下单日期");
  const days = new Map<string, string>();
  for (const it of items) {
    const [key, day] = [orderNoKey(String(it?.orderNo ?? "")), String(it?.day ?? "")];
    const at = /^20\d{2}-\d{2}-\d{2}$/.test(day) ? dayStart(day) : null;
    if (!key || !at || Number.isNaN(at.getTime()) || at.toISOString().slice(0, 10) !== day) return fail(400, "下单日期看不懂");
    // 日本比北京早一小时：半夜下的单，页面上写的可能是北京的明天。等到了那天再记
    if (day <= shanghaiDay(now)) days.set(key, day);
  }
  return db.transaction(async (raw) => ({ ok: true as const, changed: await writeOrderDays(raw as unknown as AppDb, days, "paste", now) }));
}
