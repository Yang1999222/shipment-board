/** v3.15 「这封有用」：没归上的信，按买货的信再读一遍。认得出就归单，认不出进核实队列让人选。 */
import { eq } from "drizzle-orm";
import type { MailUseful } from "../../../shared/contracts/mailInbox.ts";
import type { AppDb } from "../../db/client.ts";
import { auditLogs, mailMarks, sourceRecords } from "../../db/schema.ts";
import { mailRowsById } from "../mailInbox/list.ts";
import { isUuid } from "../trash.ts";
import { classifySourceMail } from "./config.ts";
import { fetchMailAgain } from "./fetchOne.ts";
import { processSourceRecord } from "./process.ts";
import { storedText, stripNul } from "./sourceStore.ts";

const bad = (message: string): MailUseful => ({ ok: false, code: "bad", message });

export async function mailIsUseful(db: AppDb, id: string, actor: string): Promise<MailUseful> {
  const [row] = isUuid(id) ? await db.select().from(sourceRecords).where(eq(sourceRecords.id, id)) : [];
  if (!row) return bad("找不到这封信，可能已经清理了");
  const [now] = await mailRowsById(db, [id]);
  if (!now?.can.useful) return bad(now?.state === "review" ? "这封信已经在核实队列里了" : "这封信已经归好了");

  if (row.processStatus === "ignored" || row.processStatus === "processed") {
    let text = row.rawText;
    let more: Partial<typeof sourceRecords.$inferInsert> = {};
    if (!text) {
      const got = await fetchMailAgain({ source: row.source, mailboxId: row.mailboxId, externalId: row.externalId, receivedAt: row.receivedAt, subject: row.subject });
      if (!got.ok) return got;
      text = stripNul(got.mail.text);
      more = { subject: stripNul(got.mail.subject) || null, sender: stripNul(got.mail.sender ?? "").trim().slice(-300) || null, linkHosts: stripNul(got.mail.linkHosts) || null };
    }
    const subject = more.subject === undefined ? row.subject : more.subject;
    const sender = more.sender === undefined ? row.sender : more.sender;
    await db.transaction(async (raw) => {
      const tx = raw as unknown as AppDb;
      await tx.update(sourceRecords).set({ ...more, rawText: storedText(text), classification: classifySourceMail({ subject, bodyText: text, sender }), processStatus: "pending", processResult: { wanted: true } }).where(eq(sourceRecords.id, id));
      // 标过「没用」的，现在说有用：标记去掉，备注留着
      if (now.mark === "useless") await tx.update(mailMarks).set({ mark: null }).where(eq(mailMarks.sourceRecordId, id));
      await tx.insert(auditLogs).values({ actor, action: "mail.useful", objectType: "source_record", objectId: id, summary: "收到的邮件：点了「这封有用」，重新读" });
    });
  }
  const done = await processSourceRecord(db, id);
  const [after] = await mailRowsById(db, [id]);
  if (!done.ok || !after || after.state === "failed") return bad("这封信还是没读成，过一会儿再点一次，或者直接选是哪一单");
  const order = after.orders[0];
  const said =
    after.state === "review"
      ? "看板还是拿不准，放进核实队列了。去那里选是哪一单"
      : after.state === "known"
        ? `认出来了，${done.action === "order_created" ? "照这封信新建了" : "归到"} ${order?.no || order?.name || "这一单"}`
        : `读过了，还是没归上：${after.why}`;
  return { ok: true, said, state: after.state, orderId: order && !order.gone ? order.id : null, reviewId: after.reviewId };
}
