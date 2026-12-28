/** 金额、件数、有哪几样商品，是不是人定的：人定的，邮件不能改。 */
import { and, desc, eq, gt, inArray, or, sql, type SQL } from "drizzle-orm";
import type { AppDb } from "../../db/client.ts";
import { auditLogs } from "../../db/schema.ts";
import { mergedInto } from "./mergedInto.ts";

/** 人在页面上填过、改过金额的单（改完又解锁的也算） */
export const amountTouched = sql<boolean>`${auditLogs.action} = 'order.fill_cost' OR (${auditLogs.action} = 'order.field_patch' AND ${auditLogs.diff}->'patch'->'amount' IS NOT NULL)`;

/** 手动建单、导表时就填了金额的。从核实队列建的不算：那是信里的数，点了确认而已。 */
const typedAtBirth = sql<boolean>`${auditLogs.action} = 'order.create' AND ${auditLogs.actor} <> 'mail_job' AND ${auditLogs.diff}->'input'->>'amount' IS NOT NULL AND coalesce(${auditLogs.diff}->'input'->>'accountKey', '') !~ '^(review|trk)[|]'`;

/** 这条操作记录说明金额是人填的 */
export const amountByHand = sql<boolean>`(${amountTouched}) OR (${typedAtBirth})`;

/** 这几单里，登记着的金额是人填的。合并时从另一张补过来的，看那一张。 */
export async function typedAmounts(db: AppDb, orderIds: readonly string[]): Promise<Set<string>> {
  if (!orderIds.length) return new Set();
  const read = async (ids: string[]) => {
    const logs = await db
      .select({ id: auditLogs.objectId, typed: amountByHand })
      .from(auditLogs)
      .where(and(eq(auditLogs.objectType, "order"), inArray(auditLogs.objectId, ids), or(amountTouched, typedAtBirth, eq(auditLogs.action, "order.merge"))));
    return { typed: new Set(logs.flatMap((l) => (l.typed ? [l.id!] : []))), merged: logs.flatMap((l) => (l.typed ? [] : [l.id!])) };
  };
  const { typed, merged } = await read([...orderIds]);
  const ask = merged.filter((id) => !typed.has(id));
  if (!ask.length) return typed;
  const into = await mergedInto(db, ask);
  const owners = [...into].flatMap(([id, m]) => (ask.includes(id) ? m.amount.slice(1).map((from) => [id, from] as const) : []));
  if (!owners.length) return typed;
  const theirs = (await read(owners.map(([, from]) => from))).typed;
  for (const [id, from] of owners) if (theirs.has(from)) typed.add(id);
  return typed;
}

export const amountTyped = async (db: AppDb, orderId: string): Promise<boolean> => (await typedAmounts(db, [orderId])).has(orderId);

type Money = { amount: string | null; currency: string | null };
/** 信把金额从多少改成了多少。写在改金额的那条操作记录的 diff.money 里，恢复合掉的单时照着退。 */
export type MoneyMove = { was: Money; now: Money };
export const sameMoney = (a: Money, b: Money): boolean => (a.amount == null ? b.amount == null : b.amount != null && Number(a.amount) === Number(b.amount)) && a.currency === b.currency;

/** 把 dropId 合进来以后，金额只被信改过的，退回信改之前的数。人填过、改过的不退，返回 null。 */
export async function moneyBeforeMails(db: AppDb, order: Money & { id: string }, dropId: string): Promise<Money | null> {
  const about = and(eq(auditLogs.objectType, "order"), eq(auditLogs.objectId, order.id));
  const [merge] = await db.select({ at: auditLogs.createdAt }).from(auditLogs).where(and(about, eq(auditLogs.action, "order.merge"), sql`${auditLogs.diff}->'dropIds' @> to_jsonb(${dropId}::text)`)).orderBy(desc(auditLogs.createdAt)).limit(1);
  if (!merge) return null;
  const money = sql<MoneyMove | null>`${auditLogs.diff}->'money'`;
  const moves = await db.select({ money }).from(auditLogs).where(and(about, gt(auditLogs.createdAt, merge.at), sql`${money} IS NOT NULL`)).orderBy(desc(auditLogs.createdAt));
  let back: Money | null = null;
  for (const { money: m } of moves) if (m && sameMoney(back ?? order, m.now)) back = m.was;
  return back && !(await amountTyped(db, order.id)) ? back : null;
}

const about = (orderId: string) => and(eq(auditLogs.objectType, "order"), eq(auditLogs.objectId, orderId));
/** 在运单详情「包裹和商品」里补过商品 */
const itemsAdded = sql<boolean>`${auditLogs.action} = 'order.parcels' AND ${auditLogs.diff}->'items'->0 IS NOT NULL`;
/** 在「包裹和商品」里改过件数、补过商品：件数是人定的 */
export const recounted = sql<boolean>`${auditLogs.action} = 'order.parcels' AND (${auditLogs.diff}->'counts'->0 IS NOT NULL OR ${auditLogs.diff}->'items'->0 IS NOT NULL)`;

/**
 * 这一单有哪几样是人列的：补过商品，或者新增订单时填了几个包裹、几样物品。
 * 人写的名字常和信里不一样，对不上的不能当成新的一样加进去，不然同一件算两份；由「按邮件核对」列出来。
 */
export const listedByHand = (db: AppDb, orderId: string): Promise<boolean> => byHand(db, orderId, itemsAdded);

/** 一共几样、几件是人定的：上面那些，加上在「包裹和商品」里改过件数的。只有一个包裹时，人看到的就是都在这一个里面。 */
export const countedByHand = (db: AppDb, orderId: string): Promise<boolean> => byHand(db, orderId, recounted);

async function byHand(db: AppDb, orderId: string, later: SQL): Promise<boolean> {
  const rows = await db.select({ id: auditLogs.id }).from(auditLogs)
    .where(and(about(orderId), or(later, sql`${auditLogs.action} = 'order.create' AND (${auditLogs.diff}->'input'->'parcels'->1 IS NOT NULL OR ${auditLogs.diff}->'input'->'parcels'->0->'items'->1 IS NOT NULL)`))).limit(1);
  return rows.length > 0;
}
