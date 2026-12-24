/**
 * 一张单里现在还并着哪些单，件数、金额照的是谁（v3.7.0）。收信、按邮件核对、补价格都问这里，别各自去查 order.merge 记录。
 *
 * - 恢复了的不算，恢复后又删掉的也不算；最近删除里清掉了的还算，它回不来了。所以不看 orders 里有没有那张单，看那次合并的恢复资料恢复过没有。
 * - 隔几层的也算：乙并进甲、甲又并进丙，丙里有甲和乙。
 */
import { and, desc, eq, inArray, sql } from "drizzle-orm";
import type { AppDb } from "../../db/client.ts";
import { auditLogs } from "../../db/schema.ts";

/** order.merge 记录里要用到的几样，merge.ts 写。trashIds 和 dropIds 一一对应。 */
export type MergeDiff = {
  dropIds: string[];
  trashIds: string[];
  itemsFrom: string;
  /** 金额是从哪张补的；with 里的恢复了一张，补的金额就退掉了 */
  amount: { from: string; with: string[] } | null;
};
export type MergedInto = {
  /** 还并在里面的，隔几层的也算 */
  ids: string[];
  /** 件数照谁的：自己在最前，最后一个是件数本来的主人 */
  items: string[];
  /** 金额照谁的，同上 */
  amount: string[];
};
type Step = { drops: string[]; itemsFrom: string | null; amountFrom: string | null };

/** 给了 `keepIds` 就只看这几张。里面没有并着别的单的，不在返回里。 */
export async function mergedInto(db: AppDb, keepIds?: readonly string[]): Promise<Map<string, MergedInto>> {
  const logs: { keepId: string; diff: MergeDiff }[] = [];
  const seen = new Set(keepIds);
  for (let ids = keepIds && [...seen]; !ids || ids.length; ) {
    const found = await db
      .select({ keepId: auditLogs.objectId, diff: auditLogs.diff })
      .from(auditLogs)
      .where(and(eq(auditLogs.objectType, "order"), eq(auditLogs.action, "order.merge"), ids && inArray(auditLogs.objectId, ids)))
      .orderBy(desc(auditLogs.createdAt));
    logs.push(...(found as typeof logs));
    if (!ids) break;
    ids = [...new Set(found.flatMap((r) => (r.diff as MergeDiff).dropIds))].filter((id) => !seen.has(id));
    for (const id of ids) seen.add(id);
  }
  if (!logs.length) return new Map();

  const trashId = sql<string>`${auditLogs.diff}->>'trashId'`;
  const restored = new Set((await db.select({ id: trashId }).from(auditLogs).where(and(eq(auditLogs.action, "shipment.restore"), inArray(trashId, logs.flatMap((l) => l.diff.trashIds))))).map((r) => r.id));
  /** 新的在前 */
  const steps = new Map<string, Step[]>();
  for (const { keepId, diff } of logs) {
    const drops = diff.dropIds.filter((_, i) => !restored.has(diff.trashIds[i]!));
    if (!drops.length) continue;
    const amountFrom = diff.amount?.with.every((id) => drops.includes(id)) ? diff.amount.from : null;
    steps.set(keepId, [...(steps.get(keepId) ?? []), { drops, itemsFrom: drops.includes(diff.itemsFrom) ? diff.itemsFrom : null, amountFrom }]);
  }
  const inside = (id: string): string[] => (steps.get(id) ?? []).flatMap((s) => s.drops.flatMap((d) => [d, ...inside(d)]));
  /** 最近一次换了主人的，再接着看那一张 */
  const trail = (id: string, from: "itemsFrom" | "amountFrom"): string[] => {
    const next = steps.get(id)?.find((s) => s[from])?.[from];
    return next ? [id, ...trail(next, from)] : [id];
  };
  return new Map([...steps.keys()].map((id) => [id, { ids: inside(id), items: trail(id, "itemsFrom"), amount: trail(id, "amountFrom") }]));
}

export const alone = (id: string): MergedInto => ({ ids: [], items: [id], amount: [id] });

/** 点过「不用改」管不管这一单的金额，要看哪几张：金额空着的，并进来的每一张都看，它们也没有能带过来的金额。 */
export const amountOwners = (m: MergedInto, blank: boolean): string[] => (blank ? [m.amount[0]!, ...m.ids] : m.amount);
