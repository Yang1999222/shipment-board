/**
 * mailIngest · 核实队列自己收拾。
 *
 * 快递公司的信常比发货邮件先到：那时包裹还没建，信只能进核实队列；等包裹建好，没人回头再对。
 * 这里回头对一遍，单号已经在看板里的并进去。每次拉完信、手动粘贴后、启动时都叫。
 * 退货、退款的信也一样：看板里没有这一单不新建，先留在队列里；后来有了，信归到那一单，单子不动。
 */
import { and, count, desc, eq, gte, inArray, isNotNull, sql } from "drizzle-orm";
import { orderNoKey } from "../../../shared/domain/orderNo.ts";
import { RETURN_NO_ORDER } from "../../../shared/domain/returnMail.ts";
import { normalizeReviewProposed, reviewSaysCancelled } from "../../../src/lib/reviewProposed.ts";
import type { AppDb } from "../../db/client.ts";
import { auditLogs, orders, reviewItems, sourceRecords } from "../../db/schema.ts";
import { sameNumberOrders, trackingOwners, trackingText, type TrackingOwner } from "../orders.ts";
import { packFromMails } from "../orders/mailParcels.ts";
import { choiceIds } from "../reviewChoices.ts";
import { closeReviewItem } from "../reviewItems.ts";
import { NO_KEYS } from "./deadEnd.ts";
import { applyKnownTracking } from "./knownTracking.ts";
import { settleNeeds } from "./needsAction.ts";
import { needsOfSources } from "./needsRead.ts";
import { isTrustedSender } from "./senders.ts";

const SETTLE = ["missing_keys", "ambiguous_tracking", RETURN_NO_ORDER];

type Waiting = { id: string; reason: string; candidates: unknown; proposed: unknown };

/** 锁住这一条再办；等着的时候可能已经被人处理了，那就不动 */
const whileOpen = (db: AppDb, id: string, run: (tx: AppDb, rowVersion: number) => Promise<boolean>) =>
  db.transaction(async (raw) => {
    const tx = raw as unknown as AppDb;
    const [still] = await tx.select({ status: reviewItems.status, rowVersion: reviewItems.rowVersion }).from(reviewItems).where(eq(reviewItems.id, id)).for("update");
    return still?.status === "open" && (await run(tx, still.rowVersion));
  });

/** 退货、退款的信：后来看板里有了这个订单号，只有一张的归过去，单子不改。同号有几张、有拆开记的，留着让人点 */
async function fileReturns(db: AppDb, rows: readonly Waiting[]): Promise<number> {
  if (!rows.length) return 0;
  // 每次拉完信都叫，多半还是没有：先一次看完有哪些号，对得上的才细看
  const here = new Set((await db.select({ no: orders.orderNo }).from(orders)).map((o) => orderNoKey(o.no)));
  let done = 0;
  for (const r of rows) {
    const { platform, orderNo } = normalizeReviewProposed(r.proposed);
    if (!orderNoKey(orderNo) || !here.has(orderNoKey(orderNo))) continue;
    const ok = await whileOpen(db, r.id, async (tx, rowVersion) => {
      const [same, ...more] = await sameNumberOrders(tx, { platform, orderNo });
      if (!same || more.length || (await choiceIds(tx, r)).length !== 1) return false;
      await closeReviewItem(tx, { id: r.id, rowVersion }, { action: "auto_link", targetOrderId: same.id, note: "看板里有了这个订单号，自动归过去，单子没有改动", sideEffect: { orderId: same.id }, actor: "mail_job", resolvedBy: "mail_job" });
      return true;
    });
    if (ok) done++;
  }
  return done;
}

export async function settleReviews(db: AppDb): Promise<number> {
  await settleNeeds(db);
  const open = await db
    .select({ id: reviewItems.id, reason: reviewItems.reason, candidates: reviewItems.candidates, proposed: reviewItems.proposed, sourceId: reviewItems.sourceRecordId, sender: sourceRecords.sender, receivedAt: sourceRecords.receivedAt })
    .from(reviewItems)
    .innerJoin(sourceRecords, eq(sourceRecords.id, reviewItems.sourceRecordId))
    .where(and(eq(reviewItems.status, "open"), inArray(reviewItems.reason, SETTLE)));
  const needs = await needsOfSources(db, open.map((r) => r.sourceId));
  // 取消信不自动收：是哪一单要人点。要人去办事的也不收：并进去了，首页就不提醒了
  const ready = open.map((r) => ({ ...r, norm: normalizeReviewProposed(r.proposed) })).filter((r) => !needs.has(r.sourceId ?? "") && !reviewSaysCancelled(r.proposed) && isTrustedSender(r.sender));
  // 写着单号的是换货寄来的新包裹，还要挂上去：让人点
  let done = await fileReturns(db, ready.filter((r) => r.reason === RETURN_NO_ORDER && r.norm.orderNo && !r.norm.trackingNo));
  const todo = ready.filter((r) => r.norm.trackingNo && !r.norm.orderNo);
  const owners = todo.length ? await trackingOwners(db) : new Map<string, TrackingOwner[]>();
  for (const r of todo) {
    const known = owners.get(trackingText(r.norm.trackingNo));
    if (!known?.length) continue;
    const ok = await whileOpen(db, r.id, async (tx, rowVersion) => {
      // 只带到货日：这封信是包裹建好之前的，物流状态以后来的查件结果为准。没写到货日就不动订单
      if (r.norm.expectedDeliveryDate) {
        const applied = await applyKnownTracking(tx, known, { extracted: { eta: r.norm.expectedDeliveryDate }, receivedAt: r.receivedAt });
        if (!applied.ok) return false;
      }
      await closeReviewItem(tx, { id: r.id, rowVersion }, {
        action: "auto_link", targetOrderId: known[0]!.orderId, note: "单号已经在看板里，自动并进去", sideEffect: { orderId: known[0]!.orderId, packageId: known[0]!.packageId }, actor: "mail_job", resolvedBy: "mail_job",
      });
      await tx.update(sourceRecords).set({ processResult: sql`coalesce(${sourceRecords.processResult}, '{}'::jsonb) || ${JSON.stringify({ arrivalOrderId: known[0]!.orderId })}::jsonb` }).where(eq(sourceRecords.id, r.sourceId!));
      await packFromMails(tx, known[0]!.orderId);
      return true;
    });
    if (ok) done++;
  }
  if (done) await db.insert(auditLogs).values({ actor: "mail_job", action: "review.settle", objectType: "review_item", summary: `核实队列：${done} 封信的单号已经在看板里，自动并进去`, diff: { done } });
  return done;
}

export type ReviewAuto = {
  days: number;
  linked: { total: number; items: { subject: string; at: string; orderId: string; packageId: string }[] };
  /** 要你办的信，来信之后轨迹写着办好了的；why 写着是照哪一条轨迹 */
  settled: { total: number; items: { subject: string; at: string; orderId: string; packageId: string; why: string }[] };
  skipped: { total: number; items: { subject: string; at: string; source: string }[] };
};

const DAYS = 30;
const SHOWN = 20;

/** 最近 30 天系统自己收好的信：并进已有单的，按轨迹收掉的，和没单号没放进队列的。给人翻看，免得漏了。 */
export async function reviewAuto(db: AppDb, now = new Date()): Promise<ReviewAuto> {
  const since = new Date(now.getTime() - DAYS * 86_400_000);
  /** 系统自己收的核实项，按收的办法分 */
  const closed = async (action: "auto_link" | "auto_done") => {
    const where = and(eq(reviewItems.status, "resolved"), sql`${reviewItems.resolution}->>'action' = ${action}`, gte(reviewItems.resolvedAt, since));
    const rows = await db.select({ subject: sourceRecords.subject, at: sourceRecords.receivedAt, resolution: reviewItems.resolution }).from(reviewItems).innerJoin(sourceRecords, eq(sourceRecords.id, reviewItems.sourceRecordId)).where(where).orderBy(desc(reviewItems.resolvedAt)).limit(SHOWN);
    const [n] = await db.select({ n: count() }).from(reviewItems).where(where);
    return {
      total: Number(n?.n ?? 0),
      items: rows.map((r) => {
        const how = r.resolution as { note?: string | null; sideEffect?: { orderId?: string; packageId?: string } } | null;
        return { subject: r.subject || "（无标题）", at: r.at.toISOString(), orderId: how?.sideEffect?.orderId ?? "", packageId: how?.sideEffect?.packageId ?? "", why: how?.note ?? "" };
      }),
    };
  };
  const skippedWhere = and(eq(sourceRecords.processStatus, "ignored"), isNotNull(sourceRecords.processResult), sql`${sourceRecords.processResult}->>'reason' = ${NO_KEYS}`, gte(sourceRecords.receivedAt, since));
  const skipped = await db.select({ subject: sourceRecords.subject, at: sourceRecords.receivedAt, source: sourceRecords.source }).from(sourceRecords).where(skippedWhere).orderBy(desc(sourceRecords.receivedAt)).limit(SHOWN);
  const [ns] = await db.select({ n: count() }).from(sourceRecords).where(skippedWhere);
  return {
    days: DAYS,
    linked: await closed("auto_link"),
    settled: await closed("auto_done"),
    skipped: { total: Number(ns?.n ?? 0), items: skipped.map((r) => ({ subject: r.subject || "（无标题）", at: r.at.toISOString(), source: r.source })) },
  };
}
