/** mailIngest · 存下的信里，哪些是要人去办事的（规则在 shared/domain/needsAction.ts）。 */
import { inArray, sql } from "drizzle-orm";
import { readNeedsAction, type NeedsAction } from "../../../shared/domain/needsAction.ts";
import type { AppDb } from "../../db/client.ts";
import { sourceRecords } from "../../db/schema.ts";

/** 这一类在 review_items.reason 里的记号（以前进来的是 extract_fail、missing_keys，也照样认） */
export const NEEDS_ACTION = "needs_action";

/** 存下的信不会变，认过一次就记住 */
const known = new Map<string, NeedsAction | null>();
/** 认信只看前面这么多字，不把整封搬回来 */
const HEAD = 8000;

/** 这几封信里，哪些是要人去办事的。 */
export async function needsOfSources(db: AppDb, ids: readonly (string | null)[]): Promise<Map<string, NeedsAction>> {
  const want = [...new Set(ids.filter((id): id is string => Boolean(id)))];
  const fresh = want.filter((id) => !known.has(id));
  if (fresh.length) {
    const rows = await db.select({ id: sourceRecords.id, subject: sourceRecords.subject, sender: sourceRecords.sender, body: sql<string | null>`left(${sourceRecords.rawText}, ${HEAD})` }).from(sourceRecords).where(inArray(sourceRecords.id, fresh));
    for (const r of rows) known.set(r.id, readNeedsAction(r));
  }
  return new Map(want.flatMap((id) => (known.get(id) ? [[id, known.get(id)!] as const] : [])));
}
