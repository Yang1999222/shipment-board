/** mailIngest · 在处理过的信上添记号（process_result 里加几项，原有的不动）。几千封一起记，分批写。 */
import { sql } from "drizzle-orm";
import type { AppDb } from "../../db/client.ts";
import { sourceRecords } from "../../db/schema.ts";

const BATCH = 500;

const REST_EVERY = 10;
/** 一口气读几千封旧信时，每读几封让一让：不让的话，这时打开页面，每条查询都要排在一大批信后面。 */
export async function restAfter(read: number): Promise<void> {
  if (read % REST_EVERY === 0) await new Promise((r) => setImmediate(r));
}

export async function markMails(db: AppDb, marks: ReadonlyMap<string, Record<string, unknown>>): Promise<void> {
  const all = [...marks];
  for (let i = 0; i < all.length; i += BATCH) {
    const part = JSON.stringify(Object.fromEntries(all.slice(i, i + BATCH)));
    await db.execute(sql`UPDATE ${sourceRecords} SET process_result = coalesce(${sourceRecords.processResult}, '{}'::jsonb) || m.value FROM jsonb_each(${part}::jsonb) m WHERE ${sourceRecords.id} = m.key::uuid`);
  }
}
