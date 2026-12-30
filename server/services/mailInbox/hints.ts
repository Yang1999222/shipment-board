/**
 * 没归到单上的信里再分一遍（v3.17.2）：信里写着亚马逊订单号的，那一单在不在看板里；
 * 一个单号都没读出来的，是不是广告、收据。只在看的时候算，不写回来信记录。
 */
import { inArray, sql } from "drizzle-orm";
import { mailNoise, type MailNoise } from "../../../shared/domain/mailNoise.ts";
import type { AppDb } from "../../db/client.ts";
import { sourceRecords } from "../../db/schema.ts";
import { NO_KEYS } from "../mailIngest/deadEnd.ts";

const rowsOf = async <T>(db: AppDb, query: ReturnType<typeof sql>): Promise<T[]> => ((await db.execute(query)) as unknown as { rows: T[] }).rows;

export type MailHints = {
  /** 当成跟买货无关、信里却写着亚马逊订单号，那一单看板里没有：多半是漏认，不能混在广告里 */
  amazon: string[];
  /** 写着的亚马逊订单号，看板里都已经有：信 → 那几单 */
  onBoard: Map<string, string[]>;
  ads: string[];
  receipts: string[];
};

/** 一封信里写着的亚马逊订单号，和像不像广告、收据 */
type Read = { nos: string[]; noise: MailNoise };
/** 存下的信不会变，看过的记住 */
const known = new WeakMap<object, Map<string, Read>>();
const AMAZON_NO = /(?<![0-9-])[0-9]{3}-[0-9]{7}-[0-9]{7}(?![0-9])/g;

export async function mailHints(db: AppDb): Promise<MailHints> {
  let seen = known.get(db);
  if (!seen) known.set(db, (seen = new Map()));
  const rows = await rowsOf<{ id: string; reason: string }>(db, sql`SELECT id, process_result->>'reason' AS reason FROM source_records WHERE process_status = 'ignored' AND process_result->>'reason' IN ('non_actionable_classification', ${NO_KEYS}) AND coalesce(raw_text, '') <> ''`);
  const fresh = rows.filter((r) => !seen.has(r.id));
  if (fresh.length) {
    const noKeys = new Set(fresh.filter((r) => r.reason === NO_KEYS).map((r) => r.id));
    for (const m of await db.select({ id: sourceRecords.id, subject: sourceRecords.subject, text: sourceRecords.rawText }).from(sourceRecords).where(inArray(sourceRecords.id, fresh.map((r) => r.id)))) {
      const nos = [...new Set(`${m.subject ?? ""} ${m.text ?? ""}`.match(AMAZON_NO) ?? [])];
      seen.set(m.id, { nos, noise: noKeys.has(m.id) ? mailNoise(m) : null });
    }
  }
  const out: MailHints = { amazon: [], onBoard: new Map(), ads: [], receipts: [] };
  const wanted = [...new Set(rows.flatMap((r) => seen.get(r.id)?.nos ?? []))];
  const board = new Map<string, string[]>();
  // 一单拆成几张的写「号-2」，前 19 个字是一样的
  if (wanted.length) for (const o of await rowsOf<{ id: string; no: string }>(db, sql`SELECT id, left(order_no, 19) AS no FROM orders WHERE left(order_no, 19) IN (${sql.join(wanted.map((n) => sql`${n}`), sql`, `)}) ORDER BY created_at, id`)) board.set(o.no, [...(board.get(o.no) ?? []), o.id]);
  for (const r of rows) {
    const read = seen.get(r.id);
    if (!read) continue;
    if (read.nos.length && read.nos.every((n) => board.has(n))) out.onBoard.set(r.id, [...new Set(read.nos.flatMap((n) => board.get(n)!))]);
    else if (read.nos.length && r.reason !== NO_KEYS) out.amazon.push(r.id);
    else if (read.noise === "ad") out.ads.push(r.id);
    else if (read.noise === "receipt") out.receipts.push(r.id);
  }
  return out;
}
