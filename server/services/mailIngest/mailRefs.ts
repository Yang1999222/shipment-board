/** v3.9 看板里提到的信：按信的编号，或按订单找出和它有关的几封。只给标题、发件人和怎么打开，不给正文。 */
import { and, desc, eq, inArray, isNotNull, or, sql } from "drizzle-orm";
import type { MailRef } from "../../../shared/contracts/mailRef.ts";
import { mailProvider, mailSourceOf } from "../../../shared/domain/mailSources.ts";
import { MAIL_PROVIDERS, webmailOf } from "../../../shared/mailProviders.ts";
import type { AppDb } from "../../db/client.ts";
import { reviewItems, sourceRecords } from "../../db/schema.ts";
import { mailAccounts } from "../appSettings.ts";
import { mailsByNumber } from "./mailNumbers.ts";

const COLUMNS = {
  id: sourceRecords.id,
  source: sourceRecords.source,
  externalId: sourceRecords.externalId,
  subject: sourceRecords.subject,
  sender: sourceRecords.sender,
  at: sourceRecords.receivedAt,
  // 和看板无关的信（ignored）不给看正文，和 getSourceRecord 一样
  hasText: sql<boolean>`coalesce(${sourceRecords.rawText}, '') <> '' AND ${sourceRecords.processStatus} <> 'ignored'`,
};
export type RefRow = { id: string; source: string; externalId: string; subject: string | null; sender: string | null; at: Date; hasText: boolean };

/** 不是从邮箱来的：手动粘贴、接口推送 */
const NOT_A_BOX = new Set(["manual", "paste", "api"]);
/** 信里没有编号，看板自己编的 */
const NO_ID = /^(?:uid-\d+|nomid-[0-9a-f]+)$/i;

/** 这个来源能去哪几家的网页版。来源里只记了「是邮箱」的，把设置里接了的都列出来让人选。 */
export function boxesOf(source: string, configured: () => (string | null)[] = () => mailAccounts().map((a) => a.provider)): string[] {
  if (NOT_A_BOX.has(source)) return [];
  const known = MAIL_PROVIDERS.find((p) => mailSourceOf(p.id) === source);
  const ids = known ? [known.id] : configured();
  return [...new Set(ids)].filter((id): id is string => Boolean(webmailOf(mailProvider(id))));
}

export function refsOf(rows: readonly RefRow[]): MailRef[] {
  const boxes = new Map<string, string[]>();
  return rows.map((r) => {
    if (!boxes.has(r.source)) boxes.set(r.source, boxesOf(r.source));
    const no = r.externalId.replace(/[<>\s]/g, "");
    return { id: r.id, subject: r.subject ?? "", sender: r.sender, at: new Date(r.at).toISOString(), hasText: r.hasText, boxes: boxes.get(r.source)!, messageId: !no || NO_ID.test(no) || NOT_A_BOX.has(r.source) ? null : no };
  });
}

export async function mailRefs(db: AppDb, ids: readonly string[]): Promise<Map<string, MailRef>> {
  if (!ids.length) return new Map();
  return new Map(refsOf(await db.select(COLUMNS).from(sourceRecords).where(inArray(sourceRecords.id, [...ids]))).map((m) => [m.id, m]));
}

/** 查询条件：算这一单收到过的信。处理时算给它的，和核实队列里归给它的（关联、新建、系统自己收掉的）；忽略的不算。查 source_records 时用。 */
export const receivedBy = (db: AppDb, orderId: string) =>
  or(
    sql`${sourceRecords.processResult}->>'orderId' = ${orderId}`,
    inArray(sourceRecords.id, db.select({ id: reviewItems.sourceRecordId }).from(reviewItems).where(and(eq(reviewItems.status, "resolved"), sql`${reviewItems.resolution}->'sideEffect'->>'orderId' = ${orderId}`))),
  );

/** 每一单收到过的信，新的在前：处理时算给它的、核实队列里人归给它的；没归给它、但写着它单号的也找出来，标 named。 */
export async function mailsOfOrders(db: AppDb, orderIds: readonly string[]): Promise<Map<string, MailRef[]>> {
  const out = new Map<string, MailRef[]>(orderIds.map((id) => [id, []]));
  if (!orderIds.length) return out;
  const v = sourceRecords.processResult;
  const linked = sql<string | null>`${v}->>'orderId'`;
  /** 只拿它的到货日补过这一单（mailIngest/arrivals.ts） */
  const dated = sql<string | null>`${v}->>'arrivalOrderId'`;
  const several = sql<string[] | null>`${v}->'orderIds'`;
  const settled = sql<string | null>`coalesce(${reviewItems.resolution}->'sideEffect'->>'orderId', ${reviewItems.resolution}->>'targetOrderId')`;
  const wanted = sql.join(orderIds.map((id) => sql`${id}`), sql`, `);
  const rows = await db
    .select({ ...COLUMNS, linked, dated, several, settled, action: sql<string | null>`${v}->>'action'`, answer: sql<string | null>`${reviewItems.resolution}->>'action'` })
    .from(sourceRecords)
    .leftJoin(reviewItems, and(eq(reviewItems.sourceRecordId, sourceRecords.id), isNotNull(reviewItems.resolution)))
    .where(or(inArray(linked, [...orderIds]), inArray(dated, [...orderIds]), sql`${several} ?| array[${wanted}]::text[]`, inArray(settled, [...orderIds])))
    .orderBy(desc(sourceRecords.receivedAt), sourceRecords.id);
  const refs = refsOf(rows);
  rows.forEach((r, i) => {
    const owners = new Set([r.linked, r.dated, r.settled, ...(Array.isArray(r.several) ? r.several : [])]);
    for (const id of owners) {
      const list = id ? out.get(id) : undefined;
      if (!list || list.some((m) => m.id === r.id)) continue;
      const made = (r.action === "order_created" && r.linked === id) || (r.settled === id && (r.answer === "confirm_create" || r.answer === "split"));
      list.push(made ? { ...refs[i]!, made: true } : refs[i]!);
    }
  });
  const named = await mailsByNumber(db, orderIds);
  const more = await mailRefs(db, [...new Set([...named.values()].flatMap((ids) => [...ids]))]);
  for (const [id, mails] of named) {
    const list = out.get(id)!;
    const have = new Set(list.map((m) => m.id));
    list.push(...[...mails].filter((m) => !have.has(m)).map((m): MailRef => ({ ...more.get(m)!, named: true })));
    list.sort((a, b) => b.at.localeCompare(a.at) || a.id.localeCompare(b.id));
  }
  return out;
}
