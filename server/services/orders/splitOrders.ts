/**
 * 一个订单拆成几张单记的（「号-2」、核实队列里拆分新建、说过要分开留着），来信写的都是同一个订单号，会并到其中一张。
 * 信里的包裹已经记在另一张上，就不能再拿来数这一张的件数，不然多算一遍。
 *
 * 只看同一个订单号的：两个不同的订单合装一箱很平常，各数各的。取消了的那张不算。
 */
import { and, eq, inArray, ne, or } from "drizzle-orm";
import type { MailRead } from "../../../shared/domain/mailItems.ts";
import { groupMap } from "../../../shared/domain/groupMap.ts";
import { orderNoKey, wholeOrderNo } from "../../../shared/domain/orderNo.ts";
import { isSameOrder, isSplitPair, type OrderRef } from "../../../shared/domain/sameOrder.ts";
import type { AppDb } from "../../db/client.ts";
import { orderPackages, orders, packageLegs, packages } from "../../db/schema.ts";
import { keptApart } from "./apart.ts";
import { maybeSameNo, trackingText } from "./roughMatch.ts";

type Head = { id: string; orderNo: string | null; accountKey: string | null };
/** 单独记着的另一张，没取消的。boxes = 它的快递单号 */
export type SplitPart = { id: string; amount: string | null; currency: string | null; boxes: Set<string> };
export type SplitOrders = {
  /** 同一个订单单独记着的另外几张 */
  parts: (orderId: string) => SplitPart[];
  /** 这一单还有别的部分单独记着 */
  has: (orderId: string) => boolean;
  /** 另一张已经记了金额：信里整单的数不能再算给这一张 */
  paid: (orderId: string) => boolean;
  /** 这个快递单号记在同一个订单的另一张单上 */
  holds: (orderId: string, trackingNo: string | null | undefined) => boolean;
  /**
   * 这一单的信里，能拿来数它的件数的。拆开记的：记在另一张上的包裹不数；
   * 有确认信的一封都不数，它写的是整单，看不出这一张该有几件。
   */
  countable: <T extends MailRead>(orderId: string, reads: T[]) => T[];
};

const headColumns = { id: orders.id, orderNo: orders.orderNo, accountKey: orders.accountKey };

/** `heads`：全部的单，已经查过的话传进来；不传就按单号去找。 */
export async function splitOrders(db: AppDb, orderIds: string[], heads?: readonly Head[]): Promise<SplitOrders> {
  const all = heads ?? (await sameNumber(db, orderIds));
  const byNo = groupMap(all, (o) => orderNoKey(wholeOrderNo(o.orderNo)) || orderNoKey(o.orderNo));
  const wanted = new Set(orderIds);
  const groups = [...byNo].flatMap(([key, list]) => (key && list.length > 1 && list.some((o) => wanted.has(o.id)) ? [list] : []));
  const said = groups.length ? await keptApart(db) : () => false;
  const others = new Map(groups.flatMap((list) => list.filter((o) => wanted.has(o.id)).map((o) => [o.id, list.filter((x) => x.id !== o.id && (isSplitPair(o, x) || said(o.id, x.id))).map((x) => x.id)] as const)));
  const ids = [...new Set([...others.values()].flat())];
  const alive = new Map<string, SplitPart>();
  if (ids.length) {
    for (const { status, ...o } of await db.select({ id: orders.id, status: orders.status, amount: orders.amount, currency: orders.currency }).from(orders).where(inArray(orders.id, ids))) if (!/取消|cancel/i.test(status)) alive.set(o.id, { ...o, boxes: new Set() });
    const boxes = await db.select({ orderId: orderPackages.orderId, no: packages.trackingNo, leg: packageLegs.trackingNo }).from(orderPackages).innerJoin(packages, eq(packages.id, orderPackages.packageId)).leftJoin(packageLegs, eq(packageLegs.packageId, packages.id)).where(and(inArray(orderPackages.orderId, ids), ne(packages.stage, "cancelled")));
    for (const b of boxes) for (const no of [b.no, b.leg]) if (trackingText(no)) alive.get(b.orderId)?.boxes.add(trackingText(no));
  }
  const parts = (orderId: string) => (others.get(orderId) ?? []).flatMap((id) => alive.get(id) ?? []);
  const has = (orderId: string) => parts(orderId).length > 0;
  const holds = (orderId: string, trackingNo: string | null | undefined) => parts(orderId).some((p) => p.boxes.has(trackingText(trackingNo)));
  const paid = (orderId: string) => parts(orderId).some((p) => p.amount != null);
  return { parts, has, paid, holds, countable: (orderId, reads) => (!has(orderId) ? reads : reads.some((r) => r.confirmed) ? [] : reads.filter((r) => !holds(orderId, r.trackingNo))) };
}

/** 一封信写的订单号，看板里拆开记的那几张，取消了的也在内。 */
export const splitPieces = <T extends OrderRef>(ref: OrderRef, near: readonly T[]): T[] =>
  near.filter((o) => isSplitPair(ref, o) && isSameOrder(ref, { ...o, orderNo: wholeOrderNo(o.orderNo) || o.orderNo }));

/** 一封信写的订单号，看板里有哪几张是拆开记的（「号-2」、拆分新建的）；整号那张不在也认得出。没有就是 null。 */
export async function splitOfMail(db: AppDb, ref: OrderRef, near: readonly (OrderRef & { id: string })[]): Promise<{ parts: SplitPart[]; holds: (trackingNo?: string) => boolean } | null> {
  const mail = "mail";
  const same = splitPieces(ref, near);
  if (!same.length) return null;
  const split = await splitOrders(db, [mail], [{ id: mail, orderNo: ref.orderNo ?? null, accountKey: null }, ...same.map((o) => ({ id: o.id, orderNo: o.orderNo ?? null, accountKey: o.accountKey ?? null }))]);
  return split.has(mail) ? { parts: split.parts(mail), holds: (no) => split.holds(mail, no) } : null;
}

async function sameNumber(db: AppDb, orderIds: string[]): Promise<Head[]> {
  const own = await db.select(headColumns).from(orders).where(inArray(orders.id, orderIds));
  const near = own.flatMap((o) => maybeSameNo(orders.orderNo, wholeOrderNo(o.orderNo) || o.orderNo) ?? []);
  return near.length ? db.select(headColumns).from(orders).where(or(...near)) : own;
}
