/**
 * v3.7 合并重复的订单：几张单其实是同一单，留一张，别的并进来。一个事务，有一步不行就全部不动。
 *
 * - 商品和件数以 itemsFrom 那张为准；别的单上动过的件（上架、卖出、出库、验货、挂了费用）搬到对应的商品下面，
 *   放不下时：只有一张单有动过的件，就改成以那张为准；几张都有，就不合并，说清是哪几件。
 * - 订单字段：保留的缺什么补什么，两边都有的以保留的为准，手动锁定的不动（mergeFields.ts）。
 * - 包裹、待办、轨迹、图片、标签、分类、费用、来信记录、核实项都改挂到保留的单（mergePackages.ts 管同单号的包裹）。
 * - 取消没取消，跟着商品为准的那张：以没取消的为准时，合掉的单上已取消的包裹不带过来（保留的那张本来已取消，它自己的也不留），不然整单会变成已取消、库存件跟着没了；
 *   它们的费用挂到留下的包裹，没有包裹可挂就不合并。以已取消的为准、没取消的单上却有动过的件时，改成以那张为准。
 * - separateIds：同一个订单买了几样、分开录的，留着不动，和保留的一起记成「不是重复的」。
 * - 被合掉的存进「最近删除」，30 天内恢复时搬走的东西会搬回去（unmerge.ts）。
 */
import { and, eq, inArray, isNotNull, notInArray, or, sql } from "drizzle-orm";
import type { MergeOrdersResult } from "../../../shared/contracts/duplicates.ts";
import { groupMap } from "../../../shared/domain/groupMap.ts";
import { cleanOrderNo } from "../../../shared/domain/orderNo.ts";
import { isSameOrder, sameOrderKey } from "../../../shared/domain/sameOrder.ts";
import { buildMergeKey } from "../../../src/domain/mergeKey.ts";
import type { AppDb } from "../../db/client.ts";
import {
  auditLogs, deletedShipments, events, importBatchItems, mediaImages, notionMirrors, orderCategories, orderItemAllocations, orderItems, orderPackages, orders, orderTags, packages, reviewItems, sourceRecords, stockMoves, stockUnits, tasks,
} from "../../db/schema.ts";
import { currentActor } from "../../identity.ts";
import { fail, type StockFail } from "../actionResult.ts";
import { shanghaiDay } from "../fxRates.ts";
import { ensureStock, stockedAs, withStockPaused } from "../stock/reconcile.ts";
import { enqueueNotionMirrorJob } from "../syncJobs.ts";
import { isUuid, packRows, titleFor, TRASH_MS, type Payload, type TableKey } from "../trash.ts";
import { inTrash, MERGED } from "../trashState.ts";
import { refreshOrderStatus } from "./lifecycle.ts";
import { settleSummary } from "./mailCancel.ts";
import { apartMarks } from "../../../shared/domain/stock.ts";
import { isSplit } from "../../../shared/domain/parcels.ts";
import { markApart, markSplit, withBoxes } from "./boxes.ts";
import { markSeparate, sidesOf } from "./duplicates.ts";
import { isSeparate, sameProduct } from "./mergeDefaults.ts";
import type { MergeDiff } from "./mergedInto.ts";
import { refundTip, unitDoubts } from "./mergeFees.ts";
import { mergeFields } from "./mergeFields.ts";
import { settlePaid } from "./mergeMoney.ts";
import { mergePackages } from "./mergePackages.ts";
import { asCounted, insideOf, matchItems, planUnits, type UnitPlan } from "./mergeUnits.ts";
import { emptyUndo, type MergeUndo, plain, type Plain, stillMerged, swapAll, swapIds } from "./unmerge.ts";
import { type UnitUse, unitsOfItems } from "./usedUnits.ts";
import { asFieldLocks } from "./writes.ts";

const MAX_DROPS = 10;
const CANCELLED = /已取消|cancel/i;
type Order = typeof orders.$inferSelect;
/** 一张被合掉的单：恢复时要放回的行，和搬走了什么。 */
export type MergeLog = { payload: Payload; undo: MergeUndo };

class Refused extends Error {
  readonly result: StockFail;
  constructor(result: StockFail) {
    super(result.message);
    this.result = result;
  }
}
const refuse = (status: number, message: string): never => {
  throw new Refused(fail(status, message));
};

export async function mergeOrders(db: AppDb, body: { keepId?: unknown; dropIds?: unknown; itemsFrom?: unknown; separateIds?: unknown }, now = new Date()): Promise<MergeOrdersResult | StockFail> {
  const keepId = body.keepId;
  const dropIds = [...new Set(Array.isArray(body.dropIds) ? (body.dropIds as unknown[]) : [])];
  const itemsFrom = body.itemsFrom ?? keepId;
  if (!isUuid(keepId) || !dropIds.length || !dropIds.every(isUuid) || dropIds.includes(keepId)) return fail(400, "请选好保留哪张、合掉哪张");
  if (dropIds.length > MAX_DROPS) return fail(400, `一次最多合掉 ${MAX_DROPS} 张`);
  if (itemsFrom !== keepId && !dropIds.includes(itemsFrom as string)) return fail(400, "件数以哪张为准，要在这几张里选");
  const separateIds = [...new Set(Array.isArray(body.separateIds) ? (body.separateIds as unknown[]) : [])];
  if (!separateIds.every(isUuid) || separateIds.some((id) => id === keepId || dropIds.includes(id))) return fail(400, "分开留着的，不能同时又是保留或合掉的那张");
  // 件先对齐，动过的件才找得全
  await ensureStock(db);
  let result: MergeOrdersResult;
  try {
    result = await withStockPaused(db, () => db.transaction((tx) => merge(tx as unknown as AppDb, keepId, dropIds as string[], itemsFrom as string, separateIds as string[], now)));
  } catch (err) {
    if (err instanceof Refused) return err.result;
    throw err;
  }
  // 已经合好了；这里失败只是晚一点对账，下次读库存会再对
  await ensureStock(db).catch((err) => console.error("[合并订单] 合并后对账失败，下次再对", err instanceof Error ? err.message : err));
  return result;
}

async function merge(tx: AppDb, keepId: string, dropIds: string[], itemsFrom: string, separateIds: string[], now: Date): Promise<MergeOrdersResult> {
  const ids = [keepId, ...dropIds];
  const rows = new Map((await tx.select().from(orders).where(inArray(orders.id, ids)).orderBy(orders.id).for("update")).map((o) => [o.id, o]));
  const keep = rows.get(keepId) ?? refuse(409, "要保留的那张单已经不在了，刷新看看。");
  if (dropIds.some((id) => !rows.has(id))) {
    if (await mergedBefore(tx, keepId, dropIds)) return { ok: true, keepId, merged: 0, already: true, filled: [], differs: [], notes: [] };
    refuse(409, "有一张单已经不在了（可能刚合并或删掉了），刷新看看。");
  }
  const drops = dropIds.map((id) => rows.get(id)!);
  const key = sameOrderKey(keep);
  if (!key || drops.some((d) => sameOrderKey(d) !== key)) refuse(409, "这几张单的订单号或平台不一样，不能合并。");

  // 同一个订单号、这次留着不动的单（一个订单买了几样，分开录的）
  const siblings = (await tx.select({ id: orders.id, orderNo: orders.orderNo, platform: orders.platform, accountKey: orders.accountKey }).from(orders).where(and(isNotNull(orders.orderNo), notInArray(orders.id, ids)))).filter((o) => isSameOrder(keep, o)).map((o) => o.id);
  if (separateIds.some((id) => !siblings.includes(id))) refuse(409, "要分开留着的单刚变过，刷新看看。");
  const { sides } = await sidesOf(tx, [...rows.values()]);
  const siblingBoxes = new Set(siblings.length ? (await tx.select({ id: orderPackages.packageId }).from(orderPackages).where(inArray(orderPackages.orderId, siblings))).map((r) => r.id) : []);

  const logs = new Map<string, MergeLog>(dropIds.map((id) => [id, { payload: {}, undo: emptyUndo(keepId, id) }]));
  const save = (log: MergeLog, table: TableKey, list: Record<string, unknown>[]) => {
    if (list.length) log.payload[table] = [...(log.payload[table] ?? []), ...packRows(table, list)];
  };
  const notes: string[] = [];

  // —— 商品和件：先定以哪张为准，不行就趁什么都没改停下 ——
  const items = await tx.select().from(orderItems).where(inArray(orderItems.orderId, ids)).orderBy(orderItems.id);
  const { used, idle } = await unitsOfItems(tx, items.map((i) => i.id));
  const orderOf = new Map(items.map((i) => [i.id, i.orderId]));
  const unitsAt = groupMap([...used.map((u) => u.unit), ...idle], (u) => u.orderItemId);
  // 刚对过账：没标多出来的件都在同一行下面，不用再看卖没卖过
  const boxed = await withBoxes(tx, items);
  const counted = asCounted(boxed, (id) => stockedAs(unitsAt.get(id)));
  let base = itemsFrom;
  if (!items.some((i) => i.orderId === base)) base = [keepId, ...dropIds].find((id) => items.some((i) => i.orderId === id)) ?? keepId;
  const isDead = (id: string) => CANCELLED.test(rows.get(id)!.status);
  const inUse = used.map((u) => orderOf.get(u.unit.orderItemId)!).find((id) => !isDead(id));
  if (isDead(base) && inUse) {
    base = inUse;
    notes.push("商品和件数改成以没取消的那张为准：它有上过架、卖过或另外记过东西的件，照已取消的那张算，这些件就没了。");
  }
  let match = matchItems(counted, base);
  let plan: UnitPlan = planUnits(counted, base, used, idle, match);
  if (plan.stuck.length) {
    const holdersOf = (list: readonly UnitUse[]) => [...new Set(list.map((u) => orderOf.get(u.unit.orderItemId)!))];
    const holders = holdersOf(used);
    /** 只有一张单有动过的件，就照那张；不过已取消的不能顶替没取消的 */
    const alone = (l: string[]) => l.length < 2 && !(l[0] && isDead(l[0]) && !isDead(base));
    if (!alone(holders)) {
      const fits = (left: readonly UnitUse[]) => alone(holdersOf(left)) || !planUnits(counted, base, left, [...idle, ...used.filter((u) => !left.includes(u)).map((u) => u.unit)], match).stuck.length;
      const tip = await refundTip(tx, { keepId, dropIds, dayOf: (id) => shanghaiDay(rows.get(id)!.createdAt), used, orderOf: (u) => orderOf.get(u.unit.orderItemId)!, fits });
      refuse(409, (holders.length > 1 ? stuckMessage(plan, items) : "没有合并：已取消的那张上有上过架、卖过或记过东西的件，另一张单放不下。先把件数或商品名改对，再合并。") + tip);
    }
    base = holders[0]!;
    match = matchItems(counted, base);
    plan = planUnits(counted, base, used, idle, match);
    notes.push(`有 ${used.length} 件上过架、卖过或另外记过东西，只在其中一张单上，商品和件数改成以那张为准。`);
  }
  /** 保留的那张自己换掉的东西，记在这一张的恢复资料里 */
  const anchor = logs.get(base !== keepId ? base : dropIds[0]!)!;
  const logOf = (orderIds: string[]) => logs.get(orderIds.find((id) => logs.has(id)) ?? "") ?? anchor;

  // 件在哪个包裹、到手日期、多出来的件的成本，合并后对账会改掉；恢复时要用，每张都记一份
  const units = [...used.map((u) => u.unit), ...idle.filter((u) => orderOf.get(u.orderItemId) === base)].map((u) => {
    const set: Record<string, Plain> = { packageId: u.packageId, ...(u.receivedAt ? { receivedAt: u.receivedAt.toISOString() } : {}) };
    if (u.surplus) Object.assign(set, { surplus: true, place: u.place, itemCostCny: u.itemCostCny, feesCny: u.feesCny, costCny: u.costCny, costApprox: u.costApprox, feesByCount: u.feesByCount });
    return { id: u.id, o: orderOf.get(u.orderItemId)!, set };
  });
  // 以前合进来的还没拆开的，当时记的才是保留的单自己的
  const [earlier] = await stillMerged(tx, { keepId, dropId: keepId });
  const ownSplit = earlier ? earlier.undo.split : boxed.some((i) => i.orderId === keepId && (i.boxes.length > 0 || isSplit(i.raw, keepId)));
  for (const log of logs.values()) Object.assign(log.undo, { units, keepStatus: keep.status, split: ownSplit, off: items.filter((i) => i.cancelled).map((i) => i.id) });

  // —— 包裹 ——
  const links = await tx.select().from(orderPackages).where(inArray(orderPackages.orderId, ids)).orderBy(orderPackages.createdAt, orderPackages.packageId);
  const apart = dropIds.filter((d) => isSeparate(sides.get(d)!, sides.get(keepId)!));
  const { gone, behind, trashed, guessed } = await mergePackages(tx, { keepId, orderIds: ids, links, siblings: siblingBoxes, apart: new Set(apart), inside: insideOf(counted, match), dead: isDead(keepId) ? (isDead(base) ? "none" : "all") : "dropped", logOf, notes, refuse: (m) => refuse(409, m), now });
  notes.push(...(await unitDoubts(tx, new Map(used.map((u) => [u.unit.id, orderOf.get(u.unit.orderItemId)!])))));
  const stays = (id: string) => gone.get(id) ?? id;
  const stayPut = (l: { orderId: string; packageId: string }) => l.orderId === keepId && !gone.has(l.packageId) && !behind.has(l.packageId);
  const kept = new Set(links.filter(stayPut).map((l) => l.packageId));
  const mine = new Set(kept);
  /** 保留的单自己的包裹，并进了别的包裹的算并进去的那个 */
  const wanted = new Set(links.filter((l) => l.orderId === keepId).map((l) => stays(l.packageId)));
  for (const l of links) {
    if (stayPut(l)) continue;
    const log = logOf([l.orderId]);
    save(log, "orderPackages", [l]);
    if (behind.has(l.packageId)) {
      if (l.orderId === keepId) await tx.delete(orderPackages).where(and(eq(orderPackages.orderId, keepId), eq(orderPackages.packageId, l.packageId)));
      continue;
    }
    const packageId = stays(l.packageId);
    if (siblingBoxes.has(packageId) && !wanted.has(packageId)) continue; // 是留着的另一张单的包裹
    if (!kept.has(packageId)) log.undo.added.packages.push(packageId);
    if (mine.has(packageId)) continue;
    mine.add(packageId);
    await tx.insert(orderPackages).values({ ...l, orderId: keepId, packageId });
  }

  // —— 件、图片、分配、商品行 ——
  for (const m of plan.moves) {
    const { undo } = logOf([orderOf.get(m.unit.orderItemId)!]);
    if (m.replaces) undo.replaced.push(...packRows("stockUnits", await tx.delete(stockUnits).where(eq(stockUnits.id, m.replaces)).returning()));
    const to = { orderItemId: m.itemId, seq: m.seq };
    await tx.update(stockUnits).set({ ...to, rowVersion: m.unit.rowVersion + 1, updatedAt: now }).where(eq(stockUnits.id, m.unit.id));
    undo.moved.push({ t: "stockUnits", id: m.unit.id, own: "orderItemId", from: { orderItemId: m.unit.orderItemId, seq: m.unit.seq }, to });
  }
  await moveImages(tx, keepId, ids, (id) => (orderOf.get(id) === base ? id : (match.get(id) ?? null)), logOf);
  const moved = await moveAllocations(tx, items, counted, base, match, stays, (a) => mine.has(stays(a.packageId)) || (base === keepId && orderOf.get(a.orderItemId) === keepId && !behind.has(a.packageId)), logOf, orderOf, save);

  const losers = items.filter((i) => i.orderId !== base);
  const swapped = new Set(plan.moves.map((m) => m.replaces));
  const left = idle.filter((u) => orderOf.get(u.orderItemId) !== base && !swapped.has(u.id));
  const leftMoves = left.length ? await tx.select().from(stockMoves).where(inArray(stockMoves.stockUnitId, left.map((u) => u.id))) : [];
  for (const orderId of new Set(losers.map((i) => i.orderId))) {
    const log = logOf([orderId]);
    const own = left.filter((u) => orderOf.get(u.orderItemId) === orderId);
    save(log, "orderItems", losers.filter((i) => i.orderId === orderId));
    save(log, "stockUnits", own);
    save(log, "stockMoves", leftMoves.filter((m) => own.some((u) => u.id === m.stockUnitId)));
  }
  // 保留的单在旧版里被永久删除时，商品跟着没了：合掉的这张自己留一份
  if (base !== keepId) save(logs.get(base)!, "orderItems", items.filter((i) => i.orderId === base));
  await fixItems(tx, { items: counted, base, keep, rows, match, logs });
  // 分配换了包裹、跟着包裹没了：分开买的几行先记下来，不然件数会变少。排在 fixItems 后面，恢复时先退
  const was = new Map(boxed.filter((i) => i.orderId === base).map((i) => [i.id, i]));
  const split = [...was.values()].some((i) => i.boxes.length || isSplit(i.raw, base));
  if (moved || split) {
    const after = new Map((await withBoxes(tx, [...was.values()])).map((i) => [i.id, i.boxes]));
    const marks = moved ? apartMarks([...was.values()], (i) => after.get(i.id)!) : new Map<string, boolean>();
    await markApart(tx, marks);
    // 分过，合完一条分配都不剩：记在保留的那张上
    const bare = split && ![...after.values()].some((b) => b.length) ? [...was.values()].filter((i) => !isSplit(i.raw, keepId)).map((i) => i.id) : [];
    if (bare.length) await markSplit(tx, keepId, bare);
    for (const { id, raw } of await tx.select({ id: orderItems.id, raw: orderItems.raw }).from(orderItems).where(inArray(orderItems.id, [...new Set([...marks.keys(), ...bare])]))) {
      anchor.undo.moved.push({ t: "orderItems", id, own: "orderId", from: { orderId: keepId, raw: was.get(id)!.raw as Plain }, to: { orderId: keepId, raw: raw as Plain } });
    }
  }
  if (losers.length) await tx.delete(orderItems).where(inArray(orderItems.id, losers.map((i) => i.id)));

  // —— 只挂在订单上的 ——
  const tagged = new Set((await tx.select({ id: orderTags.tagId }).from(orderTags).where(eq(orderTags.orderId, keepId))).map((r) => r.id));
  const [cat] = await tx.select().from(orderCategories).where(eq(orderCategories.orderId, keepId));
  let sorted = Boolean(cat && (cat.categoryId || cat.source === "manual"));
  const [mirror] = await tx.select().from(notionMirrors).where(eq(notionMirrors.orderId, keepId));
  let page = Boolean(mirror?.notionPageId);
  const known = new Set((await tx.select({ f: events.fingerprint }).from(events).where(and(eq(events.objectType, "order"), eq(events.objectId, keepId)))).map((r) => r.f).filter(Boolean));
  for (const d of dropIds) {
    const log = logs.get(d)!;
    save(log, "orders", [rows.get(d)!]);
    for (const e of await tx.select().from(events).where(and(eq(events.objectType, "order"), eq(events.objectId, d)))) {
      if (e.fingerprint && known.has(e.fingerprint)) {
        save(log, "events", [e]);
        await tx.delete(events).where(eq(events.id, e.id));
        continue;
      }
      if (e.fingerprint) known.add(e.fingerprint);
      await tx.update(events).set({ objectId: keepId }).where(eq(events.id, e.id));
      log.undo.moved.push({ t: "events", id: e.id, own: "objectId", from: { objectId: d }, to: { objectId: keepId } });
    }
    for (const r of await tx.update(tasks).set({ objectId: keepId }).where(and(eq(tasks.objectType, "order"), eq(tasks.objectId, d))).returning({ id: tasks.id })) {
      log.undo.moved.push({ t: "tasks", id: r.id, own: "objectId", from: { objectId: d }, to: { objectId: keepId } });
    }
    for (const r of await tx.update(importBatchItems).set({ targetOrderId: keepId }).where(eq(importBatchItems.targetOrderId, d)).returning({ id: importBatchItems.id })) {
      log.undo.moved.push({ t: "importBatchItems", id: r.id, own: "targetOrderId", from: { targetOrderId: d }, to: { targetOrderId: keepId } });
    }

    const tags = await tx.select().from(orderTags).where(eq(orderTags.orderId, d));
    save(log, "orderTags", tags);
    const fresh = tags.filter((t) => !tagged.has(t.tagId));
    if (fresh.length) await tx.insert(orderTags).values(fresh.map((t) => ({ ...t, orderId: keepId }))).onConflictDoNothing();
    log.undo.added.tags.push(...fresh.map((t) => t.tagId));
    const [theirs] = await tx.select().from(orderCategories).where(eq(orderCategories.orderId, d));
    if (theirs) save(log, "orderCategories", [theirs]);
    if (theirs?.categoryId && !sorted) {
      const set = { categoryId: theirs.categoryId, source: theirs.source, updatedAt: now };
      await tx.insert(orderCategories).values({ orderId: keepId, ...set }).onConflictDoUpdate({ target: orderCategories.orderId, set });
      log.undo.added.category = theirs.categoryId;
      sorted = true;
    }

    // Notion 上已经有一页的，接着用那一页
    const [m] = await tx.select().from(notionMirrors).where(eq(notionMirrors.orderId, d));
    if (m?.notionPageId && !page) {
      await tx.delete(notionMirrors).where(eq(notionMirrors.orderId, keepId));
      await tx.update(notionMirrors).set({ orderId: keepId }).where(eq(notionMirrors.id, m.id));
      log.undo.moved.push({ t: "notionMirrors", id: m.id, own: "orderId", from: { orderId: d }, to: { orderId: keepId } });
      page = true;
    } else if (m) {
      save(log, "notionMirrors", [m]);
      if (m.notionPageId) notes.push("合掉的那张在 Notion 里也有一页，看板不会去删，要自己删掉。");
    }

    const swap = new Map<string, string | null>([[d, keepId]]);
    for (const [away, stay] of [...gone, ...[...trashed].map((id) => [id, null] as const)]) if (links.some((l) => l.packageId === away && logOf([l.orderId]) === log)) swap.set(away, stay);
    for (const i of losers) if (logOf([i.orderId]) === log && match.has(i.id)) swap.set(i.id, match.get(i.id)!);
    await repoint(tx, swap, d, keepId, log.undo, now.getTime() * 1000 + dropIds.indexOf(d));
  }

  // —— 合掉的单先删（合并键要让出来），再改保留的单 ——
  const titles = new Map<string, string>();
  for (const d of dropIds) titles.set(d, items.find((i) => i.orderId === d)?.name.slice(0, 120) || (await titleFor(tx, d))?.title || "没有名字的单");
  await tx.delete(orders).where(inArray(orders.id, dropIds));
  const removed = [...gone.keys(), ...trashed];
  if (removed.length) await tx.delete(packages).where(inArray(packages.id, removed));

  const f = mergeFields(keep, drops, (o) => asFieldLocks(o.fieldLocks), new Set(items.map((i) => i.name.trim())), siblings.length > 0);
  const { paid, lateTop } = await settlePaid(tx, { keep, dropIds, f, notes, shared: siblings.length > 0 });
  const next: Order = { ...keep, ...f.patch };
  if (base !== keepId) {
    const lock = asFieldLocks(rows.get(base)!.fieldLocks).itemName;
    const locks = asFieldLocks(next.fieldLocks);
    if (lock && !locks.itemName) f.patch.fieldLocks = { ...locks, itemName: lock };
  }
  const mergeKey = buildMergeKey(next);
  const taken = mergeKey ? await tx.select({ id: orders.id }).from(orders).where(and(eq(orders.mergeKey, mergeKey), notInArray(orders.id, ids))) : [];
  if (mergeKey && !taken.length && mergeKey !== keep.mergeKey) f.patch.mergeKey = mergeKey;
  for (const [k, to] of Object.entries(f.patch)) {
    const by = dropIds.filter((d) => f.filledBy.get(d)?.includes(k as keyof Order));
    // 单号、合并键、锁不是哪一张补的：先恢复哪张就跟着哪张退
    for (const d of by.length ? by.slice(-1) : dropIds) logs.get(d)!.undo.filled.push({ f: k, from: keep[k as keyof Order], to });
  }
  await tx.update(orders).set({ ...f.patch, rowVersion: keep.rowVersion + 1, updatedAt: now }).where(eq(orders.id, keepId));

  // 更早合进这一单的：这次又动了它带来的东西，要先恢复这次的，才轮得到它
  const undos = [...logs.values()].map((l) => l.undo);
  const touched = [...[...gone].flat(), ...trashed, ...losers.map((i) => i.id), ...undos.flatMap((u) => u.moved.map((m) => m.id))];
  const changed = new Set(undos.flatMap((u) => u.filled.filter((x) => plain(x.from) !== plain(x.to)).map((x) => x.f)));
  const theirTags = new Set([...logs.values()].flatMap((l) => (l.payload.orderTags ?? []).map((t) => t.tagId)));
  for (const e of await stillMerged(tx, { keepId, dropId: keepId })) {
    const text = JSON.stringify(e.payload);
    if (e.undo.dropId !== lateTop && !touched.some((id) => text.includes(id)) && !e.undo.filled.some((x) => changed.has(x.f)) && !e.undo.added.tags.some((id) => theirTags.has(id))) continue;
    e.undo.later = [...e.undo.later, ...dropIds];
    await tx.update(deletedShipments).set({ payload: e.payload as Record<string, unknown[]> }).where(eq(deletedShipments.id, e.id));
  }

  const actor = currentActor();
  const trashIds: string[] = [];
  for (const d of drops) {
    const log = logs.get(d.id)!;
    log.payload.merged = [log.undo];
    const [row] = await tx.insert(deletedShipments).values({
      orderId: d.id, packageId: null, title: titles.get(d.id)!, trackingNo: d.orderNo, platform: d.platform, stageBefore: "重复的，已合并",
      orderDeleted: true, keepBill: false, bill: null, payload: log.payload as Record<string, unknown[]>, state: MERGED, deletedBy: actor, deletedAt: now, purgeAt: new Date(now.getTime() + TRASH_MS),
    }).returning({ id: deletedShipments.id });
    trashIds.push(row!.id);
  }
  const live = (id: string) => counted.filter((i) => i.orderId === id && !i.cancelled).reduce((n, i) => n + i.quantity, 0);
  for (const id of ids) if (id !== base && live(id) !== live(base) && !f.differs.some((x) => x.field === "件数" && x.dropped === `${live(id)} 件`)) f.differs.push({ field: "件数", kept: `${live(base)} 件`, dropped: `${live(id)} 件` });
  // 名字对不上、但两边都只有一样商品，当成同一样的：写明
  for (const i of counted) {
    const to = i.orderId === base || i.cancelled || i.repeatOf ? undefined : items.find((b) => b.id === match.get(i.id));
    if (to && !sameProduct([i.name], [to.name])) f.differs.push({ field: "商品", kept: to.name, dropped: i.name });
  }
  // 为准那张单里对不上的商品：可能真是漏记的，得说一声
  for (const d of apart) notes.push(`合掉的那张是「${sides.get(d)!.products.join("、").slice(0, 60)}」，和留下的「${sides.get(keepId)!.products.join("、").slice(0, 60)}」像是两样东西。真是分开买的，到「最近删除」恢复它。`);
  const lost = counted.filter((i) => i.orderId !== base && !i.cancelled && !i.repeatOf && !match.has(i.id) && !apart.includes(i.orderId) && !(apart.length && i.orderId === keepId) && items.some((b) => b.orderId === base));
  if (lost.length) {
    const others = siblings.length ? (await tx.select({ name: orderItems.name }).from(orderItems).where(inArray(orderItems.orderId, siblings))).map((r) => r.name) : [];
    for (const i of lost) if (!sameProduct([i.name], others)) notes.push(`合掉的那张里有「${i.name.slice(0, 40)}」${i.quantity} 件，留下的单里没有。真买了的话，在订单里补上，或到「最近删除」恢复。`);
  }
  await tx.insert(auditLogs).values({
    actor, action: "order.merge", objectType: "order", objectId: keepId,
    summary: `合并重复订单 ${cleanOrderNo(keep.orderNo)}：${dropIds.length} 张并进这一单，30 天内可在「最近删除」恢复${guessed.map((x) => `。${x}`).join("")}`,
    diff: { ...({ dropIds, trashIds, itemsFrom: base, amount: paid } satisfies MergeDiff), filled: f.filled, differs: f.differs, packages: Object.fromEntries(gone), leftPackages: [...trashed], units: plan.moves.length },
  });
  if (separateIds.length) await markSeparate(tx, [keepId, ...separateIds], cleanOrderNo(keep.orderNo));
  // 并进的包裹还挂着别的单的，那几张的状态也要重算
  const near = gone.size ? (await tx.select({ id: orderPackages.orderId }).from(orderPackages).where(inArray(orderPackages.packageId, [...gone.values()]))).map((r) => r.id) : [];
  // 件数照没取消的那张：状态从头算，不然没有包裹时会当成还是已取消
  if (isDead(keepId) && !isDead(base)) await tx.update(orders).set({ status: "待发货" }).where(eq(orders.id, keepId));
  const said = async () => (await tx.select({ v: orders.latestSummary }).from(orders).where(eq(orders.id, keepId)))[0]!.v;
  const before = await said();
  for (const id of new Set([keepId, ...near])) {
    const status = await refreshOrderStatus(tx, id);
    if (id === keepId) await settleSummary(tx, id, status);
    await enqueueNotionMirrorJob(tx, id);
  }
  // 最新动态写着「已取消」、合完不是了的，跟着改；恢复时退回去
  const after = await said();
  if (after !== before) {
    const log = logs.get(base) ?? logs.get(dropIds.at(-1)!)!;
    log.undo.filled.push({ f: "latestSummary", from: before, to: after });
    await tx.update(deletedShipments).set({ payload: log.payload as Record<string, unknown[]> }).where(eq(deletedShipments.id, trashIds[drops.findIndex((d) => logs.get(d.id) === log)]!));
  }
  // 已取消的单不算库存，动过的件会没了：上面都绕开了，这里再守一道
  const [final] = await tx.select({ status: orders.status }).from(orders).where(eq(orders.id, keepId));
  if (CANCELLED.test(final!.status) && used.some((u) => !CANCELLED.test(rows.get(orderOf.get(u.unit.orderItemId)!)!.status))) refuse(409, "没有合并：合完整单会变成已取消，上过架、卖过或记过东西的件就不算库存了。先把单子的状态改对，再合并。");
  if (CANCELLED.test(final!.status) && ids.some((id) => !isDead(id))) notes.push("商品和件数照的是已取消的那张，合完这一单是已取消。");
  return { ok: true, keepId, merged: dropIds.length, filled: f.filled, differs: f.differs, notes: [...new Set([...notes, ...f.notes])] };
}

/** 点了两次：第二次时这几张已经并进同一张了。 */
async function mergedBefore(tx: AppDb, keepId: string, dropIds: string[]): Promise<boolean> {
  const found = await tx.select({ id: deletedShipments.orderId, payload: deletedShipments.payload }).from(deletedShipments).where(and(inArray(deletedShipments.orderId, dropIds), inTrash));
  return dropIds.every((d) => found.some((r) => r.id === d && (r.payload as Payload | null)?.merged?.[0]?.keepId === keepId));
}

function stuckMessage(plan: UnitPlan, items: readonly { id: string; name: string }[]): string {
  const nameOf = new Map(items.map((i) => [i.id, i.name]));
  const WHY = { no_item: "另一张单里找不到这件商品", no_room: "另一张单的件数不够放" };
  const list = plan.stuck.slice(0, 3).map((s) => `「${(nameOf.get(s.unit.orderItemId) ?? "").slice(0, 24)}」第 ${s.unit.seq} 件（${WHY[s.why]}）`);
  return `没有合并：几张单上都有上过架、卖过或记过东西的件，这几件搬不过去：${list.join("、")}${plan.stuck.length > 3 ? ` 等 ${plan.stuck.length} 件` : ""}。先把件数或商品名改对，再合并。`;
}

/** asCounted 算过的商品行 */
type Counted = typeof orderItems.$inferSelect & { repeatOf: string | null };
type LogOf = (orderIds: string[]) => MergeLog;

/** 图片改挂到保留的单；商品没了的挂在订单上。一处只留一张主图，保留那张单的优先。 */
async function moveImages(tx: AppDb, keepId: string, ids: string[], itemFor: (id: string) => string | null, logOf: LogOf) {
  const list = await tx.select({ id: mediaImages.id, orderId: mediaImages.orderId, orderItemId: mediaImages.orderItemId, kind: mediaImages.kind, isMain: mediaImages.isMain }).from(mediaImages).where(inArray(mediaImages.orderId, ids)).orderBy(mediaImages.createdAt, mediaImages.id);
  list.sort((a, b) => Number(b.orderId === keepId) - Number(a.orderId === keepId));
  const mains = new Set<string>();
  for (const m of list) {
    const to = { orderId: keepId, orderItemId: m.orderItemId ? itemFor(m.orderItemId) : null, isMain: m.isMain };
    if (m.isMain && m.kind === "product") {
      const spot = to.orderItemId ?? "";
      if (mains.has(spot)) to.isMain = false;
      mains.add(spot);
    }
    if (to.orderId === m.orderId && to.orderItemId === m.orderItemId && to.isMain === m.isMain) continue;
    await tx.update(mediaImages).set(to).where(eq(mediaImages.id, m.id));
    logOf([m.orderId]).undo.moved.push({ t: "mediaImages", id: m.id, own: "orderId", from: { orderId: m.orderId, orderItemId: m.orderItemId, isMain: m.isMain }, to });
  }
}

/** 哪个包裹里有几件：为准那张单的照旧，别的单的对到同一件商品上，不超过它的件数。为准那张把这样商品记成几行的，几行合起来算分完没有。返回为准那张自己的分配变没变。 */
async function moveAllocations(
  tx: AppDb, items: readonly (typeof orderItems.$inferSelect)[], counted: readonly Counted[], base: string, match: ReadonlyMap<string, string>, stays: (id: string) => string, /** 包裹还在留下的单上 */ stay: (a: { orderItemId: string; packageId: string }) => boolean,
  logOf: LogOf, orderOf: ReadonlyMap<string, string>, save: (log: MergeLog, table: TableKey, list: Record<string, unknown>[]) => void,
) {
  if (!items.length) return false;
  const before = await tx.select().from(orderItemAllocations).where(inArray(orderItemAllocations.orderItemId, items.map((i) => i.id))).orderBy(orderItemAllocations.orderItemId, orderItemAllocations.packageId);
  const isBase = (a: { orderItemId: string }) => orderOf.get(a.orderItemId) === base;
  const spot = (itemId: string, packageId: string) => `${itemId}|${packageId}`;
  const after = new Map<string, { orderItemId: string; packageId: string; quantity: number; from: string }>();
  const headOf = new Map(counted.map((i) => [i.id, i.repeatOf ?? i.id]));
  const placed = (on: (id: string) => boolean) => [...after.values()].filter((x) => on(x.orderItemId)).reduce((n, x) => n + x.quantity, 0);
  const room = (itemId: string) => Math.min(
    items.find((i) => i.id === itemId)!.quantity - placed((id) => id === itemId),
    counted.find((i) => i.id === itemId)!.quantity - placed((id) => headOf.get(id) === itemId),
  );
  for (const a of [...before].sort((x, y) => Number(isBase(y)) - Number(isBase(x)))) {
    const itemId = isBase(a) ? a.orderItemId : match.get(a.orderItemId);
    if (!itemId) continue;
    const packageId = stays(a.packageId);
    if (!stay(a)) continue;
    const had = after.get(spot(itemId, packageId));
    const quantity = isBase(a) ? a.quantity : Math.min(a.quantity, room(itemId));
    if (quantity <= 0 || (had && !isBase(a))) continue;
    after.set(spot(itemId, packageId), { orderItemId: itemId, packageId, quantity: quantity + (had?.quantity ?? 0), from: orderOf.get(a.orderItemId)! });
  }
  for (const a of before) {
    if (isBase(a) && stay(a) && stays(a.packageId) === a.packageId) continue;
    const log = logOf([orderOf.get(a.orderItemId)!]);
    save(log, "orderItemAllocations", [a]);
    await tx.delete(orderItemAllocations).where(and(eq(orderItemAllocations.orderItemId, a.orderItemId), eq(orderItemAllocations.packageId, a.packageId)));
  }
  for (const { from, ...a } of after.values()) {
    const added = await tx.insert(orderItemAllocations).values(a).onConflictDoNothing().returning({ id: orderItemAllocations.orderItemId });
    if (added.length) logOf([from]).undo.added.allocations.push([a.orderItemId, a.packageId]);
  }
  return before.some((a) => isBase(a) && !(stay(a) && stays(a.packageId) === a.packageId));
}

/** 为准那张单的商品行：挂到保留的单上；缺的标价、SKU 从别的单补；人改过并锁住的商品名留着。 */
async function fixItems(
  tx: AppDb,
  p: { items: readonly Counted[]; base: string; keep: Order; rows: ReadonlyMap<string, Order>; match: ReadonlyMap<string, string>; logs: ReadonlyMap<string, MergeLog> },
) {
  const { items, base, keep } = p;
  const lockedName = base !== keep.id && asFieldLocks(keep.fieldLocks).itemName?.locked ? items.find((i) => i.orderId === keep.id) : undefined;
  const currency = p.rows.get(base)?.currency;
  for (const it of items.filter((i) => i.orderId === base)) {
    const same = items.filter((i) => (i.repeatOf ?? i.id) === (it.repeatOf ?? it.id));
    // 同名的几行里已经有一行记着标价、SKU：别的行再补，就成了分开买的两样
    const twins = !it.repeatOf && !same.some((i) => i !== it && (i.unitPrice != null || i.sku)) ? items.filter((i) => p.match.get(i.id) === it.id) : [];
    const priced = twins.find((t) => t.unitPrice != null && currency && p.rows.get(t.orderId)?.currency === currency);
    const coded = twins.find((t) => t.sku);
    const set = {
      orderId: keep.id,
      name: lockedName && p.match.get(lockedName.id) === (it.repeatOf ?? it.id) ? lockedName.name : it.name,
      unitPrice: it.unitPrice ?? priced?.unitPrice ?? null,
      sku: it.sku ?? coded?.sku ?? null,
    };
    const from = { orderId: it.orderId, name: it.name, unitPrice: it.unitPrice, sku: it.sku };
    if (JSON.stringify(set) === JSON.stringify(from)) continue;
    await tx.update(orderItems).set(set).where(eq(orderItems.id, it.id));
    const own = { t: "orderItems", id: it.id, own: "orderId" } as const;
    const whole = p.logs.get(base);
    if (whole) whole.undo.moved.push({ ...own, from, to: set });
    else {
      // 商品本来就是保留的单的：标价、SKU 从哪张补来的，恢复哪张时退掉
      if (set.unitPrice !== from.unitPrice) p.logs.get(priced!.orderId)?.undo.moved.push({ ...own, from: { orderId: keep.id, unitPrice: null }, to: { orderId: keep.id, unitPrice: set.unitPrice } });
      if (set.sku !== from.sku) p.logs.get(coded!.orderId)?.undo.moved.push({ ...own, from: { orderId: keep.id, sku: null }, to: { orderId: keep.id, sku: set.sku } });
    }
  }
}

/** 只在 JSON 里记着编号的地方：来信处理结果、核实项、更早删掉的包裹。 */
async function repoint(tx: AppDb, swap: ReadonlyMap<string, string | null>, dropId: string, keepId: string, undo: MergeUndo, n: number) {
  const any = [...swap.keys()].join("|");
  undo.swap = [...swap];
  for (const r of await tx.select({ id: sourceRecords.id, v: sourceRecords.processResult }).from(sourceRecords).where(sql`${sourceRecords.processResult}::text ~ ${`${any}|${keepId}`}`)) {
    const at = r.v as { orderId?: unknown; arrivalOrderId?: unknown };
    if (at.orderId === keepId || at.arrivalOrderId === keepId) undo.mails.push(r.id);
    const after = swapIds(r.v, swap);
    if (plain(after) === plain(r.v)) continue;
    await tx.update(sourceRecords).set({ processResult: after }).where(eq(sourceRecords.id, r.id));
    undo.texts.push({ t: "source", col: "processResult", id: r.id, before: r.v, after, n });
  }
  for (const r of await tx.select({ id: reviewItems.id, candidates: reviewItems.candidates, resolution: reviewItems.resolution }).from(reviewItems).where(or(sql`${reviewItems.candidates}::text ~ ${any}`, sql`${reviewItems.resolution}::text ~ ${any}`))) {
    for (const col of ["candidates", "resolution"] as const) {
      const after = swapIds(r[col], swap);
      if (plain(after) === plain(r[col])) continue;
      await tx.update(reviewItems).set({ [col]: after }).where(eq(reviewItems.id, r.id));
      undo.texts.push({ t: "review", col, id: r.id, before: r[col], after, n });
    }
  }
  const alive = new Map([...swap].flatMap(([from, to]) => (to ? [[from, to] as const] : [])));
  // 这一单更早删掉的包裹，以后恢复时要找得到主人。更早并进这一单的不用换：要先恢复这一单（或 later 里的），才轮到它
  for (const r of await tx.select({ id: deletedShipments.id, orderId: deletedShipments.orderId, v: deletedShipments.payload }).from(deletedShipments).where(and(inTrash, sql`coalesce(${deletedShipments.payload}->'merged'->0->>'keepId', '') not in (${dropId}, ${keepId})`, sql`${deletedShipments.payload}::text ~ ${any}`))) {
    const own = r.orderId === dropId;
    const text = JSON.stringify(r.v);
    // 换完会分不清哪个是哪个的不换（两个编号本来都有、两个换成同一个），不然换不回来
    const swapped = [...alive].filter(([from, to]) => text.includes(from) && !text.includes(to)).filter(([, to], i, l) => l.findIndex((x) => x[1] === to) === i);
    if (!own && !swapped.length) continue;
    await tx.update(deletedShipments).set({ orderId: own ? keepId : r.orderId, payload: swapAll(r.v as Record<string, unknown[]>, new Map(swapped)) }).where(eq(deletedShipments.id, r.id));
    undo.trash.push({ id: r.id, own, swap: swapped });
  }
}
