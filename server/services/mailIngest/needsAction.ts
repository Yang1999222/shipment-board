/**
 * 「要你办的」：核实队列里还开着的信，哪些是要人去办事的（上传资料、补凭证、补税）。
 *
 * 看的时候现认，不加表、不加列，所以以前就在队列里的旧信也认得出。同一个编号的几封并成一行。
 * 「办好了」只收页面上列出来的那几封：点的时候刚好又来一封新的，那封照样留着。
 */
import { and, asc, eq, inArray, isNotNull } from "drizzle-orm";
import type { TodoItem } from "../../../shared/contracts/stock.ts";
import { hideLinks, needsText, senderWarning, type MailRef, type NeedsAction } from "../../../shared/domain/needsAction.ts";
import { normalizeReviewProposed } from "../../../src/lib/reviewProposed.ts";
import type { AppDb } from "../../db/client.ts";
import { auditLogs, reviewItems, sourceRecords } from "../../db/schema.ts";
import { shanghaiDay } from "../fxRates.ts";
import { closeReviewItem } from "../reviewItems.ts";
import { isUuid } from "../trash.ts";
import { needsOfSources } from "./needsRead.ts";

type Letter = { id: string; mailId: string; at: Date; subject: string; needs: NeedsAction; ref: MailRef | null };

async function openLetters(db: AppDb): Promise<Letter[]> {
  const rows = await db
    .select({ id: reviewItems.id, sourceId: reviewItems.sourceRecordId, proposed: reviewItems.proposed, at: sourceRecords.receivedAt, subject: sourceRecords.subject })
    .from(reviewItems)
    .innerJoin(sourceRecords, eq(sourceRecords.id, reviewItems.sourceRecordId))
    .where(and(eq(reviewItems.status, "open"), isNotNull(reviewItems.sourceRecordId)))
    .orderBy(asc(sourceRecords.receivedAt), asc(reviewItems.id));
  const needs = await needsOfSources(db, rows.map((r) => r.sourceId));
  return rows.flatMap((r): Letter[] => {
    const n = needs.get(r.sourceId!);
    if (!n) return [];
    const { orderNo, trackingNo } = normalizeReviewProposed(r.proposed);
    return [{ id: r.id, mailId: r.sourceId!, at: r.at, subject: r.subject ?? "", needs: n, ref: n.ref ?? (orderNo ? { label: "订单", no: orderNo } : trackingNo ? { label: "运单", no: trackingNo } : null) }];
  });
}

/** 首页的一组：每个编号一行，最近来信的在前。没写编号的一封一行，附上标题好认。 */
export async function needsTodos(db: AppDb): Promise<TodoItem[]> {
  const groups = new Map<string, Letter[]>();
  for (const l of await openLetters(db)) {
    const key = l.ref ? l.ref.no.toUpperCase().replace(/[^A-Z0-9]/g, "") : l.id;
    groups.set(key, [l, ...(groups.get(key) ?? [])]); // 最近的在前
  }
  return [...groups.values()].sort((a, b) => b[0]!.at.getTime() - a[0]!.at.getTime()).map((list) => {
    const [last] = list as [Letter];
    const company = list.find((l) => l.needs.from.kind === "forwarder")?.needs.from.company ?? list.find((l) => l.needs.from.company)?.needs.from.company;
    const subject = hideLinks(last.subject).replaceAll("（网址）", "").trim().slice(0, 60);
    return {
      kind: "needs",
      title: needsText(list.flatMap((l) => l.needs.needs)),
      detail: [company ?? "没认出是哪家", last.ref ? `${last.ref.label} ${last.ref.no}` : `没写编号${subject ? `：${subject}` : ""}`, `最近一封 ${shanghaiDay(last.at)}`, `来过 ${list.length} 封`].join(" · "),
      thumb: null,
      mail: { reviewIds: list.map((l) => l.id), mailId: last.mailId, warning: senderWarning(list.map((l) => l.needs)) },
    };
  });
}

/** 首页那几封要办的，不算「拿不准，等你看」。 */
export const needsCount = async (db: AppDb): Promise<number> => (await openLetters(db)).length;

/** 「办好了」：把列出来的几封一起收掉。别的核实项混进来的不动。 */
export async function finishNeeds(db: AppDb, input: unknown, actor: string): Promise<{ ok: true; done: number } | { ok: false; message: string }> {
  const ids = [...new Set((Array.isArray(input) ? input : []).filter((x): x is string => typeof x === "string" && isUuid(x)))];
  if (!ids.length || ids.length > 500) return { ok: false, message: "没说是哪几封信" };
  const done = await db.transaction(async (raw) => {
    const tx = raw as unknown as AppDb;
    const rows = await tx.select({ id: reviewItems.id, rowVersion: reviewItems.rowVersion, sourceId: reviewItems.sourceRecordId }).from(reviewItems).where(and(inArray(reviewItems.id, ids), eq(reviewItems.status, "open"))).orderBy(asc(reviewItems.id)).for("update");
    const needs = await needsOfSources(tx, rows.map((r) => r.sourceId));
    const mine = rows.filter((r) => needs.has(r.sourceId ?? ""));
    for (const r of mine) await closeReviewItem(tx, r, { action: "handled", note: "点了「办好了」", actor, resolvedBy: actor });
    if (mine.length) await tx.insert(auditLogs).values({ actor, action: "review.needs_done", objectType: "review_item", summary: `要你办的：办好了，收起 ${mine.length} 封信`, diff: { ids: mine.map((r) => r.id) } });
    return mine.length;
  });
  return { ok: true, done };
}
