/** 金额是不是人定的：人定的，邮件不能改，也不提示要改。 */
import { and, eq, inArray, or, sql } from "drizzle-orm";
import type { AppDb } from "../../db/client.ts";
import { auditLogs } from "../../db/schema.ts";
import { mergedInto } from "./mergedInto.ts";

/** 人在页面上填过、改过金额的单（改完又解锁的也算） */
export const amountTouched = sql<boolean>`${auditLogs.action} = 'order.fill_cost' OR (${auditLogs.action} = 'order.field_patch' AND ${auditLogs.diff}->'patch'->'amount' IS NOT NULL)`;

/** 手动建单、导表时就填了金额的。从核实队列建的不算：那是信里的数，点了确认而已。 */
const typedAtBirth = sql<boolean>`${auditLogs.action} = 'order.create' AND ${auditLogs.actor} <> 'mail_job' AND ${auditLogs.diff}->'input'->>'amount' IS NOT NULL AND coalesce(${auditLogs.diff}->'input'->>'accountKey', '') !~ '^(review|trk)[|]'`;

/** 这几单里，登记着的金额是人填的。合并时从另一张补过来的，看那一张。 */
export async function typedAmounts(db: AppDb, orderIds: readonly string[]): Promise<Set<string>> {
  if (!orderIds.length) return new Set();
  const read = async (ids: string[]) => {
    const logs = await db
      .select({ id: auditLogs.objectId, typed: sql<boolean>`(${amountTouched}) OR (${typedAtBirth})` })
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
