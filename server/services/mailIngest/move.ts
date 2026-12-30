/**
 * v3.15 「认错了」：把一封信改归到人选的那一单。
 *
 * 选中的那一单照核实队列「关联已有」的办法记（单号、到货日往上补，人填过的不动）。
 * 原来那张不自动改回：后来可能又被别的信或者人改过。只把这封信当时改过什么列出来，由人决定。
 */
import { eq } from "drizzle-orm";
import type { MailMoved, MailRefused } from "../../../shared/contracts/mailInbox.ts";
import type { AppDb } from "../../db/client.ts";
import { auditLogs, reviewItems, sourceRecords } from "../../db/schema.ts";
import { ordersOf } from "../mailInbox/list.ts";
import { settleOldReviews } from "../mailInbox/marks.ts";
import { lockOrder, orderGone } from "../orders/lock.ts";
import { orderLabel } from "../reviewChoices.ts";
import { createReviewItem, MERGED_NOTE, resolveReviewItem } from "../reviewItems.ts";
import { isUuid } from "../trash.ts";
import { changesOf } from "./changed.ts";
import { readSource, type SourceRow } from "./process.ts";

class Refuse extends Error {}

type Result = Record<string, unknown>;

/** 这封信对原来那张做过什么 */
async function leftOn(db: AppDb, orderId: string, result: Result, answers: Result[]): Promise<MailMoved["left"][number]> {
  const lines = changesOf(result, orderId);
  const made = (result.action === "order_created" && result.orderId === orderId) || answers.some((a) => (a.action === "confirm_create" || a.action === "split") && a.note !== MERGED_NOTE && (a.sideEffect as Result | null)?.orderId === orderId);
  const own = made ? ["这一单就是照这封信建的。不该有的话，打开它删掉"] : [];
  return { orderId, name: await orderLabel(db, orderId), lines: [...own, ...(lines ?? [])], sure: made || lines !== null };
}

export async function moveMail(db: AppDb, id: string, orderId: unknown, actor: string): Promise<MailMoved | MailRefused> {
  if (!isUuid(id) || !isUuid(orderId)) return { ok: false, message: "还没选是哪一单" };
  try {
    return await db.transaction(async (raw) => {
      const tx = raw as unknown as AppDb;
      const [row] = await tx.select().from(sourceRecords).where(eq(sourceRecords.id, id)).for("update");
      if (!row) throw new Refuse("找不到这封信，可能已经清理了");
      if (row.processStatus === "processing") throw new Refuse("看板正在读这封信，过一会儿再点");
      const reviews = await tx.select().from(reviewItems).where(eq(reviewItems.sourceRecordId, id));
      if (reviews.some((r) => r.status === "open")) throw new Refuse("这封信还在核实队列里等着，到那里选是哪一单");
      if (!(await lockOrder(tx, orderId))) {
        const gone = await orderGone(tx, orderId);
        throw new Refuse(gone.message || "这一单已经不在了，换一单试试");
      }
      const result = (row.processResult ?? {}) as Result;
      const answers = reviews.filter((r) => r.status === "resolved");
      const from = [...new Set([...ordersOf(result), ...answers.flatMap((r) => ordersOf(null, r.resolution as Parameters<typeof ordersOf>[1]))])];
      if (from.length === 1 && from[0] === orderId) throw new Refuse(`这封信本来就归在 ${await orderLabel(tx, orderId)}`);
      const old = from.filter((x) => x !== orderId);
      const left: MailMoved["left"] = [];
      for (const o of old) if (await lockOrder(tx, o)) left.push(await leftOn(tx, o, result, answers.map((r) => (r.resolution ?? {}) as Result)));

      // 先改归属，再照信补：补的时候要按「这一单收到过的信」算
      const { orderIds: _several, arrivalOrderId: _dated, packageId: _box, changed: _was, reason: _why, clearedAt: _cleared, ...keep } = result;
      await tx.update(sourceRecords).set({ processStatus: "processed", processResult: { ...keep, action: "order_updated", orderId, matchReason: "moved_by_hand", movedAt: new Date().toISOString(), movedFrom: [...new Set([...(Array.isArray(result.movedFrom) ? (result.movedFrom as string[]) : []), ...old])] } }).where(eq(sourceRecords.id, id));
      for (const r of answers) {
        const was = (r.resolution ?? {}) as Result & { sideEffect?: Result | null };
        if (!ordersOf(null, was as Parameters<typeof ordersOf>[1]).length) continue;
        await tx.update(reviewItems).set({ resolution: { ...was, action: "link_existing", targetOrderId: orderId, sideEffect: { ...was.sideEffect, orderId, packageId: undefined, linkedPackageId: undefined } } }).where(eq(reviewItems.id, r.id));
      }

      await settleOldReviews(tx, id, "moved");

      let said = `这封信归到 ${await orderLabel(tx, orderId)} 了`;
      if (row.rawText) said = await apply(tx, row as SourceRow, orderId, actor, said);
      else said += "。看板没存这封信的正文，单子没有改动";

      await tx.insert(auditLogs).values({ actor, action: "mail.move", objectType: "source_record", objectId: id, summary: "一封信改归到别的单", diff: { from: old, to: orderId } });
      for (const o of old) await tx.insert(auditLogs).values({ actor, action: "order.mail_moved", objectType: "order", objectId: o, summary: "有一封信认错了，改归到别的单。这一单没有自动改回", diff: { sourceRecordId: id, to: orderId } });
      return { ok: true as const, said, left };
    });
  } catch (err) {
    if (err instanceof Refuse) return { ok: false, message: err.message };
    throw err;
  }
}

/** 照信往这一单上补：走核实队列「关联已有」那条路，规矩只有一份。说不准是哪个包裹的，只归信、不改单 */
async function apply(tx: AppDb, row: SourceRow, orderId: string, actor: string, plain: string): Promise<string> {
  const { proposed } = readSource(row);
  try {
    return await tx.transaction(async (raw) => {
      const inner = raw as unknown as AppDb;
      const item = await createReviewItem(inner, { reason: "manual", candidates: [{ id: orderId }], proposed, sourceRecordId: row.id, actor, noTask: true });
      const done = await resolveReviewItem(inner, item.id, { action: "link_existing", targetOrderId: orderId, note: "在「收到的邮件」里改的归属", actor });
      if (!done.ok) throw new Refuse(done.message);
      return "said" in done && done.said ? done.said : plain;
    });
  } catch (err) {
    if (err instanceof Refuse) return `${plain}，单子没有改动：${err.message}`;
    throw err;
  }
}
