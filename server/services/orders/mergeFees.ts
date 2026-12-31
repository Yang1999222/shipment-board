/**
 * 合并重复的订单时，几张单各记过的同一笔费用（v3.14.0）：
 *
 * - 说的是同一个包裹，种类、金额、币种、付款日又都一样：是同一笔，只算一笔。没算的那笔原样存进恢复资料，拆开时放回原来的包裹。
 *   一张单自己就记了两笔一样的，两笔都算。
 * - 几张合在一起、只拆出一张：算数的那笔是它带来的，会跟它走，还合着的单存着的那笔顶上。永久删除的那张也一样，它存着的从此算保留的单的。
 * - 不在同一个包裹上的，说不准是不是同一笔：都算着，说一声。
 */
import { and, eq, inArray, ne } from "drizzle-orm";
import { costLabel } from "../../../shared/domain/costs.ts";
import { groupMap } from "../../../shared/domain/groupMap.ts";
import { refundKey } from "../../../shared/domain/refund.ts";
import type { AppDb } from "../../db/client.ts";
import { costEntries, orderPackages, packages } from "../../db/schema.ts";
import { isRefund } from "../costs.ts";
import { shanghaiDay } from "../fxRates.ts";
import type { Payload } from "../trash.ts";
import type { MergeUndo, Other, SpareFee } from "./unmerge.ts";
import type { UnitUse } from "./usedUnits.ts";

type Fee = typeof costEntries.$inferSelect;
type Rows = Record<string, unknown>[];
type Log = { payload: Payload; undo: MergeUndo };
/** of = 哪几张单记的 */
export type Booked = { fee: Fee; of: readonly string[] };

const keyOf = (f: Fee, amount = Number(f.amount)) => [f.kind, amount, f.currency, shanghaiDay(f.paidAt)].join("|");
export const saying = (f: Fee, amount = Number(f.amount)) => `${costLabel(f.kind, f.scopeType)} ${amount} ${f.currency}（${shanghaiDay(f.paidAt)} 付）`;

/** 两个包裹上一样的费用有几笔。 */
export function feesInCommon(a: readonly Fee[], b: readonly Fee[]): number {
  const rest = b.map((f) => keyOf(f));
  return a.filter((f) => {
    const i = rest.indexOf(keyOf(f));
    if (i >= 0) rest.splice(i, 1);
    return i >= 0;
  }).length;
}

/** 同一个包裹上的费用里，哪几笔别的单也记过、不用再算：编号 → 替它算数的是哪笔。排在前面的留着算。 */
export function twinFees(rows: readonly Booked[]): Map<string, SpareFee> {
  const out = new Map<string, SpareFee>();
  const kept: { fee: Fee; of: readonly string[]; met: Set<string> }[] = [];
  for (const { fee, of } of rows) {
    const twin = kept.find((k) => keyOf(k.fee) === keyOf(fee) && !of.some((o) => k.met.has(o)));
    if (!twin) {
      kept.push({ fee, of, met: new Set(of) });
      continue;
    }
    out.set(fee.id, { id: fee.id, by: [...of], twin: twin.fee.id, of: [...twin.of] });
    for (const o of of) twin.met.add(o);
  }
  return out;
}

/** 合着的时候又并起来的两个包裹（mergeBoxes.ts 的 joinTwin）。awayOf = 并掉的那个是哪张单的；留下的那个上面的，照恢复资料看是哪张单带来的。 */
export async function twinsOf(tx: AppDb, keepId: string, stayId: string, away: { id: string; of: string }, logs: readonly Other[]): Promise<{ twins: Map<string, SpareFee>; notes: string[] }> {
  const fees = await tx.select().from(costEntries).where(and(eq(costEntries.scopeType, "package"), inArray(costEntries.scopeId, [stayId, away.id]))).orderBy(costEntries.createdAt, costEntries.id);
  const linked = (l: Other, orderId: string, id: unknown) => (l.payload.orderPackages as Rows | undefined)?.some((x) => x.orderId === orderId && x.packageId === id);
  const ownerOf = (fee: Fee) => {
    for (const l of logs) {
      const moved = l.undo.moved.find((m) => m.t === "costEntries" && m.id === fee.id);
      if (moved) return linked(l, keepId, moved.from.scopeId) ? keepId : l.undo.dropId;
    }
    return logs.find((l) => l.undo.added.packages.includes(stayId) && linked(l, l.undo.dropId, stayId))?.undo.dropId ?? keepId;
  };
  const twins = twinFees([...fees.filter((f) => f.scopeId === stayId).map((fee) => ({ fee, of: [ownerOf(fee)] })), ...fees.filter((f) => f.scopeId === away.id).map((fee) => ({ fee, of: [away.of] }))]);
  return { twins, notes: onceNotes(fees, twins) };
}

export const onceNotes = (fees: readonly Fee[], twins: ReadonlyMap<string, SpareFee>): string[] =>
  [...new Set(fees.filter((f) => twins.has(f.id)).map((f) => saying(f)))].map((what) => `几张单各记过同一笔${what}，只算一笔。真付过两次的，到运单详情的「税费和转运费」里再记一笔。`);

/** 合完一样的费用比哪一张单自己记的都多，又不在同一个包裹上：说不准是不是同一笔。at = 合完在留下的单的哪个包裹上，没算的、不在它上面的是空的。 */
export function doubtNotes(rows: readonly (Booked & { at: string | null })[], nameOf: (packageId: string) => string): string[] {
  return [...groupMap(rows, (r) => keyOf(r.fee)).values()].flatMap((same) => {
    const now = same.flatMap((r) => (r.at ? [r.at] : []));
    if (now.length <= mostOf(same.map((r) => r.of))) return [];
    return [`有 ${now.length} 笔一样的${saying(same[0]!.fee)}，记在${[...new Set(now.map(nameOf))].join("、")}上，说不准是不是同一笔，都算进了成本。真是重的，到运单详情的「税费和转运费」里删掉一笔。`];
  });
}

/** 哪一张单自己记的最多，记了几笔 */
const mostOf = (owners: readonly (readonly string[])[]) => Math.max(0, ...[...new Set(owners.flat())].map((o) => owners.filter((of) => of.includes(o)).length));

/** 记在件上的（退款、另外记的费用）：记过的件都留着，几张单各记过一笔一样的，两笔都算着。一笔退款分在几件上的，合起来算一笔。 */
export async function unitDoubts(tx: AppDb, orderOf: ReadonlyMap<string, string>): Promise<string[]> {
  if (new Set(orderOf.values()).size < 2) return [];
  const rows = await tx.select().from(costEntries).where(and(eq(costEntries.scopeType, "unit"), inArray(costEntries.scopeId, [...orderOf.keys()]))).orderBy(costEntries.createdAt, costEntries.id);
  const once = [...groupMap(rows, (r) => `${orderOf.get(r.scopeId)}|${isRefund(r) ? refundKey(r) : r.id}`).values()].map((l) => ({ fee: l[0]!, of: [orderOf.get(l[0]!.scopeId)!], amount: Number(l.reduce((n, r) => n + Number(r.amount), 0).toFixed(4)) }));
  return [...groupMap(once, (r) => keyOf(r.fee, r.amount)).values()].flatMap((same) => (same.length > mostOf(same.map((r) => r.of))
    ? [`有 ${same.length} 笔一样的${saying(same[0]!.fee, same[0]!.amount)}，是几张单各自记在件上的，说不准是不是同一笔，都算进了成本。真是重的，到运单详情的「库存和成本」里删掉一笔。`] : []));
}

/**
 * 几张单的件都动过、放不下时：有的件只是记过退款，删掉哪张单的退款就放得下，说清是哪张单的哪几笔。先看要合掉的，再看保留的；没有这样的返回空。
 * fits = 只剩这些动过的件时，放得下吗。
 */
export async function refundTip(tx: AppDb, p: { keepId: string; dropIds: readonly string[]; dayOf: (orderId: string) => string; used: readonly UnitUse[]; orderOf: (u: UnitUse) => string; fits: (left: readonly UnitUse[]) => boolean }): Promise<string> {
  const has = (ids: readonly string[]) => p.used.filter((u) => u.refunded && ids.includes(p.orderOf(u)));
  const drops = p.dropIds.filter((id) => has([id]).length);
  const ids = [...drops.map((id) => [id]), [p.keepId], drops].find((l) => has(l).length && p.fits(p.used.filter((u) => !has(l).includes(u))));
  if (!ids) return "";
  const off = new Set(has(ids).map((u) => u.unit.id));
  // 一笔退款分在几件上，卖掉了的那件上也有一份：删是一起删的，按整笔说
  const mine = new Map(p.used.filter((u) => ids.includes(p.orderOf(u))).map((u) => [u.unit.id, p.orderOf(u)]));
  const rows = (await tx.select().from(costEntries).where(and(eq(costEntries.scopeType, "unit"), inArray(costEntries.scopeId, [...mine.keys()]))).orderBy(costEntries.createdAt, costEntries.id)).filter(isRefund);
  const list = [...groupMap(rows, (r) => `${mine.get(r.scopeId)}|${refundKey(r)}`).values()].filter((l) => l.some((r) => off.has(r.scopeId)))
    .map((l) => `${Number(l.reduce((n, r) => n + Number(r.amount), 0).toFixed(4))} ${l[0]!.currency}（${shanghaiDay(l[0]!.paidAt)}）`);
  const who = ids.length > 1 ? "要合掉的那几张单" : ids[0] === p.keepId ? "要保留的那张单" : p.dropIds.length > 1 ? `要合掉的、${p.dayOf(ids[0]!)} 录入的那张单` : "要合掉的那张单";
  return `也可以先删掉${who}上的退款 ${list.slice(0, 3).join("、")}${list.length > 3 ? ` 等 ${list.length} 笔` : ""}，再合并：打开它的详情，在「库存和成本」里删。真是另外退的一笔，合并后再记到留下的单上。`;
}

/**
 * 两张单共用的包裹并掉了，只拆出一张：包裹跟着它回来了，搬走的费用当时只记在另一张的恢复资料里（mergePackages.ts 的 absorb），也一起回包裹上。
 * 不然包裹是空的，钱留在保留的单上。返回跟着走了的那几笔。
 */
async function sharedBack(tx: AppDb, others: readonly Other[]): Promise<Set<string>> {
  const moves = others.flatMap((o) => o.undo.moved.filter((m) => m.t === "costEntries").map((m) => ({ o, m, box: String(m.from.scopeId) })));
  const alive = new Set(moves.length ? (await tx.select({ id: packages.id }).from(packages).where(inArray(packages.id, moves.map((x) => x.box)))).map((r) => r.id) : []);
  const gone = new Set<string>();
  for (const { o, m, box } of moves) {
    if (!alive.has(box)) continue;
    const done = await tx.update(costEntries).set({ scopeId: box }).where(and(eq(costEntries.id, m.id), eq(costEntries.scopeId, String(m.to.scopeId)))).returning({ id: costEntries.id });
    for (const r of done) gone.add(r.id);
    o.undo.moved = o.undo.moved.filter((x) => x !== m);
    o.dirty = true;
  }
  return gone;
}

/**
 * 已取消的包裹不带过来，它的费用挂在哪个包裹上：保留的单自己的、还在走的 → 别的还在走的 → 剩下的；和别的单共用的，费用照里面的货分，
 * 那张单也会分到一份，所以每一档里独用的在前，再是先建的。合并时、拆开一张后重新找地方挂，都照这个。
 */
export function hostOf<T extends Pick<typeof packages.$inferSelect, "id" | "stage" | "createdAt">>(boxes: readonly T[], own: (x: T) => boolean, shared: (x: T) => boolean): T | undefined {
  const rank = (x: T) => (x.stage === "cancelled" ? 4 : own(x) ? 0 : 2) + Number(shared(x));
  return [...boxes].sort((a, b) => rank(a) - rank(b) || a.createdAt.getTime() - b.createdAt.getTime() || (a.id < b.id ? -1 : 1))[0];
}

/**
 * 已取消的包裹没带过来的，费用挂在了留下的包裹上（mergePackages.ts 的 leaveBehind）；那个包裹是刚拆开的这张带来的，跟着走了，
 * 或者两边都还用着：改挂到保留的单上更靠前的那个（hostOf）。没有别的包裹可挂，就先留在那里，它自己那张拆开时再拿回去。
 */
async function hostAgain(tx: AppDb, undo: MergeUndo, others: readonly Other[]): Promise<void> {
  const left = new Set(undo.added.packages);
  const guests = others.flatMap((o) => o.undo.moved.filter((m) => m.t === "costEntries" && left.has(String(m.to.scopeId)) && o.undo.swap.some(([from, to]) => from === m.from.scopeId && to === null)).map((m) => ({ o, m })));
  if (!guests.length) return;
  const here = await tx.select({ id: packages.id, stage: packages.stage, createdAt: packages.createdAt }).from(orderPackages).innerJoin(packages, eq(packages.id, orderPackages.packageId)).where(eq(orderPackages.orderId, undo.keepId));
  if (!here.length) return;
  const theirs = new Set(others.flatMap((o) => o.undo.added.packages));
  const shared = new Set((await tx.select({ id: orderPackages.packageId }).from(orderPackages).where(and(inArray(orderPackages.packageId, here.map((p) => p.id)), ne(orderPackages.orderId, undo.keepId)))).map((r) => r.id));
  const host = hostOf(here, (p) => !theirs.has(p.id), (p) => shared.has(p.id))!;
  for (const { o, m } of guests) {
    if (host.id === m.to.scopeId) continue;
    await tx.update(costEntries).set({ scopeId: host.id }).where(and(eq(costEntries.id, m.id), eq(costEntries.scopeId, String(m.to.scopeId))));
    m.to = { scopeId: host.id };
    o.dirty = true;
  }
}

/** 一张单刚拆开：还合着的别的单，替它们算数的那笔要是只有拆开的这张记过、或者跟着包裹走了，换成算它们自己存着的。 */
export async function feesBack(tx: AppDb, undo: MergeUndo, others: readonly Other[]): Promise<void> {
  const left = await sharedBack(tx, others);
  await hostAgain(tx, undo, others);
  const waiting = others.flatMap((o) => (o.undo.fees ?? []).filter((f) => f.of.includes(undo.dropId)).map((f) => ({ o, f })));
  if (!waiting.length) return;
  // 合着时人删掉了的，就是不要了，不拿存着的顶
  const alive = new Set((await tx.select({ id: costEntries.id }).from(costEntries).where(inArray(costEntries.id, waiting.map((w) => w.f.twin)))).map((r) => r.id));
  /** 走了的那笔 → 现在算数的。这一张里存着保留的单的（settleFees），刚放到保留的单上 */
  const now = new Map((undo.fees ?? []).filter((f) => f.by.includes(undo.keepId)).map((f) => [f.twin, f]));
  for (const { o, f } of waiting) {
    o.dirty = true;
    f.of = f.of.filter((id) => id !== undo.dropId);
    if ((f.of.length && !left.has(f.twin)) || !alive.has(f.twin)) continue;
    const instead = now.get(f.twin);
    if (instead) {
      Object.assign(f, { twin: instead.id, of: [...instead.by] });
      continue;
    }
    const rows = (o.payload.costEntries ?? []) as Rows;
    const row = rows.find((r) => r.id === f.id);
    const at = new Map(o.undo.swap).get(String(row?.scopeId));
    if (!row || !at) continue;
    now.set(f.twin, f);
    o.payload.costEntries = rows.filter((r) => r !== row);
    o.undo.fees = o.undo.fees!.filter((x) => x !== f);
    await tx.insert(costEntries).values({ ...(row as unknown as Fee), scopeId: at, paidAt: new Date(String(row.paidAt)), createdAt: new Date(String(row.createdAt)) }).onConflictDoNothing();
    o.undo.moved.push({ t: "costEntries", id: f.id, own: "scopeId", from: { scopeId: String(row.scopeId) }, to: { scopeId: at } });
  }
}

/**
 * gone 永久删除了：它记的从此算保留的单的，它碰过的包裹定在保留的单上（mergeSettle.ts），那上面没算的费用都不再放回原处。
 * 替它们算数的那笔以后要跟着别的单走的，留一笔在那张单那里，它拆开时放到保留的单上；保留的单自己有的就不用。要在改 others 的包裹之前调。
 */
export function settleFees(gone: MergeUndo, payload: Payload, others: readonly Other[]): void {
  const { keepId, dropId } = gone;
  const settled = new Set(gone.added.packages);
  const now = (ids: readonly string[]) => [...new Set(ids.map((id) => (id === dropId ? keepId : id)))];
  const loose: { fee: SpareFee; row: Rows[number] }[] = [];
  for (const l of [{ payload, undo: gone }, ...others] as Log[]) {
    const into = new Map(l.undo.swap);
    const mine = new Set((l.payload.orderPackages ?? []).flatMap((x) => (x.orderId === keepId ? [x.packageId] : [])));
    const rows = l.payload.costEntries ?? [];
    for (const fee of [...(l.undo.fees ?? [])]) {
      Object.assign(fee, { by: now(fee.by), of: now(fee.of) });
      const row = rows.find((r) => r.id === fee.id);
      const at = into.get(String(row?.scopeId));
      if (!row || !at || (l.undo !== gone && !(mine.has(row.scopeId) && settled.has(at)))) continue;
      loose.push({ fee: { ...fee, by: [keepId] }, row: { ...row, scopeId: at } });
      l.payload.costEntries = l.payload.costEntries!.filter((r) => r !== row);
      l.undo.fees = l.undo.fees!.filter((f) => f !== fee);
    }
  }
  for (const { fee, row } of loose) {
    if (fee.of.includes(keepId) || others.some((o) => o.undo.fees?.some((f) => f.twin === fee.twin && f.by.includes(keepId)))) continue;
    const o = others.find((x) => fee.of.includes(x.undo.dropId));
    if (!o) continue;
    o.payload.costEntries = [...((o.payload.costEntries ?? []) as Rows), row];
    o.undo.fees = [...(o.undo.fees ?? []), fee];
  }
}
