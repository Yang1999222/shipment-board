/**
 * 下单日期空着的单：下单确认信是下单当时发的，收信时间就是下单时间。
 *
 * - 只认可信发件人的确认信；发货信说不出哪天下的单。
 * - 转发来的、手动粘贴的不算：收信时间是转发、粘贴那天。
 * - 重发过的用最早那封。
 */
import { and, eq, isNotNull, ne } from "drizzle-orm";
import { isOrderConfirmation } from "../../../shared/domain/mailItems.ts";
import type { AppDb } from "../../db/client.ts";
import { sourceRecords } from "../../db/schema.ts";
import { undatedOrders, writeOrderDays } from "../orders/fillDays.ts";
import { storedMails } from "./amounts.ts";
import { isTrustedSender } from "./senders.ts";

const FORWARDED = /^\s*(?:fwd?|wg|转发|轉寄|転送)\s*[:：]/i;

/** 给了 `mailId` 就只看这一封（刚处理完的信，和处理它在同一个事务里）。 */
export async function fillOrderDays(db: AppDb, mailId?: string): Promise<number> {
  const mails = (
    await db.select({ id: sourceRecords.id, subject: sourceRecords.subject, from: sourceRecords.sender, at: sourceRecords.receivedAt }).from(sourceRecords)
      .where(and(eq(sourceRecords.processStatus, "processed"), isNotNull(sourceRecords.rawText), isNotNull(sourceRecords.receivedAt), ne(sourceRecords.source, "manual"), mailId ? eq(sourceRecords.id, mailId) : undefined))
  ).filter((m) => !FORWARDED.test(m.subject ?? "") && isOrderConfirmation(m.subject) && isTrustedSender(m.from));
  if (!mails.length) return 0;
  const undated = await undatedOrders(db);
  if (!undated.length) return 0;
  const read = await storedMails(db, mails.map((m) => m.id));
  const days = new Map<string, Date>();
  for (const m of mails)
    for (const key of new Set([read.get(m.id)?.orderKey ?? "", ...(read.get(m.id)?.orderKeys ?? [])])) {
      const had = days.get(key);
      if (key && (!had || m.at! < had)) days.set(key, m.at!);
    }
  return writeOrderDays(db, undated, days, { actor: "mail_job", action: "order.mail_day", from: "订单确认信" });
}
