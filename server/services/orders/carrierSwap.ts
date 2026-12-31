/**
 * 前一封信没写快递，几个空包裹记的又一样，就随手填进了没写快递的那个。后来一封写明了快递，剩下的空包裹却写着另一家：
 * 看得出前一个填反了。这时把两个包裹上写着的快递对调，单号、轨迹、分好的商品都不搬。
 * 只认程序自己填的：填的时候记一笔（MAIL_FILL）。没有这一笔的（旧数据、人填的）、人后来改过单号或快递的，都不碰。
 * 分不出来的一种：后来那封说的其实是还没登记的另一个包裹。那时看不出来，照「等着的先填」一样，先当成登记了的。
 * 换错了的，后来同一个单号的信写明是哪家，照信改（fixSwapped）。
 */
import { and, eq, inArray, isNotNull, ne } from "drizzle-orm";
import { groupMap } from "../../../shared/domain/groupMap.ts";
import { carrierKey, carrierName } from "../../../shared/domain/names.ts";
import { sureCarrier } from "../../../shared/domain/tracking.ts";
import { buildTrackingKey } from "../../../src/domain/mergeKey.ts";
import type { AppDb } from "../../db/client.ts";
import { auditLogs, orderItemAllocations, orderItems, orderPackages, packages, sourceRecords } from "../../db/schema.ts";
import { currentActor } from "../../identity.ts";
import { storedMails } from "../mailIngest/amounts.ts";
import { receivedBy } from "../mailIngest/mailRefs.ts";
import { mirrorPackageOntoOpenLeg } from "../packageLegs.ts";
import { savedCarrier } from "../savedNames.ts";
import { mergedInto } from "./mergedInto.ts";
import { marksKey, marksOn, spot, whoPacked } from "./parcelMarks.ts";
import { trackingText } from "./roughMatch.ts";

const MAIL_FILL = "package.mail_fill";
const CARRIER_SWAP = "package.carrier_swap";
const SWAP_FIX = "package.carrier_swap_fix";
/** 人改过单号、快递的（packageLegs.ts 的 setPackageTracking） */
const BY_HAND = "package.tracking_set";
/** others：那时也空着、写着快递的几个。填的时候没得选的，不算填反 */
type Fill = { orderId: string; trackingNo: string; others: string[] };

type Box = { id: string; carrier: string | null };

/** 信里没写快递，单号填进了没写快递的 `id`，旁边还空着写了快递的几个（others）：记一笔。 */
export async function noteMailFill(db: AppDb, fill: Fill & { id: string }): Promise<void> {
  const { id, ...diff } = fill;
  await db.insert(auditLogs).values({ actor: currentActor(), action: MAIL_FILL, objectType: "package", objectId: id, summary: `信里没写是哪家快递：${fill.trackingNo} 填进了没写快递的这个包裹`, diff });
}

/**
 * 几个空包裹（empties）写着的快递和信里的不一样：各能和哪几个填反了的对调。要在锁着这一单的事务里调。
 * 填反了的：没有别的信写过这个单号是另一家的，程序自己填的单号还在（合了箱、开了后一段的，单号就换了），快递还空着，没签收，两个都只在这一单上，人记的、分的商品和那个空的都一样。
 */
export async function swapsFor(db: AppDb, orderId: string, empties: readonly Box[]): Promise<Map<string, string[]>> {
  const none = new Map<string, string[]>();
  if (!empties.length) return none;
  const boxes = (await db.select({ id: packages.id, no: packages.trackingNo, carrier: packages.carrier, stage: packages.stage }).from(orderPackages).innerJoin(packages, eq(packages.id, orderPackages.packageId))
    .where(and(eq(orderPackages.orderId, orderId), ne(packages.stage, "cancelled")))).filter((p) => p.no?.trim());
  if (!boxes.some((p) => !p.carrier?.trim())) return none;
  const logs = groupMap(await db.select({ id: auditLogs.objectId, action: auditLogs.action, diff: auditLogs.diff }).from(auditLogs)
    .where(and(eq(auditLogs.objectType, "package"), inArray(auditLogs.objectId, boxes.map((p) => p.id)), inArray(auditLogs.action, [MAIL_FILL, BY_HAND]))), (l) => l.id!);
  const pairs = boxes.flatMap((p) => {
    const own = logs.get(p.id) ?? [];
    const others = own.filter((l) => l.action === MAIL_FILL).map((l) => l.diff as Fill).filter((f) => f.orderId === orderId && f.trackingNo === p.no).flatMap((f) => f.others);
    return empties.filter((e) => others.includes(e.id)).map((empty) => ({ box: p, empty, touched: own.some((l) => l.action === BY_HAND) }));
  });
  if (!pairs.length || (await mergedInto(db, [orderId])).has(orderId)) return none;

  const ids = [...new Set(pairs.flatMap((p) => [p.box.id, p.empty.id]))];
  const [said, elsewhere, marks, goods] = await Promise.all([
    carriersSaid(db, orderId),
    db.select({ id: orderPackages.packageId }).from(orderPackages).where(and(inArray(orderPackages.packageId, ids), ne(orderPackages.orderId, orderId))),
    marksOn(db, ids),
    goodsIn(db, orderId),
  ]);
  const shared = (id: string) => elsewhere.some((o) => o.id === id);
  const out = new Map<string, string[]>();
  for (const [empty, own] of groupMap(pairs, (p) => p.empty)) {
    const carrier = carrierKey(empty.carrier);
    // 空着那个写的那家，已经在别的包裹上认出来了
    if (own.some((p) => carrierKey(p.box.carrier) === carrier)) continue;
    const may = own.filter(({ box, touched }) => {
      const sure = sureCarrier(box.no!);
      return !touched && !box.carrier?.trim() && [...(sure ? [carrierKey(sure)] : []), ...said(box.no!)].every((c) => c === carrier)
        && marksKey(marks.get(box.id)) === marksKey(marks.get(empty.id)) && goods(box.id, true) === goods(empty.id, false);
    }).map((p) => p.box);
    // 签收了的、别的单也挂着的不改；还有别的也可能的，照样算说不准
    if (may.length === 1 && (may[0]!.stage === "delivered" || shared(may[0]!.id) || shared(empty.id))) continue;
    if (may.length) out.set(empty.id, may.map((p) => p.id));
  }
  return out;
}

/** 这一单收到过的信，说过这个单号是哪几家的 */
async function carriersSaid(db: AppDb, orderId: string): Promise<(trackingNo: string) => string[]> {
  const mails = await storedMails(db, (await db.select({ id: sourceRecords.id }).from(sourceRecords).where(and(receivedBy(db, orderId), isNotNull(sourceRecords.rawText)))).map((m) => m.id));
  return (no) => [...mails.values()].flatMap((m) => (m.carrier && trackingText(m.trackingNo) === trackingText(no) ? [carrierKey(m.carrier)] : []));
}

/** 每个包裹里分了哪几件。byHand：只算人分的，照信分进去的不算；人分过一次，以后都是人说了算。 */
async function goodsIn(db: AppDb, orderId: string): Promise<(packageId: string, byHand: boolean) => string> {
  const { itemId, packageId, quantity } = { itemId: orderItemAllocations.orderItemId, packageId: orderItemAllocations.packageId, quantity: orderItemAllocations.quantity };
  const [rows, { hand, written }] = await Promise.all([
    db.select({ itemId, packageId, quantity }).from(orderItemAllocations).innerJoin(orderItems, eq(orderItems.id, itemId)).where(eq(orderItems.orderId, orderId)),
    whoPacked(db, orderId),
  ]);
  return (id, byHand) => rows.filter((r) => r.packageId === id && !(byHand && !hand && written.has(spot(r)))).map((r) => `${r.itemId} ${r.quantity}`).sort().join();
}

/** 对调：填反了的 `filled` 改写空包裹那家。空包裹的快递和单号随后照信写（packageOps.ts 的 link）。 */
export async function swapCarrier(db: AppDb, orderId: string, filled: Box & { trackingNo: string | null }, empty: Box, now: { trackingNo: string; carrier: string }): Promise<void> {
  const carrier = carrierName(empty.carrier)!;
  await rename(db, filled, carrier);
  await db.insert(auditLogs).values({
    actor: currentActor(), action: CARRIER_SWAP, objectType: "package", objectId: filled.id,
    summary: `又来了 ${now.carrier} 的 ${now.trackingNo}，看出前一个单号填反了包裹，两个包裹的快递对调：${filled.trackingNo} 的快递 空着 → ${carrier}，等单号的那个 ${carrier} → ${now.carrier}`,
    diff: { orderId, trackingNo: filled.trackingNo, from: filled.carrier, to: carrier, with: empty.id, withFrom: empty.carrier, withTo: now.carrier },
  });
}

/** 对调时写上的快递，后来同一个单号的信写明是另一家：前面看错了，照信改。人改过的、已经照信改过一次的不动。 */
export async function fixSwapped(db: AppDb, box: Box & { trackingNo: string | null }, said: string | undefined): Promise<void> {
  const carrier = await savedCarrier(db, said, box.trackingNo ?? undefined);
  if (!carrier || !box.carrier || carrierKey(carrier) === carrierKey(box.carrier)) return;
  const [swap, ...since] = await db.select({ action: auditLogs.action, diff: auditLogs.diff }).from(auditLogs)
    .where(and(eq(auditLogs.objectType, "package"), eq(auditLogs.objectId, box.id), inArray(auditLogs.action, [CARRIER_SWAP, SWAP_FIX, BY_HAND])));
  if (swap?.action !== CARRIER_SWAP || since.length || (swap.diff as { trackingNo: string }).trackingNo !== box.trackingNo) return;
  await rename(db, box, carrier);
  await db.insert(auditLogs).values({
    actor: currentActor(), action: SWAP_FIX, objectType: "package", objectId: box.id,
    summary: `信里写明了 ${box.trackingNo} 是哪家快递，对调时写的不对，照信改：${box.carrier} → ${carrier}`,
    diff: { trackingNo: box.trackingNo, from: box.carrier, to: carrier },
  });
}

/** 只改快递；运输段、认重复用的那个键跟着换 */
async function rename(db: AppDb, box: { id: string; trackingNo: string | null }, carrier: string): Promise<void> {
  const carrierTrackingKey = buildTrackingKey(carrier, box.trackingNo);
  await db.update(packages).set({ carrier, carrierTrackingKey, updatedAt: new Date() }).where(eq(packages.id, box.id));
  await mirrorPackageOntoOpenLeg(db, box.id, { carrier, carrierTrackingKey });
}
