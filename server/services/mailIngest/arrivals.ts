/**
 * 邮件里的到货日：比先后，和给旧订单补空。
 *
 * 每封处理过的信，读出来的日期记在 source_records.process_result.arrivalDay（没写就是空字符串）。
 * 有这一项 = 读过了，补读时跳过。
 */
import { and, asc, eq, gt, inArray, isNotNull, isNull, or, sql } from "drizzle-orm";
import { extractMail } from "../../../src/domain/extract.ts";
import { decideMatch } from "../../../src/domain/match.ts";
import { carrierName } from "../../../shared/domain/names.ts";
import type { AppDb } from "../../db/client.ts";
import { auditLogs, orders, sourceRecords } from "../../db/schema.ts";
import { listMatchCandidates } from "../orders.ts";
import { asFieldLocks } from "../orders/writes.ts";

const arrivalDay = sql<string | null>`${sourceRecords.processResult}->>'arrivalDay'`;
const linkedOrder = sql<string | null>`${sourceRecords.processResult}->>'orderId'`;

/** 进过核实队列的信，补读时按单号对上的那一单。另起一个名字：「按邮件核对」靠 orderId 认信，不能多出来 */
const matchedOrder = sql<string | null>`${sourceRecords.processResult}->>'arrivalOrderId'`;

/** 这单有没有更晚收到的信已经说过到货日。 */
export async function newerArrivalKnown(db: AppDb, orderId: string, receivedAt: Date): Promise<boolean> {
  const [hit] = await db
    .select({ id: sourceRecords.id })
    .from(sourceRecords)
    .where(and(or(eq(linkedOrder, orderId), eq(matchedOrder, orderId)), gt(sourceRecords.receivedAt, receivedAt), sql`${arrivalDay} <> ''`))
    .limit(1);
  return Boolean(hit);
}

const BATCH = 200;
const running = new WeakMap<object, Promise<{ read: number; filled: number }>>();

/**
 * 以前处理过、还没读过到货日的信补读一遍，只填还空着的预计日期；手动定过的不动，不联网。
 * 启动和每日同步都会叫它，同时叫只跑一次。
 */
export function backfillMailArrivals(db: AppDb): Promise<{ read: number; filled: number }> {
  const now = running.get(db);
  if (now) return now;
  const run = backfill(db).finally(() => running.delete(db));
  running.set(db, run);
  return run;
}

async function backfill(db: AppDb) {
  const todo = await db
    .select({ id: sourceRecords.id })
    .from(sourceRecords)
    .where(and(eq(sourceRecords.processStatus, "processed"), isNotNull(sourceRecords.rawText), isNull(arrivalDay)))
    .orderBy(asc(sourceRecords.receivedAt), asc(sourceRecords.id));
  if (!todo.length) return { read: 0, filled: 0 };

  let candidates: Awaited<ReturnType<typeof listMatchCandidates>> | null = null;
  const seen: { id: string; day: string; orderId: string | null }[] = [];
  /** 每单用最后收到的那封说的日期（按收信先后读，后面的盖掉前面的） */
  const latest = new Map<string, { day: string; mailId: string }>();
  for (let i = 0; i < todo.length; i += BATCH) {
    const rows = await db
      .select({ id: sourceRecords.id, subject: sourceRecords.subject, sender: sourceRecords.sender, linkHosts: sourceRecords.linkHosts, rawText: sourceRecords.rawText, receivedAt: sourceRecords.receivedAt, source: sourceRecords.source, orderId: linkedOrder })
      .from(sourceRecords)
      .where(inArray(sourceRecords.id, todo.slice(i, i + BATCH).map((r) => r.id)))
      .orderBy(asc(sourceRecords.receivedAt), asc(sourceRecords.id));
    for (const r of rows) {
      const got = extractMail({ subject: r.subject, from: r.sender, linkHosts: r.linkHosts, bodyText: r.rawText, receivedAt: r.receivedAt, pasted: r.source === "manual" });
      let orderId = r.orderId;
      if (got.eta && !orderId) {
        // 当时进了核实队列的信没记是哪一单：按单号对，只认对得上唯一一单的
        candidates ??= await listMatchCandidates(db);
        const hit = decideMatch({ platform: got.platform, orderNo: got.orderNo, carrier: carrierName(got.carrier) || undefined, trackingNo: got.trackingNo, existing: candidates });
        orderId = hit.result === "update" ? (hit.targetId ?? null) : null;
      }
      seen.push({ id: r.id, day: got.eta ?? "", orderId });
      if (got.eta && orderId) latest.set(orderId, { day: got.eta, mailId: r.id });
    }
    // 让一让：启动时别的请求也在等
    await new Promise((r) => setImmediate(r));
  }

  return db.transaction(async (raw) => {
    const tx = raw as unknown as AppDb;
    let filled = 0;
    for (const [orderId, { day, mailId }] of latest) {
      const [o] = await tx.select({ expected: orders.expectedDeliveryDate, system: orders.systemEta, locks: orders.fieldLocks }).from(orders).where(eq(orders.id, orderId));
      if (!o) continue;
      const locked = Boolean(asFieldLocks(o.locks).expectedDeliveryDate?.locked);
      // 手动定过的只把系统日期记在旁边（「恢复系统估算」用得上）
      const fill = !locked && o.expected == null;
      if (!fill && !(locked && o.system == null)) continue;
      await tx.update(orders).set(fill ? { expectedDeliveryDate: day, systemEta: day } : { systemEta: day }).where(eq(orders.id, orderId));
      if (!fill) continue;
      filled++;
      await tx.insert(auditLogs).values({ actor: "mail_job", action: "order.mail_arrival", objectType: "order", objectId: orderId, summary: `从以前的邮件补上预计日期 ${day}`, diff: { to: day, sourceRecordId: mailId } });
    }
    for (const s of seen) {
      const mark = JSON.stringify({ arrivalDay: s.day, ...(s.orderId ? { arrivalOrderId: s.orderId } : {}) });
      await tx.update(sourceRecords).set({ processResult: sql`coalesce(${sourceRecords.processResult}, '{}'::jsonb) || ${mark}::jsonb` }).where(eq(sourceRecords.id, s.id));
    }
    return { read: seen.length, filled };
  });
}
