/**
 * mailIngest · 按单号找信：标题或正文里写着这一单的订单号、运单号，处理时却没归到这一单的
 * （当时建的那张单后来没了，或者信还在核实队列里）。
 */
import { and, eq, inArray, isNotNull, ne, sql } from "drizzle-orm";
import { isAmazonOrderNo } from "../../../shared/domain/amazonSite.ts";
import { cleanOrderNo, wholeOrderNo } from "../../../shared/domain/orderNo.ts";
import { isSplitOnPurpose } from "../../../shared/domain/sameOrder.ts";
import type { AppDb } from "../../db/client.ts";
import { orderPackages, orders, packageLegs, packages, sourceRecords } from "../../db/schema.ts";

/** 短的容易撞上日期、金额 */
const MIN = 8;
const keyOf = (no: string) => no.replace(/[\s-]/g, "").toUpperCase();

/** 每一单的订单号和它包裹的单号（现在的、换号以前的）：去掉短横的单号 → 怎么写、是哪几单的。 */
async function numbersOf(db: AppDb, ids: string[]): Promise<Map<string, { no: string; orders: Set<string> }>> {
  const mine = inArray(orderPackages.orderId, ids);
  const [own, now, before] = await Promise.all([
    db.select({ id: orders.id, no: orders.orderNo, account: orders.accountKey }).from(orders).where(inArray(orders.id, ids)),
    db.select({ id: orderPackages.orderId, no: packages.trackingNo }).from(orderPackages).innerJoin(packages, eq(packages.id, orderPackages.packageId)).where(and(mine, isNotNull(packages.trackingNo))),
    db.select({ id: orderPackages.orderId, no: packageLegs.trackingNo }).from(orderPackages).innerJoin(packageLegs, eq(packageLegs.packageId, orderPackages.packageId)).where(and(mine, isNotNull(packageLegs.trackingNo))),
  ]);
  // 拆开记的「号-2」，信里写的是「号」。别家的「2026-11」「2026-12」可能就是两个订单：确定是拆的才去掉尾巴
  const tails = own.flatMap((o) => wholeOrderNo(o.no) || []);
  const bare = new Set(tails.length ? (await db.select({ no: orders.orderNo }).from(orders).where(inArray(orders.orderNo, tails))).map((o) => o.no) : []);
  const wholes = own.flatMap((o) => {
    const no = wholeOrderNo(o.no);
    return no && (isAmazonOrderNo(no) || isSplitOnPurpose(o.account) || bare.has(no)) ? [{ id: o.id, no }] : [];
  });
  const out = new Map<string, { no: string; orders: Set<string> }>();
  for (const { id, no } of [...own.map((o) => ({ id: o.id, no: cleanOrderNo(o.no) })), ...wholes, ...now, ...before]) {
    const key = keyOf(no ?? "");
    if (key.length < MIN || (key.match(/\d/g) ?? []).length < 4) continue;
    const at = out.get(key) ?? { no: no!.trim(), orders: new Set() };
    at.orders.add(id);
    out.set(key, at);
  }
  return out;
}

/** 12 位数字的运单号，信里常写成 1234-5678-9012 */
const written = (key: string, no: string) => (/^\d{12}$/.test(key) ? key.replace(/\d{4}(?=\d)/g, "$&[ -]?") : no.replace(/[^\w\s-]/g, "\\$&"));

/** 订单 → 写着它单号的信。和看板无关的信（ignored）不算；人说过「认错了」、从这一单挪走的也不算。 */
export async function mailsByNumber(db: AppDb, orderIds: readonly string[]): Promise<Map<string, Set<string>>> {
  const out = new Map<string, Set<string>>();
  const wanted = await numbersOf(db, [...orderIds]);
  if (!wanted.size) return out;
  // 长的先认；前后还连着字母数字的是另一个号
  const list = [...wanted].map(([key, v]) => written(key, v.no)).sort((a, b) => b.length - a.length);
  const find = new RegExp(`(?<![A-Z0-9]|\\d-)(?:${list.join("|")})(?![A-Z0-9]|-\\d)`, "gi");
  const mails = await db.select({ id: sourceRecords.id, subject: sourceRecords.subject, body: sourceRecords.rawText, away: sql<string[] | null>`${sourceRecords.processResult}->'movedFrom'` }).from(sourceRecords).where(ne(sourceRecords.processStatus, "ignored"));
  for (const m of mails) {
    for (const [no] of `${m.subject ?? ""}\n${m.body ?? ""}`.matchAll(find)) {
      for (const id of wanted.get(keyOf(no))?.orders ?? []) if (!m.away?.includes(id)) out.set(id, (out.get(id) ?? new Set()).add(m.id));
    }
  }
  return out;
}
