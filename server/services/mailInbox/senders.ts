/** v3.15 「以后这个发件人都这样」：记住、列出来、取消。规则怎么用见 mailIngest/senderRules.ts。 */
import { desc, eq } from "drizzle-orm";
import type { MailRefused, MailSenders } from "../../../shared/contracts/mailInbox.ts";
import type { AppDb } from "../../db/client.ts";
import { auditLogs, mailSenderRules, sourceRecords } from "../../db/schema.ts";
import { oneAddress } from "../mailIngest/senderRules.ts";
import { isUuid } from "../trash.ts";
import { statesFrom } from "./list.ts";

export async function listSenders(db: AppDb): Promise<MailSenders> {
  const rows = await db.select().from(mailSenderRules).orderBy(desc(mailSenderRules.createdAt), mailSenderRules.address);
  return { ok: true, senders: rows.map((r) => ({ address: r.address, rule: r.rule === "useful" ? "useful" : "useless", at: r.createdAt.toISOString() })) };
}

export async function saveSender(db: AppDb, input: { mailId?: unknown; rule?: unknown }, actor: string): Promise<{ ok: true; said: string } | MailRefused> {
  const rule = input.rule;
  if (rule !== "useful" && rule !== "useless") return { ok: false, message: "没说是有用还是没用" };
  const [mail] = isUuid(input.mailId) ? await db.select({ sender: sourceRecords.sender }).from(sourceRecords).where(eq(sourceRecords.id, input.mailId)) : [];
  if (!mail) return { ok: false, message: "找不到这封信，可能已经清理了" };
  const address = oneAddress(mail.sender);
  if (!address) return { ok: false, message: "这封信没写清楚是哪个发件地址，记不了" };
  if (rule === "useless") {
    const n = await statesFrom(db, address);
    // 同一个地址既发广告又发发货信：整个当没用，新买的货就漏了
    if (n.known) return { ok: false, message: `${address} 有 ${n.known} 封信是买货的，已经归到单上了，不能整个当成没用。不想看的一封一封标就行` };
    if (n.review) return { ok: false, message: `${address} 还有 ${n.review} 封在核实队列里等着，先看看是不是买货的，再决定` };
  }
  await db.insert(mailSenderRules).values({ address, rule }).onConflictDoUpdate({ target: mailSenderRules.address, set: { rule, createdAt: new Date() } });
  await db.insert(auditLogs).values({ actor, action: "mail.sender_rule", objectType: "mail_sender", summary: `记住一个发件人：以后的信都${rule === "useful" ? "当有用的" : "收起来"}`, diff: { address, rule } });
  return { ok: true, said: rule === "useful" ? `记住了：以后 ${address} 的信都照买货的信读，读不出来的放进核实队列` : `记住了：以后 ${address} 的信都收起来。信里写着看板里已有的单号时照样认` };
}

export async function dropSender(db: AppDb, address: unknown, actor: string): Promise<{ ok: true; said: string } | MailRefused> {
  const [gone] = typeof address === "string" ? await db.delete(mailSenderRules).where(eq(mailSenderRules.address, address.trim().toLowerCase())).returning() : [];
  if (!gone) return { ok: false, message: "这个发件人没有记过，可能已经取消了" };
  await db.insert(auditLogs).values({ actor, action: "mail.sender_rule", objectType: "mail_sender", summary: "取消记住的一个发件人", diff: { address: gone.address, rule: null } });
  return { ok: true, said: `取消了：以后 ${gone.address} 的信照原来的规则认` };
}
