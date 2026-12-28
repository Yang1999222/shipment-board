/**
 * 一单只有一个包裹、也没分过，这个包裹签收了：是不是整单都到了（v3.13.0）。
 * 库存本来就当全在那一个里（parcels.ts 的 looseParcel），订单照样写「已签收」，不用人再点一次「确认全到了」。
 *
 * - 信里不止一个包裹，看板里却只有一个：还有没登记的，不算。
 * - 几样、几件是人定的（countedByHand）：照人的，都在里面。
 * - 有发货、派送、签收信写着里面装了什么：写的是整单才算，只是一部分的不算。
 * - 没有这种信的，看单是谁填的：人填的单，写了几件、一个单号，就是都在里面。信建的、从核实队列建的，可能还有没发的，照旧问一句。
 */
import { and, asc, eq, isNotNull, sql } from "drizzle-orm";
import { listsAll, parcelMarks } from "../../../shared/domain/mailItems.ts";
import type { AppDb } from "../../db/client.ts";
import { auditLogs, sourceRecords } from "../../db/schema.ts";
import { storedMails } from "../mailIngest/amounts.ts";
import { receivedBy } from "../mailIngest/mailRefs.ts";
import { tellsParcel } from "./mailParcels.ts";
import { countedByHand } from "./touched.ts";

/** `pieces`：这一单没取消的一共几件 */
export async function allInOne(db: AppDb, orderId: string, pieces: number): Promise<boolean> {
  const rows = (await db.select({ id: sourceRecords.id, subject: sourceRecords.subject, sender: sourceRecords.sender }).from(sourceRecords)
    .where(and(receivedBy(db, orderId), isNotNull(sourceRecords.rawText))).orderBy(asc(sourceRecords.receivedAt))).filter(tellsParcel);
  const mails = await storedMails(db, rows.map((r) => r.id));
  const told = rows.flatMap((r) => {
    const m = mails.get(r.id);
    return m?.items.length && listsAll(r.subject, m.items) ? [m] : [];
  });
  if (new Set(parcelMarks(told).filter(Boolean)).size > 1) return false;
  if (await countedByHand(db, orderId)) return true;
  if (told.length) return told.every((m) => m.items.reduce((n, l) => n + l.quantity, 0) >= pieces);
  const [born] = await db.select({ typed: sql<boolean>`${auditLogs.actor} <> 'mail_job' AND coalesce(${auditLogs.diff}->'input'->>'accountKey', '') !~ '^(review|trk)[|]'` }).from(auditLogs)
    .where(and(eq(auditLogs.objectType, "order"), eq(auditLogs.objectId, orderId), eq(auditLogs.action, "order.create"))).orderBy(asc(auditLogs.createdAt)).limit(1);
  return born?.typed ?? false;
}
