/** 人说过是分开的单：点过「不是重复的」、合并时「分开留着」的（orders/duplicates.ts 记的）。 */
import { eq } from "drizzle-orm";
import type { AppDb } from "../../db/client.ts";
import { auditLogs } from "../../db/schema.ts";

export async function apartGroups(db: AppDb): Promise<string[][]> {
  return (await db.select({ diff: auditLogs.diff }).from(auditLogs).where(eq(auditLogs.action, "order.not_duplicate"))).map((r) => (r.diff as { orderIds?: string[] } | null)?.orderIds ?? []);
}

export function apartIn(groups: readonly string[][]): (a: string, b: string) => boolean {
  const sets = groups.map((ids) => new Set(ids));
  return (a, b) => sets.some((ids) => ids.has(a) && ids.has(b));
}

export const keptApart = async (db: AppDb) => apartIn(await apartGroups(db));
