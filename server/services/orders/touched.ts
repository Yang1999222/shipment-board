/** 金额是不是人定的：人定的，邮件不能改，也不提示要改。 */
import { and, eq, inArray, or, sql } from "drizzle-orm";
import type { AppDb } from "../../db/client.ts";
import { auditLogs } from "../../db/schema.ts";

/** 人在页面上填过、改过金额的单（改完又解锁的也算） */
export const amountTouched = sql<boolean>`${auditLogs.action} = 'order.fill_cost' OR (${auditLogs.action} = 'order.field_patch' AND ${auditLogs.diff}->'patch'->'amount' IS NOT NULL)`;

/** 手动建单、导表时就填了金额的。从核实队列建的不算：那是信里的数，点了确认而已。 */
const typedAtBirth = sql<boolean>`${auditLogs.action} = 'order.create' AND ${auditLogs.actor} <> 'mail_job' AND ${auditLogs.diff}->'input'->>'amount' IS NOT NULL AND coalesce(${auditLogs.diff}->'input'->>'accountKey', '') !~ '^(review|trk)[|]'`;

/** 这一单登记着的金额是人填的。合并时从另一张补过来的，看那一张。 */
export async function amountTyped(db: AppDb, orderId: string): Promise<boolean> {
  const seen = new Set<string>();
  for (let ids = [orderId]; ids.length; ) {
    for (const id of ids) seen.add(id);
    const logs = await db
      .select({ typed: sql<boolean>`(${amountTouched}) OR (${typedAtBirth})`, action: auditLogs.action, diff: auditLogs.diff })
      .from(auditLogs)
      .where(and(eq(auditLogs.objectType, "order"), inArray(auditLogs.objectId, ids), or(amountTouched, typedAtBirth, eq(auditLogs.action, "order.merge"))));
    if (logs.some((l) => l.typed)) return true;
    const merges = logs.filter((l) => l.action === "order.merge").map((l) => l.diff as { dropIds?: string[]; filled?: string[] });
    ids = merges.flatMap((m) => (m.filled?.includes("金额") ? (m.dropIds ?? []) : [])).filter((id) => !seen.has(id));
  }
  return false;
}
