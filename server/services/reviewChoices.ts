/** 核实队列：这封信可能是看板里的哪几张单。列给人挑，不替人选。 */
import { eq, inArray, or, sql } from "drizzle-orm";
import { buildMergeKey } from "../../src/domain/mergeKey.ts";
import { normalizeReviewProposed, reviewSaysCancelled } from "../../src/lib/reviewProposed.ts";
import { groupMap } from "../../shared/domain/groupMap.ts";
import { orderNoKey, wholeOrderNo } from "../../shared/domain/orderNo.ts";
import { shownNote } from "../../shared/domain/orderNote.ts";
import { findSameOrders } from "../../shared/domain/sameOrder.ts";
import { foldRepeats } from "../../shared/domain/stock.ts";
import type { AppDb } from "../db/client.ts";
import { orderItems, orders } from "../db/schema.ts";
import { orderDay } from "./fxRates.ts";
import { trackingOwners, trackingText, type TrackingOwner } from "./orders.ts";
import { withBoxes } from "./orders/boxes.ts";
import { maybeSameNo } from "./orders/roughMatch.ts";
import { splitPieces } from "./orders/splitOrders.ts";
import { isUuid } from "./trash.ts";

export type ReviewChoice = {
  orderId: string;
  /** 人认得的叫法：订单号，没有就写商品名 */
  name: string;
  status: string;
  day: string;
  /** 没有下单日期，这一天是录入的日子 */
  dayRecorded?: true;
  /** 商品和件数；取消了的单写的是取消了的那几样 */
  goods: string[];
};
type Item = { reason: string; candidates: unknown; proposed: unknown };

/**
 * 每一条可能是哪几张：入队时记下的（已经不在的去掉），加上看板里现在同一个订单号的、拆开记的「号-2」。
 * 都是现查的：信先到、单子后来才有的，不能还写看板里没有。一次问完一队，信多了也不多问。
 * owners：全部快递单号在哪几张单上，已经查过的传进来。
 */
export async function choicesOf<T extends Item>(db: AppDb, items: readonly T[], owners?: ReadonlyMap<string, TrackingOwner[]>): Promise<Map<T, string[]>> {
  const asked = items.map((item) => {
    const { platform, orderNo, trackingNo } = normalizeReviewProposed(item.proposed);
    const stored = (Array.isArray(item.candidates) ? (item.candidates as { id?: unknown }[]) : []).map((c) => c?.id).filter(isUuid);
    // 取消信没写订单号的，按快递单号找
    return { item, stored, ref: orderNo ? { platform, orderNo } : null, byTracking: !orderNo && reviewSaysCancelled(item.proposed) ? trackingNo : "" };
  });
  const stored = [...new Set(asked.flatMap((a) => a.stored))];
  const alive = new Set(stored.length ? (await db.select({ id: orders.id }).from(orders).where(inArray(orders.id, stored))).map((o) => o.id) : []);
  const near = await sameNumberNear(db, asked.flatMap((a) => a.ref ?? []));
  const tracked = asked.flatMap((a) => a.byTracking || []);
  const boxes = owners ?? (tracked.length ? await trackingOwners(db, tracked.length > 1 ? undefined : tracked[0]) : new Map<string, TrackingOwner[]>());
  return new Map(asked.map(({ item, stored, ref, byTracking }) => {
    const ids = new Set(stored.filter((id) => alive.has(id)));
    for (const o of (byTracking && boxes.get(trackingText(byTracking))) || []) ids.add(o.orderId);
    if (ref) {
      const [heads, key] = [near(ref), buildMergeKey(ref)];
      // 单号太短、认不出同号的，店和号都一样的还是要认，点确认时也是这样认的
      for (const o of [...findSameOrders(ref, heads), ...splitPieces(ref, heads), ...heads.filter((h) => h.mergeKey === key)]) ids.add(o.id);
    }
    return [item, [...ids]];
  }));
}

export const choiceIds = async (db: AppDb, item: Item): Promise<string[]> => (await choicesOf(db, [item])).get(item)!;

/** 可能是这些订单号的单。只有一个号就到数据库里找，几个号就把单号都拿出来分好，不一个一个去问 */
async function sameNumberNear(db: AppDb, refs: readonly { platform: string; orderNo: string }[]) {
  const one = refs.length === 1 ? refs[0]! : null;
  const key = one && buildMergeKey(one);
  const heads = refs.length
    ? await db
        .select({ id: orders.id, mergeKey: orders.mergeKey, orderNo: orders.orderNo, platform: orders.platform, accountKey: orders.accountKey })
        .from(orders)
        .where(one ? (or(key ? eq(orders.mergeKey, key) : undefined, maybeSameNo(orders.orderNo, one.orderNo)) ?? sql`false`) : undefined)
    : [];
  const shelf = groupMap(heads.flatMap((o) => [orderNoKey(o.orderNo), orderNoKey(wholeOrderNo(o.orderNo)), o.mergeKey].flatMap((k) => (k ? [{ k, o }] : []))), (x) => x.k);
  return (ref: { platform: string; orderNo: string }) => [...new Set([orderNoKey(ref.orderNo), buildMergeKey(ref)].flatMap((k) => (k ? (shelf.get(k) ?? []) : [])).map((x) => x.o))];
}

export async function describeChoices(db: AppDb, ids: readonly string[]): Promise<Map<string, ReviewChoice>> {
  if (!ids.length) return new Map();
  const heads = await db.select({ id: orders.id, no: orders.orderNo, notes: orders.notes, status: orders.status, orderedAt: orders.orderedAt, createdAt: orders.createdAt }).from(orders).where(inArray(orders.id, [...ids]));
  const rows = await withBoxes(db, await db.select().from(orderItems).where(inArray(orderItems.orderId, [...ids])).orderBy(orderItems.id));
  return new Map(heads.map((o) => {
    const own = rows.filter((r) => r.orderId === o.id);
    const live = own.filter((r) => !r.cancelled);
    const goods = foldRepeats(live.length ? live : own.map((r) => ({ ...r, cancelled: false }))).map((i) => `${i.name} ×${i.quantity}`);
    return [o.id, { orderId: o.id, name: o.no || own[0]?.name || shownNote(o.notes) || "没有名字的单", status: o.status, day: orderDay(o), ...(o.orderedAt ? {} : { dayRecorded: true as const }), goods }];
  }));
}

/** 提示里怎么叫这张单 */
export async function orderLabel(db: AppDb, orderId: string): Promise<string> {
  return (await describeChoices(db, [orderId])).get(orderId)?.name ?? "这一单";
}

/** 来信说取消了，人还没说清是哪张：返回要告诉人的话。号和信里一样不算说清，「号」和「号-2」信里写的都是「号」。 */
export async function whichToCancel(db: AppDb, item: Item, target: string | undefined): Promise<string | null> {
  const picked = String(target ?? "").trim();
  const ids = await choiceIds(db, item);
  if (!picked) return ids.length ? `来信说取消了，还没选是哪一单，没有改动。${ids.length > 1 ? `看板里有 ${ids.length} 张，` : ""}是哪一单就点哪一单` : "来信说取消了，看板里没找到这一单，没有改动。知道是哪一单就填它的订单号，不是就收起";
  if (ids.length < 2 || isUuid(picked) || orderNoKey(picked) !== orderNoKey(normalizeReviewProposed(item.proposed).orderNo)) return null;
  return `这个订单号在看板里有 ${ids.length} 张单，看不出是哪张，没有改动。是哪一单就点哪一单`;
}

/** 照取消信处理完，这一单怎么样了。note 是 cancelByMail 写的那句。 */
export function cancelledText(name: string, wasCancelled: boolean, note: string): { said: string; untouched: boolean } {
  if (note === "已取消") return wasCancelled ? { said: `${name} 原来就是已取消的，没有再改`, untouched: true } : { said: `已取消 ${name}`, untouched: false };
  if (/^「.*」已取消$/s.test(note)) return { said: `${name} 里的${note}`, untouched: false };
  return { said: `${name}：${note}`, untouched: true };
}

export async function statusOf(db: AppDb, orderId: string): Promise<string | undefined> {
  return (await db.select({ status: orders.status }).from(orders).where(eq(orders.id, orderId)))[0]?.status;
}
