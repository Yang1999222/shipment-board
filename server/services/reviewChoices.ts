/** 核实队列：这封信可能是看板里的哪几张单。列给人挑，不替人选。 */
import { eq, inArray } from "drizzle-orm";
import { normalizeReviewProposed, reviewSaysCancelled } from "../../src/lib/reviewProposed.ts";
import { orderNoKey } from "../../shared/domain/orderNo.ts";
import { shownNote } from "../../shared/domain/orderNote.ts";
import { RETURN_NO_ORDER } from "../../shared/domain/returnMail.ts";
import { findSameOrders } from "../../shared/domain/sameOrder.ts";
import { foldRepeats } from "../../shared/domain/stock.ts";
import type { AppDb } from "../db/client.ts";
import { orderItems, orders } from "../db/schema.ts";
import { orderDay } from "./fxRates.ts";
import { listMatchCandidates, trackingOwners, trackingText } from "./orders.ts";
import { withBoxes } from "./orders/boxes.ts";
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

const ASK_WHICH = new Set(["same_order_unclear", "split_parts_only", RETURN_NO_ORDER]);

/**
 * 入队时记下的那几张，去掉已经不在的；取消信和「认不出是哪张」的，再把同一个订单号、「号-2」都找一遍：
 * 入队以后才拆开记的、发件人不在白名单只记了一张的，也要列出来。
 */
export async function choiceIds(db: AppDb, item: Item): Promise<string[]> {
  const stored = (Array.isArray(item.candidates) ? (item.candidates as { id?: unknown }[]) : []).map((c) => c?.id).filter(isUuid);
  const alive = stored.length ? new Set((await db.select({ id: orders.id }).from(orders).where(inArray(orders.id, stored))).map((o) => o.id)) : new Set<string>();
  const ids = new Set(stored.filter((id) => alive.has(id)));
  const { platform, orderNo, trackingNo } = normalizeReviewProposed(item.proposed);
  const cancelling = reviewSaysCancelled(item.proposed);
  // 取消信没写订单号的，按快递单号找
  if (cancelling && !orderNo && trackingNo) for (const o of (await trackingOwners(db, trackingNo)).get(trackingText(trackingNo)) ?? []) ids.add(o.orderId);
  if (orderNo && (ASK_WHICH.has(item.reason) || cancelling)) {
    const ref = { platform, orderNo };
    const near = await listMatchCandidates(db, ref);
    for (const o of [...findSameOrders(ref, near), ...splitPieces(ref, near)]) ids.add(o.id);
  }
  return [...ids];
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
