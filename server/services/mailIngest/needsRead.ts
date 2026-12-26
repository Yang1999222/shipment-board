/** mailIngest · 存下的信里，哪些是要人去办事的（规则在 shared/domain/needsAction.ts）。 */
import { inArray, sql } from "drizzle-orm";
import { MAIL_TEXT_MAX, mailBody } from "../../../shared/domain/mailBody.ts";
import { readNeedsAction, type NeedsAction } from "../../../shared/domain/needsAction.ts";
import type { AppDb } from "../../db/client.ts";
import { sourceRecords } from "../../db/schema.ts";

/** 这一类在 review_items.reason 里的记号（以前进来的是 extract_fail、missing_keys，也照样认） */
export const NEEDS_ACTION = "needs_action";

/** words：信里像单号的字，用来对上看板里的包裹 */
export type StoredNeeds = NeedsAction & { words: string[] };
const WORD = /(?<![A-Za-z0-9-])(?=[A-Za-z-]{0,12}\d)[A-Za-z0-9-]{10,40}(?![A-Za-z0-9-])/g;

/** 存下的信不会变，认过一次就记住 */
const known = new Map<string, StoredNeeds | null>();

function read(m: { subject: string | null; sender: string | null; body: string | null }): StoredNeeds | null {
  const needs = readNeedsAction(m);
  return needs && { ...needs, words: [...new Set(`${m.subject ?? ""}\n${mailBody(m.body)}`.match(WORD))].slice(0, 200) };
}

/** 这几封信里，哪些是要人去办事的。正文整段取：排版代码会把要紧的话挤到后面。 */
export async function needsOfSources(db: AppDb, ids: readonly (string | null)[]): Promise<Map<string, StoredNeeds>> {
  const want = [...new Set(ids.filter((id): id is string => Boolean(id)))];
  const fresh = want.filter((id) => !known.has(id));
  if (fresh.length) {
    const rows = await db.select({ id: sourceRecords.id, subject: sourceRecords.subject, sender: sourceRecords.sender, body: sql<string | null>`left(${sourceRecords.rawText}, ${MAIL_TEXT_MAX})` }).from(sourceRecords).where(inArray(sourceRecords.id, fresh));
    for (const r of rows) known.set(r.id, read(r));
  }
  return new Map(want.flatMap((id) => (known.get(id) ? [[id, known.get(id)!] as const] : [])));
}
