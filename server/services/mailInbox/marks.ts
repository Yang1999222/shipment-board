/**
 * v3.15 信上的标记：要处理、已处理、没用，加一句备注。只记在看板里，不改邮箱。
 *
 * 「要处理」在待办里多一条；待办勾完就算已处理（列表里现算，不用两边改来改去）。
 * 信还在核实队列里等着的，那边本来就有一条待办，不另加，免得算两次。
 */
import { and, eq, inArray, sql } from "drizzle-orm";
import type { MailMark, MailMarkDone, MailMarkUndo, MailRefused } from "../../../shared/contracts/mailInbox.ts";
import { MAIL_MARK_BATCH, MAIL_MARK_TEXT, MAIL_MARKS, MAIL_NOTE_MAX } from "../../../shared/domain/mailInbox.ts";
import { hideLinks } from "../../../shared/domain/needsAction.ts";
import type { AppDb } from "../../db/client.ts";
import { auditLogs, mailMarks, reviewItems, sourceRecords, tasks } from "../../db/schema.ts";
import { closeReviewItem } from "../reviewItems.ts";
import { createTask, MAIL_TASK } from "../tasks.ts";
import { isUuid } from "../trash.ts";

const isMark = (v: unknown): v is MailMark => (MAIL_MARKS as readonly unknown[]).includes(v);
const refuse = (message: string): MailRefused => ({ ok: false, message });
/** 从这一页收掉的核实项，撤销时只放回这种 */
const FROM_HERE = "在「收到的邮件」里标的";

type Mail = { id: string; subject: string | null; mark: string | null; note: string; taskId: string | null; taskOpen: boolean; ownTask: boolean };

async function readMails(tx: AppDb, ids: string[]): Promise<Mail[]> {
  const rows = await tx
    .select({ id: sourceRecords.id, subject: sourceRecords.subject, mark: mailMarks.mark, note: mailMarks.note, taskId: mailMarks.taskId, status: tasks.status, source: tasks.source })
    .from(sourceRecords)
    .leftJoin(mailMarks, eq(mailMarks.sourceRecordId, sourceRecords.id))
    .leftJoin(tasks, eq(tasks.id, mailMarks.taskId))
    .where(inArray(sourceRecords.id, ids))
    .orderBy(sourceRecords.id);
  return rows.map((r) => ({
    id: r.id,
    subject: r.subject,
    // 和 list.ts 里的算法一样：连着的待办开着就是要处理，勾完了就是已处理
    mark: r.status === "open" ? "todo" : r.mark === "todo" && r.status ? "done" : r.mark,
    note: r.note ?? "",
    taskId: r.taskId,
    taskOpen: r.status === "open",
    ownTask: r.source === MAIL_TASK,
  }));
}

const titleOf = (m: Mail, note: string) => {
  const subject = hideLinks(m.subject ?? "").replaceAll("（网址）", "").trim().slice(0, 120) || "没有标题的信";
  return note ? `${note}（信：${subject}）` : `处理这封信：${subject}`;
};

/** 这几封信里，还在核实队列里等着的那一条，和它的待办 */
async function waitingOf(tx: AppDb, ids: string[]) {
  const open = await tx.select({ id: reviewItems.id, rowVersion: reviewItems.rowVersion, sourceId: reviewItems.sourceRecordId }).from(reviewItems).where(and(eq(reviewItems.status, "open"), inArray(reviewItems.sourceRecordId, ids))).for("update");
  const list = open.length ? await tx.select({ id: tasks.id, of: tasks.objectId }).from(tasks).where(and(eq(tasks.objectType, "review_item"), eq(tasks.status, "open"), inArray(tasks.objectId, open.map((r) => r.id)))) : [];
  const taskOf = new Map(list.map((t) => [t.of!, t.id]));
  return new Map(open.map((r) => [r.sourceId!, { id: r.id, rowVersion: r.rowVersion, taskId: taskOf.get(r.id) ?? null }]));
}

/** 标了要处理的信后来进了核实队列：那边已经有待办了，自己这条收起来，不算两次 */
export async function joinReviewTask(db: AppDb, id: string, actor: string): Promise<void> {
  await db.transaction(async (raw) => {
    const tx = raw as unknown as AppDb;
    const [m] = await readMails(tx, [id]);
    const task = (await waitingOf(tx, [id])).get(id)?.taskId;
    if (m?.mark === "todo" && m.ownTask && task) await setMark(tx, m, "todo", m.note, actor, task);
  });
}

/** 把一封信改成这个标记；待办跟着建、放回或收起。reviewTask = 它在核实队列里那一条的待办 */
async function setMark(tx: AppDb, m: Mail, mark: MailMark | null, note: string, actor: string, reviewTask: string | null): Promise<void> {
  let taskId = m.taskId;
  const close = async (status: "done" | "ignored") => {
    if (taskId && m.ownTask && m.taskOpen) await tx.update(tasks).set({ status, completedAt: new Date() }).where(eq(tasks.id, taskId));
  };
  if (mark === "todo") {
    if (reviewTask) {
      await close("ignored");
      taskId = reviewTask;
    } else if (taskId && m.ownTask) await tx.update(tasks).set({ status: "open", completedAt: null, title: titleOf(m, note) }).where(eq(tasks.id, taskId));
    else {
      const made = await createTask(tx, { type: "manual", kind: "goods", title: titleOf(m, note), objectType: "source_record", objectId: m.id, sourceRecordId: m.id, source: MAIL_TASK, actor });
      taskId = made.ok ? made.task!.id : null;
    }
  } else {
    await close(mark === "done" ? "done" : "ignored");
    // 核实队列的待办不是这封信的：去掉标记就不再连着它
    if (!mark && !m.ownTask) taskId = null;
  }
  if (!mark && !note && !taskId) {
    await tx.delete(mailMarks).where(eq(mailMarks.sourceRecordId, m.id));
    return;
  }
  const row = { mark, note, taskId, markedAt: new Date() };
  await tx.insert(mailMarks).values({ sourceRecordId: m.id, ...row }).onConflictDoUpdate({ target: mailMarks.sourceRecordId, set: row });
}

const idsOf = (v: unknown): string[] => [...new Set((Array.isArray(v) ? v : []).filter(isUuid))];

export async function markMails(db: AppDb, input: { ids?: unknown; mark?: unknown; note?: unknown }, actor: string): Promise<MailMarkDone | MailRefused> {
  const ids = idsOf(input.ids);
  if (!ids.length) return refuse("还没选是哪封信");
  if (ids.length > MAIL_MARK_BATCH) return refuse(`一次最多标 ${MAIL_MARK_BATCH} 封，先少选一些`);
  const mark = input.mark;
  if (mark !== undefined && mark !== null && !isMark(mark)) return refuse("标记只有「要处理」「已处理」「没用」");
  if (input.note !== undefined && typeof input.note !== "string") return refuse("备注要写文字");
  const note = typeof input.note === "string" ? input.note.replace(/\s+/g, " ").trim() : undefined;
  if (note && note.length > MAIL_NOTE_MAX) return refuse(`备注最多 ${MAIL_NOTE_MAX} 个字`);
  if (mark === undefined && note === undefined) return refuse("没说要标什么");

  return db.transaction(async (raw) => {
    const tx = raw as unknown as AppDb;
    const mails = await readMails(tx, ids);
    if (!mails.length) return refuse("找不到这几封信，可能已经清理了");
    const waiting = await waitingOf(tx, mails.map((m) => m.id));
    const undo: MailMarkUndo = { before: [], reviews: [] };
    let inQueue = 0;
    for (const m of mails) {
      const next = mark === undefined ? (m.mark as MailMark | null) : mark;
      undo.before.push({ id: m.id, mark: m.mark as MailMark | null, note: m.note });
      const review = waiting.get(m.id);
      const reviewTask = review?.taskId ?? null;
      // 只改备注的，标记和待办不动（待办的标题跟着备注走）
      if (mark === undefined && !(next === "todo" && m.ownTask)) {
        const row = { note: note!, markedAt: new Date() };
        if (note || next || m.taskId) await tx.insert(mailMarks).values({ sourceRecordId: m.id, mark: next, ...row }).onConflictDoUpdate({ target: mailMarks.sourceRecordId, set: row });
        else await tx.delete(mailMarks).where(eq(mailMarks.sourceRecordId, m.id));
        continue;
      }
      if (next === "todo" && reviewTask) inQueue++;
      await setMark(tx, m, next, note ?? m.note, actor, reviewTask);
      if (review && (next === "useless" || next === "done")) {
        await closeReviewItem(tx, review, { action: next === "useless" ? "ignore" : "handled", note: `${FROM_HERE}「${MAIL_MARK_TEXT[next]}」`, actor, resolvedBy: actor });
        undo.reviews.push(review.id);
      }
    }
    await tx.insert(auditLogs).values({ actor, action: "mail.mark", objectType: "source_record", objectId: mails.length === 1 ? mails[0]!.id : undefined, summary: `收到的邮件：${mails.length} 封${mark ? `标成「${MAIL_MARK_TEXT[mark]}」` : mark === null ? "去掉标记" : "改了备注"}`, diff: { ids: mails.map((m) => m.id), ...(mark === undefined ? {} : { mark }) } });
    return { ok: true as const, said: saidOf(mark, mails.length, inQueue, undo.reviews.length), undo };
  });
}

function saidOf(mark: MailMark | null | undefined, n: number, inQueue: number, closed: number): string {
  const some = n > 1 ? `${n} 封` : "";
  if (mark === undefined) return "备注记下了";
  if (mark === null) return `${some}标记去掉了`;
  if (mark === "todo") {
    const more = n - inQueue;
    return [more && `${n > 1 ? `${more} 封` : ""}放进待办了`, inQueue && `${n > 1 ? `${inQueue} 封` : ""}在核实队列里等着，那边已经有待办，没有另加`].filter(Boolean).join("；");
  }
  return `${some}标成「${MAIL_MARK_TEXT[mark]}」了${closed ? `，核实队列里${closed > 1 ? `的 ${closed} 条` : "那一条"}一起收起来了` : ""}`;
}

/** 「撤销」：回到点之前的样子，跟着收掉的核实项也放回来 */
export async function undoMarks(db: AppDb, input: { before?: unknown; reviews?: unknown }, actor: string): Promise<{ ok: true; said: string } | MailRefused> {
  const before = (Array.isArray(input.before) ? input.before : []).filter((b): b is MailMarkUndo["before"][number] => isUuid((b as { id?: unknown })?.id) && ((b as { mark?: unknown }).mark === null || isMark((b as { mark?: unknown }).mark)) && typeof (b as { note?: unknown }).note === "string");
  if (!before.length || before.length > MAIL_MARK_BATCH) return refuse("没有可以撤销的");
  return db.transaction(async (raw) => {
    const tx = raw as unknown as AppDb;
    const reviews = idsOf(input.reviews).slice(0, MAIL_MARK_BATCH);
    const back = reviews.length
      ? // 收起以后又重新读过、改归过的，不再放回去（那时记了 later）
        await tx.select({ id: reviewItems.id, rowVersion: reviewItems.rowVersion, at: reviewItems.resolvedAt }).from(reviewItems).where(and(inArray(reviewItems.id, reviews), sql`${reviewItems.status} <> 'open'`, sql`${reviewItems.resolution}->>'note' LIKE ${`${FROM_HERE}%`}`, sql`${reviewItems.resolution}->>'later' IS NULL`)).for("update")
      : [];
    for (const r of back) {
      await tx.update(reviewItems).set({ status: "open", resolution: null, resolvedBy: null, resolvedAt: null, rowVersion: r.rowVersion + 1 }).where(eq(reviewItems.id, r.id));
      // 只放回那一下一起关的待办
      if (r.at) await tx.update(tasks).set({ status: "open", completedAt: null }).where(and(eq(tasks.objectType, "review_item"), eq(tasks.objectId, r.id), eq(tasks.completedAt, r.at)));
    }
    const want = new Map(before.map((b) => [b.id, b]));
    const mails = await readMails(tx, [...want.keys()]);
    const waiting = await waitingOf(tx, mails.map((m) => m.id));
    for (const m of mails) {
      const b = want.get(m.id)!;
      await setMark(tx, m, b.mark, b.note.slice(0, MAIL_NOTE_MAX), actor, waiting.get(m.id)?.taskId ?? null);
    }
    await tx.insert(auditLogs).values({ actor, action: "mail.mark_undo", objectType: "source_record", summary: `收到的邮件：撤销 ${mails.length} 封的标记`, diff: { ids: mails.map((m) => m.id), reviews: back.map((r) => r.id) } });
    return { ok: true as const, said: "撤销了，回到刚才的样子" };
  });
}

/** 这封信重新读过、改归过了：以前收掉的核实项不能再靠「撤销」放回队列 */
export const settleOldReviews = (tx: AppDb, sourceId: string, why: "reread" | "moved") =>
  tx.update(reviewItems).set({ resolution: sql`coalesce(${reviewItems.resolution}, '{}'::jsonb) || jsonb_build_object('later', ${why}::text)` }).where(and(eq(reviewItems.sourceRecordId, sourceId), sql`${reviewItems.status} <> 'open'`));
