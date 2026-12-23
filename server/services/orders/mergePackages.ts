/**
 * 合并订单时的包裹：几张单各建了一个同单号的包裹，其实是同一个，并成一个；轨迹、费用、待办、图片搬过去。
 * 同单号但各自在不同的箱里、或都还挂着别的单的，分不清哪个该留，两个都留着。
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
import { trackingText } from "./queries.ts";

type Link = typeof orderPackages.$inferSelect;
type Pkg = typeof packages.$inferSelect;
const TRACKING_MIN = 8;

/**
 * 返回：被并掉的包裹 → 留下的包裹。order_packages 由调用方改。
 * siblings = 同一个订单号、这次留着不动的单上的包裹：合掉的单上有同单号的，并进那一个，不带到保留的单上。
 */
export async function mergePackages(tx: AppDb, orderIds: string[], links: readonly Link[], siblings: ReadonlySet<string>, logOf: (orderIds: string[]) => MergeLog, notes: string[], now: Date): Promise<Map<string, string>> {
  const gone = new Map<string, string>();
  const ids = [...new Set([...links.map((l) => l.packageId), ...siblings])];
  if (ids.length < 2) return gone;
  const pkgs = await tx.select().from(packages).where(inArray(packages.id, ids)).orderBy(packages.id).for("update");
  const owners = (id: string) => links.filter((l) => l.packageId === id).map((l) => l.orderId);
  const outside = new Set((await tx.select({ id: orderPackages.packageId }).from(orderPackages).where(and(inArray(orderPackages.packageId, ids), notInArray(orderPackages.orderId, orderIds)))).map((r) => r.id));
  const boxed = new Set((await tx.select({ id: consolidationPackages.packageId }).from(consolidationPackages).where(inArray(consolidationPackages.packageId, ids))).map((r) => r.id));
  const legs = await tx.select().from(packageLegs).where(inArray(packageLegs.packageId, ids)).orderBy(packageLegs.packageId, packageLegs.seq);
  const eventCount = new Map((await tx.select({ id: events.objectId, n: count() }).from(events).where(and(eq(events.objectType, "package"), inArray(events.objectId, ids))).groupBy(events.objectId)).map((r) => [r.id, Number(r.n)]));
  const fixed = (p: Pkg) => outside.has(p.id) || boxed.has(p.id);
  /** 都一样时留保留那张单上的（orderIds 第一个） */
  const kept = (p: Pkg) => owners(p.id).includes(orderIds[0]!);
  const legCount = (p: Pkg) => legs.filter((l) => l.packageId === p.id).length;

  const pairs: [away: Pkg, stay: Pkg][] = [];
  const byNo = new Map<string, Pkg[]>();
  for (const p of pkgs) {
    const no = trackingText(p.trackingNo);
    if (no.length >= TRACKING_MIN) byNo.set(no, [...(byNo.get(no) ?? []), p]);
  }
  for (const list of byNo.values()) {
    const ours = list.filter((p) => owners(p.id).length);
    const theirs = list.find((p) => !owners(p.id).length);
    if (theirs && ours.length && !ours.some(kept)) {
      for (const p of ours) if (!fixed(p)) pairs.push([p, theirs]);
      continue;
    }
    if (ours.length < 2) continue;
    const [stay, ...rest] = ours.sort((a, b) => Number(fixed(b)) - Number(fixed(a)) || legCount(b) - legCount(a) || (eventCount.get(b.id) ?? 0) - (eventCount.get(a.id) ?? 0) || Number(kept(b)) - Number(kept(a)) || (a.id < b.id ? -1 : 1));
    for (const p of rest) {
      if (fixed(p)) notes.push(`单号 ${p.trackingNo} 有两个包裹，各自合过箱或还挂着别的单，两个都留着。`);
      else pairs.push([p, stay!]);
    }
  }
  // 一边只写了快递、还没单号，另一边有单号：是同一个包裹还没填单号
  const paired = new Set(pairs.flatMap(([a, b]) => [a.id, b.id]));
  const tracked = (p: Pkg) => Boolean(p.trackingNo?.trim());
  for (const p of pkgs) {
    if (!owners(p.id).length || tracked(p) || fixed(p) || eventCount.get(p.id) || p.stage === "delivered" || p.stage === "cancelled") continue;
    const mine = owners(p.id);
    const twin = pkgs.find((q) => owners(q.id).length && tracked(q) && !paired.has(q.id) && !owners(q.id).some((o) => mine.includes(o)) && (!p.carrier?.trim() || !q.carrier?.trim() || p.carrier.trim().toLowerCase() === q.carrier.trim().toLowerCase()));
    if (!twin) continue;
    paired.add(p.id).add(twin.id);
    pairs.push([p, twin]);
  }

  for (const [away, stay] of pairs) {
    // 几张单共用这个包裹的，各存一份：先恢复哪张都找得回来（放回时已经有了就跳过）
    const logs = [...new Set(owners(away.id).map((id) => logOf([id])))];
    const log = logs[0]!;
    const save = async (key: TableKey, rows: Record<string, unknown>[], to = logs) => {
      if (rows.length) for (const l of to) l.payload[key] = [...(l.payload[key] ?? []), ...packRows(key, rows)];
    };
    await save("packages", [away]);
    const awayLegs = legs.filter((l) => l.packageId === away.id);
    const stayLegs = legs.filter((l) => l.packageId === stay.id);
    await save("packageLegs", awayLegs);
    const legFor = (id: string | null) => {
      const l = awayLegs.find((x) => x.id === id);
      return (l && (stayLegs.find((x) => trackingText(x.trackingNo) === trackingText(l.trackingNo)) ?? stayLegs.find((x) => x.seq === l.seq)))?.id ?? null;
    };

    const known = new Set((await tx.select({ f: events.fingerprint }).from(events).where(and(eq(events.objectType, "package"), eq(events.objectId, stay.id)))).map((r) => r.f).filter(Boolean));
    for (const e of await tx.select().from(events).where(and(eq(events.objectType, "package"), eq(events.objectId, away.id)))) {
      if (e.fingerprint && known.has(e.fingerprint)) {
        await save("events", [e], [log]);
        await tx.delete(events).where(eq(events.id, e.id));
        continue;
      }
      const to = { objectId: stay.id, packageLegId: legFor(e.packageLegId) };
      await tx.update(events).set(to).where(eq(events.id, e.id));
      log.undo.moved.push({ t: "events", id: e.id, own: "objectId", from: { objectId: away.id, packageLegId: e.packageLegId }, to });
    }

    for (const [key, table] of [["packageForwarding", packageForwarding], ["packageInbound", packageInbound]] as const) {
      const [theirs] = await tx.select().from(table).where(eq(table.packageId, away.id));
      if (!theirs) continue;
      await save(key, [theirs]);
      const added = await tx.insert(table).values({ ...theirs, packageId: stay.id } as never).onConflictDoNothing().returning({ id: table.packageId });
      if (added.length) log.undo.added[key === "packageForwarding" ? "forwarding" : "inbound"].push(stay.id);
    }
    for (const r of await tx.update(costEntries).set({ scopeId: stay.id }).where(and(eq(costEntries.scopeType, "package"), eq(costEntries.scopeId, away.id))).returning({ id: costEntries.id })) {
      log.undo.moved.push({ t: "costEntries", id: r.id, own: "scopeId", from: { scopeId: away.id }, to: { scopeId: stay.id } });
    }
    for (const r of await tx.update(tasks).set({ objectId: stay.id }).where(and(eq(tasks.objectType, "package"), eq(tasks.objectId, away.id))).returning({ id: tasks.id })) {
      log.undo.moved.push({ t: "tasks", id: r.id, own: "objectId", from: { objectId: away.id }, to: { objectId: stay.id } });
    }
    for (const r of await tx.update(mediaImages).set({ packageId: stay.id }).where(eq(mediaImages.packageId, away.id)).returning({ id: mediaImages.id })) {
      log.undo.moved.push({ t: "mediaImages", id: r.id, own: "packageId", from: { packageId: away.id }, to: { packageId: stay.id } });
    }
    await tx.update(stockUnits).set({ packageId: stay.id }).where(eq(stockUnits.packageId, away.id));
    await tx.delete(aiExplanations).where(eq(aiExplanations.packageId, away.id));

    // 说的是同一个包裹：缺的补上，走得更远的那个状态是真的
    const further = stay.stage !== "cancelled" && away.stage !== "cancelled" && stageGoesBack(away.stage, stay.stage);
    await tx.update(packages).set({
      carrier: stay.carrier || away.carrier, route: stay.route ?? away.route, expectedDeliveryDate: stay.expectedDeliveryDate ?? away.expectedDeliveryDate,
      latestSummary: (further ? away.latestSummary : null) || stay.latestSummary || away.latestSummary, ...(further ? { stage: away.stage } : {}), updatedAt: now,
    }).where(eq(packages.id, stay.id));
    if (further) await mirrorPackageOntoOpenLeg(tx, stay.id, { stage: away.stage, latestSummary: away.latestSummary ?? undefined });
    gone.set(away.id, stay.id);
  }
  return gone;
}
