/** v3.15 「这封有用」：没归上的信，按买货的信再读一遍。认得出就归单，认不出进核实队列让人选。 */
import { eq } from "drizzle-orm";
import type { MailUseful } from "../../../shared/contracts/mailInbox.ts";
import type { AppDb } from "../../db/client.ts";
import { auditLogs, mailMarks, sourceRecords } from "../../db/schema.ts";
import { mailRowsById } from "../mailInbox/list.ts";
import { joinReviewTask, settleOldReviews } from "../mailInbox/marks.ts";
import { isUuid } from "../trash.ts";
import { classifySourceMail } from "./config.ts";
import { fetchMailAgain } from "./fetchOne.ts";
import { answersBefore, processSourceRecord } from "./process.ts";
import { storedText, stripNul } from "./sourceStore.ts";

const bad = (message: string): MailUseful => ({ ok: false, code: "bad", message });

/** 正在读的：连点两次只读一次，两边拿同一个结果 */
const reading = new WeakMap<AppDb, Map<string, Promise<MailUseful>>>();

export function mailIsUseful(db: AppDb, id: string, actor: string): Promise<MailUseful> {
  const mine = reading.get(db) ?? new Map<string, Promise<MailUseful>>();
  reading.set(db, mine);
  const now = mine.get(id) ?? readAgain(db, id, actor).finally(() => mine.delete(id));
  mine.set(id, now);
  return now;
}

async function readAgain(db: AppDb, id: string, actor: string): Promise<MailUseful> {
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
    const same = await db.transaction(async (raw) => {
      const tx = raw as unknown as AppDb;
      // 去邮箱读要几秒，这几秒里人可能已经选好是哪一单了：照人选的
      const [still] = await tx.select({ status: sourceRecords.processStatus, result: sourceRecords.processResult }).from(sourceRecords).where(eq(sourceRecords.id, id)).for("update");
      if (still?.status !== row.processStatus || JSON.stringify(still.result) !== JSON.stringify(row.processResult)) return false;
      await settleOldReviews(tx, id, "reread");
      await tx.update(sourceRecords).set({ ...more, rawText: storedText(text), classification: classifySourceMail({ subject, bodyText: text, sender }), processStatus: "pending", processResult: { ...answersBefore(row.processResult), wanted: true } }).where(eq(sourceRecords.id, id));
      // 标过「没用」的，现在说有用：标记去掉，备注留着
      if (now.mark === "useless") await tx.update(mailMarks).set({ mark: null }).where(eq(mailMarks.sourceRecordId, id));
      await tx.insert(auditLogs).values({ actor, action: "mail.useful", objectType: "source_record", objectId: id, summary: "收到的邮件：点了「这封有用」，重新读" });
      return true;
    });
    if (!same) return bad("这封信刚在别处处理过了，刷新看看");
  }
  const done = await processSourceRecord(db, id);
  await joinReviewTask(db, id, actor);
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
