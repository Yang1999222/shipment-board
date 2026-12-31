/**
 * 合并订单时的包裹：几张单各建了一个同单号的包裹，其实是同一个，并成一个；轨迹、费用、待办、图片搬过去。
 * 同单号但各自在不同的箱里、或都还挂着别的单的，分不清哪个该留，两个都留着。
 * 几张单各记过同一笔费用的，只算一笔；都没单号、费用一样的，也是同一个包裹录了几遍（mergeFees.ts）。
 * 已取消的包裹不带过来，跟着合掉的单进最近删除。
 */
import { and, count, eq, inArray, notInArray } from "drizzle-orm";
import { stageGoesBack } from "../../../src/domain/status.ts";
import type { AppDb } from "../../db/client.ts";
import {
  aiExplanations, consolidationPackages, costEntries, events, mediaImages, orderPackages, packageForwarding, packageInbound, packageLegs, packages, stockUnits, tasks,
} from "../../db/schema.ts";
import { mirrorPackageOntoOpenLeg } from "../packageLegs.ts";
import { packRows, type TableKey } from "../trash.ts";
import type { MergeLog } from "./merge.ts";
import { fillBlanks, type Inside, sameCarrier } from "./mergeBlanks.ts";
import { doubtNotes, feesInCommon, hostOf, onceNotes, twinFees } from "./mergeFees.ts";
import { joinLegs } from "./mergeLegs.ts";
import { trackingText } from "./queries.ts";
import { plain, type Plain, type SpareFee } from "./unmerge.ts";

type Link = typeof orderPackages.$inferSelect;
type Pkg = typeof packages.$inferSelect;
type LegRow = typeof packageLegs.$inferSelect;
export const TRACKING_MIN = 8;
const cancelled = (p: Pkg) => p.stage === "cancelled";

type Input = {
  keepId: string;
  /** 保留的排第一 */
  orderIds: string[];
  links: readonly Link[];
  /** 同一个订单号、这次留着不动的单上的包裹：合掉的单上有同单号的，并进那一个，不带到保留的单上 */
  siblings: ReadonlySet<string>;
  /** 哪些单上已取消的包裹不带：都不带（保留的单本来已取消，合完不该是）、只是合掉的单上的不带、都带（合完本来就是已取消） */
  dead: "all" | "dropped" | "none";
  /** 和保留的那张像是分开买的两样 */
  apart: ReadonlySet<string>;
  /** 每个包裹里分了什么 */
  inside: Inside;
  logOf: (orderIds: string[]) => MergeLog;
  notes: string[];
  refuse: (message: string) => never;
  now: Date;
};
export type PackagePlan = {
  /** 被并掉的包裹 → 留下的包裹 */
  gone: Map<string, string>;
  /** 已取消的包裹：不留在保留的单上（不然整单会变成已取消，或者同一个单号有两个） */
  behind: Set<string>;
  /** 里面跟着单子进最近删除的（还挂着别的单的不算） */
  trashed: Set<string>;
  /** 没单号的包裹对的是哪个单号，是猜的：要告诉人的话 */
  guessed: string[];
};

/** order_packages 由调用方改；gone、trashed 的包裹行由调用方删。 */
export async function mergePackages(tx: AppDb, p: Input): Promise<PackagePlan> {
  const { links, logOf, notes } = p;
  const out: PackagePlan = { gone: new Map(), behind: new Set(), trashed: new Set(), guessed: [] };
  const ids = [...new Set([...links.map((l) => l.packageId), ...p.siblings])];
  if (!ids.length) return out;
  const pkgs = await tx.select().from(packages).where(inArray(packages.id, ids)).orderBy(packages.id).for("update");
  const owners = (id: string) => links.filter((l) => l.packageId === id).map((l) => l.orderId);
  const outside = new Set((await tx.select({ id: orderPackages.packageId }).from(orderPackages).where(and(inArray(orderPackages.packageId, ids), notInArray(orderPackages.orderId, p.orderIds)))).map((r) => r.id));
  const boxed = new Set((await tx.select({ id: consolidationPackages.packageId }).from(consolidationPackages).where(inArray(consolidationPackages.packageId, ids))).map((r) => r.id));
  const legCounts = new Map((await tx.select({ id: packageLegs.packageId, n: count() }).from(packageLegs).where(inArray(packageLegs.packageId, ids)).groupBy(packageLegs.packageId)).map((r) => [r.id, Number(r.n)]));
  const eventCount = new Map((await tx.select({ id: events.objectId, n: count() }).from(events).where(and(eq(events.objectType, "package"), inArray(events.objectId, ids))).groupBy(events.objectId)).map((r) => [r.id, Number(r.n)]));
  const fixed = (x: Pkg) => outside.has(x.id) || boxed.has(x.id);
  const kept = (x: Pkg) => owners(x.id).includes(p.keepId);
  const dead = (x: Pkg) => cancelled(x) && (p.dead === "all" || (p.dead === "dropped" && !kept(x)));

  const pairs: [away: Pkg, stay: Pkg][] = [];
  const byNo = new Map<string, Pkg[]>();
  for (const x of pkgs) {
    const no = trackingText(x.trackingNo);
    if (no.length >= TRACKING_MIN) byNo.set(no, [...(byNo.get(no) ?? []), x]);
  }
  for (const list of byNo.values()) {
    if (list.length < 2) continue;
    // 还在走的不并进别的单上已取消的那个：不然那张单的包裹会跟着活过来
    const live = list.some((x) => owners(x.id).length && !cancelled(x));
    const usable = list.filter((x) => !live || !cancelled(x) || !outside.has(x.id));
    const ours = usable.filter((x) => owners(x.id).length);
    const theirs = usable.find((x) => !owners(x.id).length);
    if (theirs && ours.length && !ours.some(kept)) {
      for (const x of ours) if (!fixed(x)) pairs.push([x, theirs]);
      continue;
    }
    // 保留的单上那个已取消、又挂着别的单的：并不进来，只从保留的单上摘下来，不然同一个单号有两个
    if (ours.some((x) => !cancelled(x))) for (const x of list) if (!usable.includes(x) && owners(x.id).length) out.behind.add(x.id);
    if (ours.length < 2 || ours.every(dead)) continue;
    // 都一样时留保留那张单上的
    const [stay, ...rest] = ours.sort((a, b) => Number(fixed(b)) - Number(fixed(a)) || Number(cancelled(a)) - Number(cancelled(b)) || (legCounts.get(b.id) ?? 0) - (legCounts.get(a.id) ?? 0) || (eventCount.get(b.id) ?? 0) - (eventCount.get(a.id) ?? 0) || Number(kept(b)) - Number(kept(a)) || (a.id < b.id ? -1 : 1));
    for (const x of rest) {
      if (!fixed(x)) pairs.push([x, stay!]);
      else if (!dead(x)) notes.push(`单号 ${x.trackingNo} 有两个包裹，各自合过箱或还挂着别的单，两个都留着。`);
    }
  }
  const fees = await tx.select().from(costEntries).where(and(eq(costEntries.scopeType, "package"), inArray(costEntries.scopeId, pkgs.map((x) => x.id)))).orderBy(costEntries.createdAt, costEntries.id);
  const feesOn = (x: Pkg) => fees.filter((f) => f.scopeId === x.id);
  // 一边只写了快递、还没单号，另一边有单号：是同一个包裹还没填单号（mergeBlanks.ts）
  const paired = new Set(pairs.flatMap(([a, b]) => [a.id, b.id]));
  const tracked = (x: Pkg) => Boolean(x.trackingNo?.trim());
  const arrived = (x: Pkg) => x.stage === "delivered";
  const blank = (x: Pkg) => owners(x.id).length > 0 && !tracked(x) && !fixed(x) && !eventCount.get(x.id) && !cancelled(x);
  const boxOf = (x: Pkg) => ({ pkg: x, of: owners(x.id), fees: feesOn(x) });
  const filled = fillBlanks(pkgs.filter((x) => blank(x) && !arrived(x)).map(boxOf), pkgs.filter((q) => owners(q.id).length && tracked(q) && !cancelled(q) && !paired.has(q.id)).map(boxOf), p.inside);
  for (const pair of filled.pairs) {
    paired.add(pair[0].id).add(pair[1].id);
    pairs.push(pair);
  }
  notes.push(...(out.guessed = filled.notes));

  // 还没对上的，和别的单记过同一笔费用：也是同一个包裹，录了几遍。都没单号的，要么都签收了，要么都没有
  const into = (stay: Pkg) => [stay, ...pairs.flatMap(([a, b]) => (b === stay ? [a] : []))];
  const keepFirst = [...pkgs].sort((a, b) => Number(kept(b)) - Number(kept(a)));
  for (const x of keepFirst.toReversed()) {
    const mine = owners(x.id);
    if (!blank(x) || paired.has(x.id) || mine.some((o) => p.apart.has(o))) continue;
    const stay = keepFirst.find((q) => {
      if (q === x || !owners(q.id).length || cancelled(q) || pairs.some(([a]) => a === q) || !sameCarrier(x, q) || (arrived(x) !== arrived(q) && !(tracked(q) && arrived(q)))) return false;
      const all = into(q);
      return !all.some((y) => owners(y.id).some((o) => mine.includes(o) || p.apart.has(o))) && feesInCommon(feesOn(x), all.flatMap(feesOn)) > 0;
    });
    if (!stay) continue;
    paired.add(x.id).add(stay.id);
    pairs.push([x, stay]);
  }
  const booked = (x: Pkg) => feesOn(x).map((fee) => ({ fee, of: owners(x.id).length ? owners(x.id) : [x.id] }));
  const twins = new Map([...new Set(pairs.map(([, stay]) => stay))].flatMap((stay) => [...twinFees(into(stay).flatMap(booked))]));
  let n = p.now.getTime() * 1000;
  for (const [away, stay] of pairs) {
    // 几张单共用这个包裹的，各存一份：先恢复哪张都找得回来（放回时已经有了就跳过）
    const logs = [...new Set(owners(away.id).map((id) => logOf([id])))];
    await absorb(tx, away, stay, logs, p.now, () => ++n, twins);
    out.gone.set(away.id, stay.id);
  }

  for (const x of pkgs) if (owners(x.id).length && dead(x) && !paired.has(x.id)) out.behind.add(x.id);
  // 费用优先挂在保留的单自己的、还在走的包裹上：别的单带来的，拆开时会跟着走；和别的单共用的，那张单也会分到一份
  const onKeep = pkgs.filter((x) => !out.gone.has(x.id) && !out.behind.has(x.id) && owners(x.id).length && (kept(x) || !p.siblings.has(x.id) || [...out.gone].some(([a, b]) => b === x.id && owners(a).includes(p.keepId))));
  const host = hostOf(onKeep, kept, (x) => outside.has(x.id) || owners(x.id).length > 1);
  for (const x of pkgs) {
    if (!out.behind.has(x.id) || outside.has(x.id)) continue;
    const name = x.trackingNo?.trim() || "没单号的包裹";
    if (boxed.has(x.id)) p.refuse(`没有合并：已取消的包裹 ${name} 还在箱子里。先把它从箱子里移出来，再合并。`);
    const logs = [...new Set(owners(x.id).map((id) => logOf([id])))];
    await leaveBehind(tx, x, logs, p.keepId, host, () => p.refuse(`没有合并：已取消的包裹 ${name} 记过费用，留下的单还没有包裹可以挂这笔费用。先给留下的单加上包裹，或把费用改到别处，再合并。`));
    out.trashed.add(x.id);
  }
  const on = new Set(onKeep.map((x) => x.id));
  const at = (id: string) => (out.trashed.has(id) ? host?.id : (out.gone.get(id) ?? id));
  const nos = new Map(pkgs.map((x) => [x.id, x.trackingNo?.trim()]));
  notes.push(...onceNotes(fees, twins), ...doubtNotes(pkgs.filter((x) => owners(x.id).length).flatMap((x) => booked(x).map((r) => ({ ...r, at: !twins.has(r.fee.id) && on.has(at(x.id) ?? "") ? at(x.id)! : null }))), (id) => (nos.get(id) ? `包裹 ${nos.get(id)}` : "没单号的包裹")));
  return out;
}

const saver = (logs: readonly MergeLog[]) => (key: TableKey, rows: Record<string, unknown>[], to = logs) => {
  if (rows.length) for (const l of to) l.payload[key] = [...(l.payload[key] ?? []), ...packRows(key, rows)];
};

const PKG_COLS = ["carrier", "route", "expectedDeliveryDate", "latestSummary", "stage"] as const;
const LEG_COLS = ["packageId", "seq", "carrier", "trackingNo", "carrierTrackingKey", "stage", "latestSummary", "closedAt"] as const;

/** away 并进 stay：说的是同一个包裹。twins：两边各记过的同一笔费用，哪几笔不算（mergeFees.ts）。 */
export async function absorb(tx: AppDb, away: Pkg, stay: Pkg, logs: readonly MergeLog[], now: Date, tick: () => number, twins: ReadonlyMap<string, SpareFee>): Promise<void> {
  const log = logs[0]!;
  const save = saver(logs);
  save("packages", [away]);
  const legsOf = (id: string) => tx.select().from(packageLegs).where(eq(packageLegs.packageId, id)).orderBy(packageLegs.seq);
  const [awayLegs, stayLegs] = [await legsOf(away.id), await legsOf(stay.id)];
  const { twin, order } = joinLegs(stayLegs, awayLegs);
  save("packageLegs", awayLegs.filter((l) => twin.has(l.id)));
  if (order.length > stayLegs.length) await seatLegs(tx, stay.id, order, new Map([...awayLegs, ...stayLegs].map((l) => [l.id, l])), now);
  // 说的是同一段，留下的没写单号、并掉的写着：补上，不然合着的时候那一段的单号就看不到了
  for (const l of awayLegs) {
    const s = l.trackingNo?.trim() ? stayLegs.find((x) => x.id === twin.get(l.id) && !x.trackingNo?.trim()) : undefined;
    if (s) await tx.update(packageLegs).set({ trackingNo: l.trackingNo, carrierTrackingKey: l.carrierTrackingKey, carrier: l.carrier || s.carrier }).where(eq(packageLegs.id, s.id));
  }

  const known = new Set((await tx.select({ f: events.fingerprint }).from(events).where(and(eq(events.objectType, "package"), eq(events.objectId, stay.id)))).map((r) => r.f).filter(Boolean));
  for (const e of await tx.select().from(events).where(and(eq(events.objectType, "package"), eq(events.objectId, away.id)))) {
    if (e.fingerprint && known.has(e.fingerprint)) {
      save("events", [e], [log]);
      await tx.delete(events).where(eq(events.id, e.id));
      continue;
    }
    // 改单号以前收到的是错单号的：不挂到留下的那一段，否则会盖住对的
    const own = awayLegs.find((l) => l.id === e.packageLegId) ?? (e.packageLegId ? undefined : awayLegs[0]);
    const wrong = own && e.receivedAt < own.createdAt;
    const to = { objectId: stay.id, packageLegId: wrong ? own.id : e.packageLegId ? (twin.get(e.packageLegId) ?? e.packageLegId) : null };
    await tx.update(events).set(to).where(eq(events.id, e.id));
    log.undo.moved.push({ t: "events", id: e.id, own: "objectId", from: { objectId: away.id, packageLegId: e.packageLegId }, to });
  }

  for (const [key, table] of [["packageForwarding", packageForwarding], ["packageInbound", packageInbound]] as const) {
    const [theirs] = await tx.select().from(table).where(eq(table.packageId, away.id));
    if (!theirs) continue;
    save(key, [theirs]);
    const added = await tx.insert(table).values({ ...theirs, packageId: stay.id } as never).onConflictDoNothing().returning({ id: table.packageId });
    if (added.length) log.undo.added[key === "packageForwarding" ? "forwarding" : "inbound"].push(stay.id);
  }
  const twice = twins.size ? await tx.delete(costEntries).where(and(inArray(costEntries.id, [...twins.keys()]), eq(costEntries.scopeType, "package"), eq(costEntries.scopeId, away.id))).returning() : [];
  save("costEntries", twice);
  if (twice.length) for (const l of logs) l.undo.fees = [...(l.undo.fees ?? []), ...twice.map((f) => structuredClone(twins.get(f.id)!))];
  await moveCosts(tx, away.id, stay.id, log);
  for (const r of await tx.update(tasks).set({ objectId: stay.id }).where(and(eq(tasks.objectType, "package"), eq(tasks.objectId, away.id))).returning({ id: tasks.id })) {
    log.undo.moved.push({ t: "tasks", id: r.id, own: "objectId", from: { objectId: away.id }, to: { objectId: stay.id } });
  }
  await moveImages(tx, away.id, stay.id, log);
  await tx.update(stockUnits).set({ packageId: stay.id }).where(eq(stockUnits.packageId, away.id));
  await tx.delete(aiExplanations).where(eq(aiExplanations.packageId, away.id));

  // 缺的补上；没取消的、走得更远的那个状态是真的
  const further = !cancelled(away) && (cancelled(stay) || stageGoesBack(away.stage, stay.stage));
  const was = { ...stay };
  const [is] = await tx.update(packages).set({
    carrier: stay.carrier || away.carrier, route: stay.route ?? away.route, expectedDeliveryDate: stay.expectedDeliveryDate ?? away.expectedDeliveryDate,
    latestSummary: (further ? away.latestSummary : null) || stay.latestSummary || away.latestSummary, ...(further ? { stage: away.stage } : {}), updatedAt: now,
  }).where(eq(packages.id, stay.id)).returning();
  if (further && order.length) await mirrorPackageOntoOpenLeg(tx, stay.id, { stage: away.stage, latestSummary: away.latestSummary ?? undefined });
  Object.assign(stay, is);
  record(log, away.id, "packages", "id", PKG_COLS, was, is!, tick);
  for (const l of await legsOf(stay.id)) record(log, away.id, "packageLegs", "packageId", LEG_COLS, [...awayLegs, ...stayLegs].find((x) => x.id === l.id)!, l, tick);
}

/** 改过的列记进恢复资料，一样的不记。 */
function record<T extends { id: string }>(log: MergeLog, by: string, t: "packages" | "packageLegs", own: keyof T & string, cols: readonly (keyof T & string)[], was: T, is: T, tick: () => number) {
  const changed = cols.filter((c) => plain(was[c]) !== plain(is[c]));
  if (!changed.length) return;
  const pick = (r: T) => Object.fromEntries([own, ...changed].map((c) => [c, r[c as keyof T] instanceof Date ? (r[c as keyof T] as Date).toISOString() : r[c as keyof T]])) as Record<string, Plain>;
  log.undo.moved.push({ t, id: was.id, own, from: pick(was), to: pick(is), n: tick(), by });
}

/** 按 order 重排成 1、2、3…；夹在中间的段都走完了。先挪开再坐下，序号不会撞。 */
async function seatLegs(tx: AppDb, packageId: string, order: readonly string[], rows: ReadonlyMap<string, LegRow>, now: Date) {
  for (const [i, id] of order.entries()) await tx.update(packageLegs).set({ packageId, seq: -(i + 1) }).where(eq(packageLegs.id, id));
  for (const [i, id] of order.entries()) {
    const l = rows.get(id)!;
    const moved = l.packageId !== packageId;
    await tx.update(packageLegs).set({ seq: i + 1, ...(moved && !l.closedAt && i < order.length - 1 ? { closedAt: now } : {}) }).where(eq(packageLegs.id, id));
  }
}

async function moveCosts(tx: AppDb, from: string, to: string, log: MergeLog) {
  for (const r of await tx.update(costEntries).set({ scopeId: to }).where(and(eq(costEntries.scopeType, "package"), eq(costEntries.scopeId, from))).returning({ id: costEntries.id })) {
    log.undo.moved.push({ t: "costEntries", id: r.id, own: "scopeId", from: { scopeId: from }, to: { scopeId: to } });
  }
}

async function moveImages(tx: AppDb, from: string, to: string | null, log: MergeLog) {
  for (const r of await tx.update(mediaImages).set({ packageId: to }).where(eq(mediaImages.packageId, from)).returning({ id: mediaImages.id })) {
    log.undo.moved.push({ t: "mediaImages", id: r.id, own: "packageId", from: { packageId: from }, to: { packageId: to } });
  }
}

/** 已取消的包裹跟着合掉的单进最近删除；它上面的费用、待办、图片留在保留的单上。 */
async function leaveBehind(tx: AppDb, x: Pkg, logs: readonly MergeLog[], keepId: string, host: Pkg | undefined, noHost: () => never): Promise<void> {
  const log = logs[0]!;
  const save = saver(logs);
  if (host) await moveCosts(tx, x.id, host.id, log);
  else if ((await tx.select({ id: costEntries.id }).from(costEntries).where(and(eq(costEntries.scopeType, "package"), eq(costEntries.scopeId, x.id))).limit(1)).length) noHost();
  save("packages", [x]);
  save("packageLegs", await tx.select().from(packageLegs).where(eq(packageLegs.packageId, x.id)));
  save("packageForwarding", await tx.select().from(packageForwarding).where(eq(packageForwarding.packageId, x.id)));
  save("packageInbound", await tx.select().from(packageInbound).where(eq(packageInbound.packageId, x.id)));
  save("events", await tx.delete(events).where(and(eq(events.objectType, "package"), eq(events.objectId, x.id))).returning(), [log]);
  for (const r of await tx.update(tasks).set({ objectType: "order", objectId: keepId }).where(and(eq(tasks.objectType, "package"), eq(tasks.objectId, x.id))).returning({ id: tasks.id })) {
    log.undo.moved.push({ t: "tasks", id: r.id, own: "objectId", from: { objectType: "package", objectId: x.id }, to: { objectType: "order", objectId: keepId } });
  }
  await moveImages(tx, x.id, null, log);
  await tx.delete(aiExplanations).where(eq(aiExplanations.packageId, x.id));
}
