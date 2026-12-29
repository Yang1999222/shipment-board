/**
 * 随件数改少去掉了、改回来还要认得的件（v3.13.1）：单独记过费用的、退回商家了的。对账（reconcile.ts）调它。
 *
 * 去掉的时候写操作记录：是哪一行第几件，连它一共几件。费用先转到留下的件上，备注后面加一句给人看的（refund.ts 的 movedNote）。
 * 件数改回来，先没了的后回来：费用回到原来那件上，退回商家的还是退回商家。件数怎么一步步改少的，改回来就怎么一步步退回去。
 */
import { and, asc, eq, inArray, max, sql } from "drizzle-orm";
import { movedNote, refundNote } from "../../../shared/domain/refund.ts";
import type { AppDb } from "../../db/client.ts";
import { auditLogs, costEntries } from "../../db/schema.ts";

const MOVE = "cost.move";
const SENT = "stock.sent_back";

type Cost = Pick<typeof costEntries.$inferSelect, "id" | "note" | "amount" | "currency">;
type Spot = { id: string; item: string; seq: number };
/** 退回商家那次出库 */
export type SentBack = { at: string; note: string | null };
/** 去掉了的一件：原来的编号、在哪一行第几件，连它一共几件 */
export type Home = { unit?: string; item: string | null; seq: number; of: number; sentBack?: SentBack };
/** 一笔费用换到别的件上：那件去掉了（of），或者回到原来那件（left：备注里还剩几句） */
export type FeeStep = { cost: Cost; name: string; from: Spot; to: Spot } & ({ of: number } | { left: number });
/** 退回商家的那件去掉了（of），或者又算进来了 */
export type SentStep = { name: string; unit: Spot; of?: number; sentBack: SentBack };

/** 备注里写着的，这笔费用原来依次记在第几件上；没转过的是空的 */
export function movedFrom(note: string | null): number[] {
  const own = refundNote(note) ?? "";
  return note && note !== own && note.startsWith(own) ? [...note.slice(own.length).matchAll(/\d+/g)].map((m) => Number(m[0])) : [];
}

export async function moveFees(tx: AppDb, steps: readonly FeeStep[]): Promise<void> {
  for (const s of steps) {
    const { cost: c, name, from, to } = s;
    const was = movedFrom(c.note);
    const seqs = "left" in s ? was.slice(0, s.left) : [...was, from.seq];
    await tx.update(costEntries).set({ scopeId: to.id, note: [refundNote(c.note), ...seqs.map(movedNote)].filter(Boolean).join("；") || null }).where(eq(costEntries.id, c.id));
    const money = `单独记的 ${Number(c.amount)} ${c.currency}`;
    await tx.insert(auditLogs).values({
      actor: "system", action: MOVE, objectType: "unit", objectId: to.id,
      summary: `「${name.slice(0, 40)}」` + ("left" in s ? `第 ${to.seq} 件又算进来了，${money} 从第 ${from.seq} 件转回去` : `第 ${from.seq} 件随件数改少去掉了，${money} 转到第 ${to.seq} 件`),
      diff: { costId: c.id, from: from.id, to: to.id, amount: c.amount, currency: c.currency, ...("left" in s ? { left: s.left } : { item: from.item, seq: from.seq, of: s.of }) },
    });
  }
}

export async function noteSent(tx: AppDb, steps: readonly SentStep[]): Promise<void> {
  if (!steps.length) return;
  await tx.insert(auditLogs).values(steps.map(({ name, unit, of, sentBack }) => ({
    actor: "system", action: SENT, objectType: "unit", objectId: unit.id,
    summary: `「${name.slice(0, 40)}」第 ${unit.seq} 件退回商家了，${of == null ? "件数改回来，又算进来了" : "随件数改少去掉了"}`,
    diff: { item: unit.item, seq: unit.seq, ...(of == null ? {} : { of, sentBack }) },
  })));
}

/** 这一行里退回商家、随件数改少去掉了、还没回来的件。 */
export async function sentAway(db: AppDb, item: string): Promise<Home[]> {
  const logs = await db.select({ unit: auditLogs.objectId, diff: auditLogs.diff }).from(auditLogs).where(and(eq(auditLogs.action, SENT), sql`${auditLogs.diff}->>'item' = ${item}`)).orderBy(asc(auditLogs.createdAt));
  const last = new Map(logs.map((l) => { const d = l.diff as Home; return [d.seq, { ...d, unit: l.unit! }]; }));
  return [...last.values()].filter((h) => h.sentBack);
}

export const homeKey = (h: Home) => h.unit ?? `${h.item}|${h.seq}`;

/** 这一行里去掉过的件，后没了的在前。一件有几笔费用、又退回商家了的，合成一条。 */
export function homesOn(item: string, homes: readonly Home[]): Home[] {
  const bySeq = new Map<number, Home>();
  for (const h of homes) if (h.item === item) bySeq.set(h.seq, { ...bySeq.get(h.seq), ...h });
  return [...bySeq.values()].sort((a, b) => a.of - b.of);
}

/**
 * 转走过的费用（`item`、`order`：现在坐在哪一行、哪一单），原来依次记在哪几件上，按费用编号找。
 * 升级以前转走的，操作记录里没写哪一行：照现在坐着的那一行认；后来合并过别的单的，那一行的第几件可能是别人的，不认。
 */
export async function homesOf(db: AppDb, fees: readonly { id: string; note: string | null; item: string; order: string }[]): Promise<Map<string, Home[]>> {
  type Logged = { costId: string; from: string; item?: string; of?: number; left?: number };
  const logs = await db.select({ diff: auditLogs.diff, at: auditLogs.createdAt }).from(auditLogs)
    .where(and(eq(auditLogs.action, MOVE), inArray(sql`${auditLogs.diff}->>'costId'`, fees.map((f) => f.id)))).orderBy(asc(auditLogs.createdAt));
  const steps = new Map<string, (Logged & { at: Date })[]>();
  for (const l of logs) {
    const d = l.diff as Logged;
    const list = steps.get(d.costId) ?? [];
    steps.set(d.costId, d.left == null ? [...list, { ...d, at: l.at }] : list.slice(0, d.left));
  }
  const of = (f: { id: string; note: string | null }) => {
    const [seqs, own] = [movedFrom(f.note), steps.get(f.id) ?? []];
    return seqs.map((seq, i) => ({ seq, step: own.length === seqs.length ? own[i] : undefined }));
  };
  const unsure = fees.filter((f) => of(f).some((h) => !h.step?.item)).map((f) => f.order);
  const merged = new Map(unsure.length ? (await db.select({ id: auditLogs.objectId, at: max(auditLogs.createdAt) }).from(auditLogs)
    .where(and(eq(auditLogs.objectType, "order"), eq(auditLogs.action, "order.merge"), inArray(auditLogs.objectId, unsure))).groupBy(auditLogs.objectId)).map((r) => [r.id, r.at]) : []);
  return new Map(fees.map((f) => [f.id, of(f).map(({ seq, step }): Home => {
    const later = (merged.get(f.order)?.getTime() ?? -1) >= (step?.at.getTime() ?? 0);
    return { ...(step ? { unit: step.from } : {}), item: step?.item ?? (later ? null : f.item), seq, of: step?.of ?? seq };
  })]));
}
