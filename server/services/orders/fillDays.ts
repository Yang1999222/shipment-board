/**
 * 下单日期空着的单，按订单号记上（成本按下单那天的汇率折人民币，要有它才准）。
 * 日期从两处来：下单确认信的收信时间（mailIngest/orderDays.ts）、从亚马逊订单页粘贴的文字。
 * 只填空的；已经有日期的、人在编辑里改过或清空过的都不动。拆成「号-2」的跟着整单。
 * 存的是北京那天的零点（UTC 写法），和编辑里选日期一样，按哪个时区看都是同一天。
 *
 * 信记的日期，操作记录里留着当时的订单号。订单号后来改成了别的，那个日期就不作数：清空，再按新号的信记。
 */
import { and, desc, eq, inArray, isNotNull } from "drizzle-orm";
import { orderNoKey, wholeOrderNo } from "../../../shared/domain/orderNo.ts";
import type { AppDb } from "../../db/client.ts";
import { auditLogs, orders } from "../../db/schema.ts";
import { currentActor } from "../../identity.ts";
import { fail, type Done, type StockFail } from "../actionResult.ts";
import { shanghaiDay } from "../fxRates.ts";
import { asFieldLocks } from "./writes.ts";

const MAIL_DAY = "order.mail_day";
/** 先录入、确认信后到：隔这么久以内的，说的还是这次下单 */
const LATE_MS = 60 * 60 * 1000;
const dayStart = (day: string) => new Date(`${day}T00:00:00Z`);

/** 整号和「号-2」都算同一单 */
const keysOf = (no: string | null) => [orderNoKey(no), orderNoKey(wholeOrderNo(no))].filter(Boolean);

type MailDay = { /** 信记的那天；清空过的是空的 */ day: string | null; /** 当时的订单号 */ no: string | null };

/** 每单最后一次从信记下的日期。不给 `orderIds` 就是全部。 */
async function lastMailDays(db: AppDb, orderIds?: string[]): Promise<Map<string, MailDay>> {
  if (orderIds && !orderIds.length) return new Map();
  const logs = await db.selectDistinctOn([auditLogs.objectId], { id: auditLogs.objectId, diff: auditLogs.diff }).from(auditLogs)
    .where(and(eq(auditLogs.action, MAIL_DAY), orderIds ? inArray(auditLogs.objectId, orderIds) : isNotNull(auditLogs.objectId)))
    .orderBy(auditLogs.objectId, desc(auditLogs.createdAt));
  return new Map(logs.map((l) => {
    const d = l.diff as { orderedAt?: string | null; orderNo?: string | null } | null;
    return [l.id!, { day: d?.orderedAt ? shanghaiDay(new Date(d.orderedAt)) : null, no: d?.orderNo ?? null }];
  }));
}

type Dated = { no: string | null; at: Date | null };
/** 现在的日期还是信记的那天 */
const byMail = (o: Dated, m: MailDay | undefined) => Boolean(m?.day && o.at && m.day === shanghaiDay(o.at));
/** 是信记的，但信说的是另一个订单号 */
const isStale = (o: Dated, m: MailDay | undefined) => byMail(o, m) && Boolean(m!.no) && !keysOf(o.no).some((k) => keysOf(m!.no).includes(k));

const mailDayLog = (orderId: string, no: string | null, day: string | null) => ({
  actor: "mail_job", action: MAIL_DAY, objectType: "order", objectId: orderId,
  summary: day ? `从订单确认信记上下单日期 ${day}` : "订单号改了，原来从信记的下单日期不作数",
  diff: { orderedAt: day && dayStart(day).toISOString(), orderNo: no },
});

/** 正要把订单号改成 `no`：现在的日期 `at` 是按旧号的信记的，就返回 true，调的人去清空。 */
export async function dropMailDay(db: AppDb, orderId: string, at: Date, no: string | null): Promise<boolean> {
  if (!isStale({ no, at }, (await lastMailDays(db, [orderId])).get(orderId))) return false;
  await db.insert(auditLogs).values(mailDayLog(orderId, no, null));
  return true;
}

const numberedOrders = (db: AppDb) =>
  db.select({ id: orders.id, no: orders.orderNo, at: orders.orderedAt, created: orders.createdAt, locks: orders.fieldLocks, v: orders.rowVersion }).from(orders).where(isNotNull(orders.orderNo));

async function setDay(db: AppDb, o: { id: string; v: number }, day: string | null, now: Date): Promise<boolean> {
  const done = await db.update(orders).set({ orderedAt: day ? dayStart(day) : null, rowVersion: o.v + 1, updatedAt: now }).where(and(eq(orders.id, o.id), eq(orders.rowVersion, o.v))).returning({ id: orders.id });
  return done.length > 0;
}

/**
 * 从确认信记。`mails`：订单号（统一写法）→ 最早那封的收信时间；`all`：所有的信都看过了，新号没有信的才能清空。
 * 比录入晚一小时以上的信说的不是这次，不记；现在还是信记的那天的，更早的信能往前改。
 */
export async function writeMailDays(db: AppDb, mails: ReadonlyMap<string, Date>, all: boolean, now = new Date()): Promise<number> {
  if (!mails.size && !all) return 0;
  const rows = (await numberedOrders(db)).flatMap((o) => {
    if (asFieldLocks(o.locks).orderedAt?.locked) return [];
    const mail = keysOf(o.no).map((k) => mails.get(k)).find(Boolean);
    return [{ ...o, day: mail && mail.getTime() <= o.created.getTime() + LATE_MS ? shanghaiDay(mail) : null }];
  });
  const last = await lastMailDays(db, all ? undefined : rows.filter((o) => o.at && o.day).map((o) => o.id));
  let changed = 0;
  for (const o of rows) {
    const m = last.get(o.id);
    const stale = isStale(o, m);
    const write = o.day != null && (!o.at || stale || (byMail(o, m) && o.day < m!.day!));
    if (!write && !(stale && all)) continue;
    if (!(await setDay(db, o, o.day, now))) continue;
    changed++;
    await db.insert(auditLogs).values(mailDayLog(o.id, o.no, o.day));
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
  return db.transaction(async (raw) => {
    const tx = raw as unknown as AppDb;
    let changed = 0;
    for (const o of days.size ? await numberedOrders(tx) : []) {
      const day = keysOf(o.no).map((k) => days.get(k)).find(Boolean);
      if (!day || o.at || asFieldLocks(o.locks).orderedAt?.locked || !(await setDay(tx, o, day, now))) continue;
      changed++;
      await tx.insert(auditLogs).values({
        actor: currentActor(), action: "order.fill_day", objectType: "order", objectId: o.id,
        summary: `从粘贴的订单页记上下单日期 ${day}`, diff: { orderedAt: dayStart(day).toISOString() },
      });
    }
    return { ok: true as const, changed };
  });
}
