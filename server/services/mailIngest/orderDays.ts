/**
 * 下单日期空着的单：下单确认信是下单当时发的，收信时间就是下单时间。
 *
 * - 只认可信发件人的确认信；发货信说不出哪天下的单。
 * - 转发来的、手动粘贴的不算：收信时间是转发、粘贴那天。
 * - 延误、付款没成、退换货的信，标题也写着「你的订单」，不算。
 * - 重发过的用最早那封；先记了晚的、后来拉到更早的，往前改。
 */
import { and, eq, isNotNull, ne } from "drizzle-orm";
import { isPlacedNow } from "../../../shared/domain/mailItems.ts";
import type { AppDb } from "../../db/client.ts";
import { sourceRecords } from "../../db/schema.ts";
import { shanghaiDay } from "../fxRates.ts";
import { writeOrderDays } from "../orders/fillDays.ts";
import { storedMails } from "./amounts.ts";
import { isTrustedSender } from "./senders.ts";

const FORWARDED = /^\s*(?:(?:re|aw|回复|答复|返信)\s*[:：]\s*){0,5}(?:fwd?|wg|转发|轉寄|転送)\s*[:：]/i;

/** 给了 `mailId` 就只看这一封（刚处理完的信，和处理它在同一个事务里）。 */
export async function fillOrderDays(db: AppDb, mailId?: string): Promise<number> {
  const mails = (
    await db.select({ id: sourceRecords.id, subject: sourceRecords.subject, from: sourceRecords.sender, at: sourceRecords.receivedAt }).from(sourceRecords)
      .where(and(eq(sourceRecords.processStatus, "processed"), isNotNull(sourceRecords.rawText), isNotNull(sourceRecords.receivedAt), ne(sourceRecords.source, "manual"), mailId ? eq(sourceRecords.id, mailId) : undefined))
  ).filter((m) => !FORWARDED.test(m.subject ?? "") && isPlacedNow(m.subject) && isTrustedSender(m.from));
  if (!mails.length) return 0;
  const read = await storedMails(db, mails.map((m) => m.id));
  const days = new Map<string, string>();
  for (const m of mails)
    for (const key of new Set([read.get(m.id)?.orderKey ?? "", ...(read.get(m.id)?.orderKeys ?? [])])) {
      const [day, had] = [shanghaiDay(m.at!), days.get(key)];
      if (key && (!had || day < had)) days.set(key, day);
    }
  return writeOrderDays(db, days, "mail");
}
