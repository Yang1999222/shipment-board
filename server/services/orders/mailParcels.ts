/**
 * 收到发货、派送、签收信以后，按信里写的商品记下「哪件在哪个包裹」（v3.11.0）。怎么分见 shared/domain/mailParcels.ts。
 *
 * - 每次都把这一单收到过的信合起来重新算：同一封读几遍、先来后到，结果一样；第二个包裹来了，第一个装了什么也一起补上。
 * - 只有一个包裹的不写，库存本来就当全在里面。
 * - 人分过的不动：操作记录里有分配、有改包裹的；或者现在的分配不是照信写的（导表、恢复备份带来的）。
 * - 还并着别的单的不动：恢复的时候，照信写的那几行会留在别人的包裹里。旧做法合箱另建了出库包裹的也不动，货在哪要看出库那个。
 * - 核实队列里人关联、新建到这一单的信也算收到过；点了忽略的不算。
 * - 合箱、转运后面几段的单号不是商家发的货，只认第一段的单号；转运商的信不看。
 */
import { and, asc, eq, inArray, isNotNull, ne, or, sql } from "drizzle-orm";
import { isOrderConfirmation, isReturnMail } from "../../../shared/domain/mailItems.ts";
import { isParcelMail, parcelShares, type BoxMail, type MailShare } from "../../../shared/domain/mailParcels.ts";
import { groupMap } from "../../../shared/domain/groupMap.ts";
import { foldRepeats } from "../../../shared/domain/stock.ts";
import type { AppDb } from "../../db/client.ts";
import { auditLogs, consolidationPackages, costEntries, orderItemAllocations, orderItems, orderPackages, orders, packageLegs, packages, reviewItems, saleLines, sourceRecords, stockUnits } from "../../db/schema.ts";
import { detectForwarder } from "../forwarding.ts";
import { storedMails } from "../mailIngest/amounts.ts";
import { withBoxes } from "./boxes.ts";
import { refreshOrderStatus } from "./lifecycle.ts";
import { withOrder } from "./lock.ts";
import { mergedInto } from "./mergedInto.ts";
import { trackingText } from "./roughMatch.ts";
import { splitOrders } from "./splitOrders.ts";

/** 照信分的，记在操作记录里；diff.shares 是当时分好的整份 */
export const MAIL_PARCELS = "order.mail_parcels";
/** 人分的：「商品分配」、导表；运单详情的「包裹和商品」，只改了价格、单号的不算 */
const REPLACED = "order.allocations_replace";
const PARCELS = "order.parcels";

/** 商家说「这个包裹发了、到了」的信。退货、下单确认、转运商的不是。 */
export const tellsParcel = (m: { subject?: string | null; sender?: string | null }): boolean =>
  isParcelMail(m.subject) && !isReturnMail(m.subject) && !isOrderConfirmation(m.subject) && !detectForwarder(`${m.sender ?? ""}\n${m.subject ?? ""}`);

const spot = (s: { itemId: string; packageId: string }) => `${s.itemId}|${s.packageId}`;

/** 照这一单收到过的信重新分一遍；没有变化就什么都不写。可以随时调。 */
export async function packFromMails(db: AppDb, orderId: string): Promise<void> {
  const linked = await db.select({ id: packages.id }).from(orderPackages).innerJoin(packages, eq(packages.id, orderPackages.packageId)).where(and(eq(orderPackages.orderId, orderId), ne(packages.stage, "cancelled"))).limit(2);
  if (linked.length > 1) await withOrder(db, orderId, async (tx) => pack(tx, orderId));
}

async function pack(db: AppDb, orderId: string): Promise<void> {
  const logs = await db
    .select({ action: auditLogs.action, shares: sql<MailShare[] | null>`${auditLogs.diff}->'shares'`, renamed: sql<boolean>`${auditLogs.diff}->'patch'->'itemName' IS NOT NULL`, assigned: sql<boolean>`coalesce(${auditLogs.diff}->'assigned' = 'true'::jsonb, false)` })
    .from(auditLogs)
    .where(and(eq(auditLogs.objectType, "order"), eq(auditLogs.objectId, orderId), inArray(auditLogs.action, [REPLACED, PARCELS, MAIL_PARCELS, "order.field_patch"])))
    .orderBy(asc(auditLogs.createdAt));
  if (logs.some((l) => l.action === REPLACED || (l.action === PARCELS && l.assigned))) return;
  const items = await db.select().from(orderItems).where(eq(orderItems.orderId, orderId)).orderBy(orderItems.id);
  if (!items.length) return;
  const byMail = logs.flatMap((l) => (l.action === MAIL_PARCELS ? [l.shares ?? []] : []));
  const written = new Set(byMail.flat().map(spot));
  const rows = await withBoxes(db, items);
  const before = rows.flatMap((r) => r.boxes.map((b) => ({ itemId: r.id, packageId: b.packageId, quantity: b.quantity })));
  if (before.some((s) => !written.has(spot(s))) || (await mergedInto(db, [orderId])).has(orderId)) return;

  const boxes = await parcels(db, orderId);
  if (!boxes) return;
  const names = new Map(items.map((i) => [i.id, i.name]));
  const now = parcelShares(foldRepeats(rows), new Map(items.map((i) => [i.id, i.quantity])), boxes, await parcelMails(db, orderId, boxes), {
    was: logs.some((l) => l.renamed) ? (byMail.at(-1) ?? []).filter((s) => !s.rest) : [],
    held: await heldUnits(db, items.map((i) => i.id)),
  });
  // 取消了的那几行照原样留着
  const off = new Set(items.flatMap((i) => (i.cancelled ? [i.id] : [])));
  const old = before.filter((s) => !off.has(s.itemId));
  const text = (list: readonly MailShare[]) => list.map((s) => `${spot(s)}|${s.quantity}`).sort().join();
  if (text(old) === text(now)) return;

  const stale = [...new Set(old.map((s) => s.itemId))];
  if (stale.length) await db.delete(orderItemAllocations).where(inArray(orderItemAllocations.orderItemId, stale));
  if (now.length) await db.insert(orderItemAllocations).values(now.map((s) => ({ orderItemId: s.itemId, packageId: s.packageId, quantity: s.quantity })));
  await db.insert(auditLogs).values({
    actor: "mail_job", action: MAIL_PARCELS, objectType: "order", objectId: orderId,
    summary: now.length ? `按发货信分好包裹：${now.map((s) => `「${names.get(s.itemId)!.slice(0, 40)}」${s.quantity} 件在 ${boxes.find((b) => b.id === s.packageId)?.no || "待填单号的包裹"}${s.rest ? "（剩下的只可能在这里）" : ""}`).join("，")}` : "几封信说的对不上，不再按信分包裹",
    diff: { shares: now },
  });
  // 正开着这一单在改的，存的时候要先看到新的分法
  await db.update(orders).set({ rowVersion: sql`${orders.rowVersion} + 1`, updatedAt: new Date() }).where(eq(orders.id, orderId));
  await refreshOrderStatus(db, orderId);
}

type Box = { id: string; no: string; /** 别的单也挂着它 */ shared: boolean };

/** 这一单没取消的包裹，和商家发货时的单号；旧做法合过箱的是 null。 */
async function parcels(db: AppDb, orderId: string): Promise<Box[] | null> {
  const mine = await db.select({ id: packages.id, no: packages.trackingNo, at: packages.createdAt }).from(orderPackages).innerJoin(packages, eq(packages.id, orderPackages.packageId)).where(and(eq(orderPackages.orderId, orderId), ne(packages.stage, "cancelled"))).orderBy(asc(packages.createdAt), asc(packages.id));
  const ids = mine.map((p) => p.id);
  const [legs, out, links] = await Promise.all([
    db.select({ packageId: packageLegs.packageId, no: packageLegs.trackingNo }).from(packageLegs).where(inArray(packageLegs.packageId, ids)).orderBy(asc(packageLegs.seq)),
    db.select({ id: consolidationPackages.packageId }).from(consolidationPackages).where(and(inArray(consolidationPackages.packageId, ids), eq(consolidationPackages.role, "outbound"))).limit(1),
    db.select({ id: orderPackages.packageId }).from(orderPackages).where(and(inArray(orderPackages.packageId, ids), ne(orderPackages.orderId, orderId))),
  ]);
  if (out.length) return null;
  const legsOf = groupMap(legs, (l) => l.packageId);
  const seen = new Map<string, Box>();
  for (const p of mine) {
    const own = legsOf.get(p.id) ?? [];
    const no = trackingText(own.length > 1 ? own[0]!.no : p.no);
    // 换了后面几段的单号以后，商家又来一封写着旧单号的信，会多挂一个一样的：是同一箱，只认先有的那个
    if (!seen.has(no || p.id)) seen.set(no || p.id, { id: p.id, no, shared: links.some((l) => l.id === p.id) });
  }
  return [...seen.values()];
}

/** 核实队列里归到这一单的信 */
const settledTo = (db: AppDb, orderId: string) =>
  inArray(sourceRecords.id, db.select({ id: reviewItems.sourceRecordId }).from(reviewItems).where(and(eq(reviewItems.status, "resolved"), sql`${reviewItems.resolution}->'sideEffect'->>'orderId' = ${orderId}`)));

/** 这一单收到过的发货、派送、签收信，说的是哪个包裹、装了什么。 */
async function parcelMails(db: AppDb, orderId: string, boxes: readonly Box[]): Promise<BoxMail[]> {
  const rows = (await db.select({ id: sourceRecords.id, subject: sourceRecords.subject, sender: sourceRecords.sender, text: sourceRecords.rawText }).from(sourceRecords)
    .where(and(or(sql`${sourceRecords.processResult}->>'orderId' = ${orderId}`, settledTo(db, orderId)), isNotNull(sourceRecords.rawText))).orderBy(sourceRecords.receivedAt, sourceRecords.id))
    .filter(tellsParcel);
  if (!rows.length) return [];
  const [mails, split] = await Promise.all([storedMails(db, rows.map((m) => m.id)), splitOrders(db, [orderId])]);
  return rows.flatMap((r) => {
    const m = mails.get(r.id);
    const no = trackingText(m?.trackingNo);
    const box = no && boxes.find((b) => b.no === no);
    if (!m?.items.length || !box) return [];
    // 几单合发的一箱，信里要写着订单号才知道说的是哪一单；拆开记的，那一箱也记在另一张上就分不清
    if ((box.shared && !m.orderKey) || split.holds(orderId, no)) return [];
    // 一封信里写着几个包裹的单号：不知道哪样在哪个里面
    const text = trackingText(r.text);
    return boxes.some((b) => b !== box && b.no.length >= 8 && text.includes(b.no)) ? [] : [{ no, items: m.items }];
  });
}

/** 动过的件现在在哪个包裹里：卖过、上架的比单独记过费用的要紧。 */
async function heldUnits(db: AppDb, itemIds: string[]) {
  const units = await db.selectDistinct({ id: stockUnits.id, itemId: stockUnits.orderItemId, packageId: stockUnits.packageId, moved: sql<boolean>`${stockUnits.saleState} <> 'unlisted' OR ${saleLines.stockUnitId} IS NOT NULL` })
    .from(stockUnits).leftJoin(saleLines, eq(saleLines.stockUnitId, stockUnits.id)).leftJoin(costEntries, and(eq(costEntries.scopeType, "unit"), eq(costEntries.scopeId, stockUnits.id)))
    .where(and(inArray(stockUnits.orderItemId, itemIds), or(ne(stockUnits.saleState, "unlisted"), isNotNull(saleLines.stockUnitId), isNotNull(costEntries.id))));
  return (row: { id: string; repeats: string[] }, packageId: string) => units.reduce((n, u) => n + (u.packageId === packageId && [row.id, ...row.repeats].includes(u.itemId) ? (u.moved ? 2 : 1) : 0), 0);
}
