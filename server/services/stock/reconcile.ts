/**
 * v3 库存对账（M14）：按订单、包裹、费用把 stock_units 对齐。
 *
 * 改订单、包裹、分配、费用的地方有四十多处，逐处发通知容易漏；所以不通知，读库存前先对一遍：
 * 这几张表没变过（STOCK_TABLES 的写入计数和北京日期都一样，也没有卖出到了转已实现的时间）就直接返回，
 * 变过就整体核对，只写有变化的件。待办、标签、邮件记录写了不用重对；没变过的表也不重读（stock/rows.ts）。
 *
 * - 一行商品买几件就是几件；邮件重复识别出的同名行不重复算（shared/domain/stock.ts 的 foldRepeats）。
 * - 数量改少、订单取消：没动过的件去掉；已经上架、卖出、出库或卖过的留着，标 surplus 等人处理。
 * - 件数减少时，上架着、卖着的先留，坐在分好的包裹里的其次（到手的不能替没到的去掉），再留单独记过费用的。非去掉不可的，费用转到同一样商品留下的件上；一件都不剩就留着这一件，标 surplus。
 *   货退回商家的那件（写了出库原因的）先去掉：退了一件再把件数改少，留下的是手上那件。
 *   件数又改回来，先没了的后回来，转走的费用回到原来那件上，退回商家的还是退回商家（goneUnits.ts）。
 * - 商家退款冲的是实付。退的那件还算在单子里，就减在那件上；不算了（件数改少去掉了、多出来的），它那份实付已经摊到留下的件上，
 *   退款照同样的比例一起摊，整单的成本总是实付减全部退款。没填实付、按标价算的，那件本来就没算进来，它的退款也不减。
 * - 没写进分配的货在哪个包裹，和「包裹和商品」卡片用同一条规则（shared/domain/parcels.ts 的 looseParcel）。
 *   分过包裹的单，没分到的货不知道在哪，算在途；已经到手、上架、卖出的件原地不动。
 * - 位置、包裹、成本是投影，只在这里写。sale_state 不在这里改。件先占回自己原来的包裹，动过的先占，单独记过费用的其次。
 * - 分不尽的几分钱按固定的先后给：单子建的时间、有没有标价、行编号、第几件。连着对两遍，第二遍什么都不改。
 *   时间只看到毫秒：最近删除里存的就到毫秒，看得更细，一次导入的几单里恢复回来的那张会排到前面。
 * - 到手日期跟着包裹走（arrivals.ts）：没换包裹的不变，换了的照新包裹哪天到的，挪回来的用原来的。
 * - 没选包裹的件跟着整单算到手，后来发现那时没到齐（撤销标完成、撤销确认到齐、恢复删掉的包裹），退回在途（arrivals.ts 的 sweptBack）。
 * - 卖出的件成本变了，写一条 stock_moves，利润读的时候现算，跟着变。
 * - 发货满 N 天没退货的卖出，在这里转已实现。
 */
import { randomUUID } from "node:crypto";
import { and, asc, eq, inArray, isNotNull, isNull, lte, min, or } from "drizzle-orm";
import { centsText, orderUnitCosts, splitFee, toCents } from "../../../shared/domain/costing.ts";
import { costSign } from "../../../shared/domain/costs.ts";
import { looseParcel, staysPut } from "../../../shared/domain/parcels.ts";
import { foldRepeats, nameKey, placeOfStage, slowestPlace, type StockPlace } from "../../../shared/domain/stock.ts";
import type { AppDb } from "../../db/client.ts";
import { keep } from "../../db/keep.ts";
import { consolidationPackages, costEntries, orderItemAllocations, orderItems, orderPackages, saleLines, sales, stockMoves, stockSettings, stockUnits } from "../../db/schema.ts";
import { onlyReads, tablesEpoch } from "../../db/writeEpoch.ts";
import { assignBrands } from "../brands.ts";
import { isRefund } from "../costs.ts";
import { amountToCny, loadFxIndex, orderDay, shanghaiDay } from "../fxRates.ts";
import { arrivalsOf, noteLeaving, noteSwept, sweptBack, type Leaving, type Swept } from "./arrivals.ts";
import { checksOf, homeKey, homesOf, homesOn, movedFrom, moveFees, noteSent, SENT_OUT, sentAway, sentMoves, sentUnit, type FeeStep, type Home, type SentBack, type SentStep } from "./goneUnits.ts";
import { itemRows as readItems, linkRows as readLinks, orderRows as readOrders, packageRows as readPackages, unitRows as readUnits, type StockUnitRow as Unit } from "./rows.ts";

type NewUnit = typeof stockUnits.$inferInsert;
const CHUNK = 500;
const SIGNED = /已签收|已完成/;

/** 对账和认品牌（assignBrands）看的表。多读了一张就要加进来。 */
export const STOCK_TABLES = [
  "orders", "order_items", "order_packages", "order_item_allocations", "packages", "package_legs", "events", "consolidation_packages",
  "cost_entries", "fx_rates", "stock_units", "stock_settings", "sales", "sale_lines", "brands", "product_brands",
] as const;

/**
 * 还看操作记录里挪走时记下的到手日期（arrivals.ts）、随件数改少去掉的件（goneUnits.ts），可是操作记录变了不用重对：
 * 那一条总是和件一起写的，件变了就会重对；别的操作记录写得很勤，都算上就白对了。
 * 回收站、件的流水也一样：删包裹、恢复包裹，包裹那张表总跟着变；上架、卖出、验货，件那张表总跟着变。
 */
const READS = [...STOCK_TABLES, "audit_logs", "deleted_shipments", "stock_moves"] as const;

const done = new WeakMap<object, { epoch: number; day: string; /** 到这时有卖出该转已实现了 */ due: number }>();
const locks = new WeakMap<object, Promise<void>>();

/** 卖出后成本又变了的记录；前后值就是成本，看不到钱的角色不给看。 */
export const COST_MOVE = "成本变动";

export const reconcileStats = { runs: 0, created: 0, changed: 0, removed: 0 };

/** 读写库存之前都先调它；排队执行，同一个库同时只对一次账。不要在事务里调（会等不到数据库）。 */
export function ensureStock(db: AppDb): Promise<void> {
  const run = (locks.get(db) ?? Promise.resolve())
    .catch(() => {})
    .then(async () => {
      const day = shanghaiDay();
      const last = done.get(db);
      if (last && last.epoch === tablesEpoch(db, STOCK_TABLES) && last.day === day && Date.now() < last.due) return;
      // 写过东西就再核对一遍；一直有别人在写时最多三遍，下次读再对
      for (let i = 0; i < 3; i++) {
        const before = tablesEpoch(db, STOCK_TABLES);
        const wrote = await onlyReads(READS, async () => {
          const changed = await reconcileStock(db);
          return (await assignBrands(db)) || changed;
        });
        if (!wrote && before !== null) {
          const due = await nextRealizeAt(db);
          if (tablesEpoch(db, STOCK_TABLES) === before) return void done.set(db, { epoch: before, day, due });
        }
        if (!wrote) return;
      }
    });
  locks.set(db, run);
  return run;
}

/**
 * 包裹要变成「已签收」之前调（人点的、快递查到的）。它还没签收，里面的件却记着到手日期，是上一次签收留下的：点了又撤销，中间没人看过库存，还没清。
 * 先对一遍账清掉，日期才照这一次的。没选包裹、那时跟着整单算到手的也看。没有这种件就不对账，一次点几十个也不慢。
 */
export async function clearOldArrival(db: AppDb, packageId: string): Promise<void> {
  const [old] = await db.select({ id: stockUnits.id }).from(orderPackages)
    .innerJoin(orderItems, eq(orderItems.orderId, orderPackages.orderId))
    .innerJoin(stockUnits, eq(stockUnits.orderItemId, orderItems.id))
    .where(and(eq(orderPackages.packageId, packageId), isNotNull(stockUnits.receivedAt), eq(stockUnits.surplus, false), or(eq(stockUnits.packageId, packageId), isNull(stockUnits.packageId))))
    .limit(1);
  if (old) await ensureStock(db).catch((err) => console.error("[已签收] 点之前对账失败", err instanceof Error ? err.message : err));
}

const expectedSales = and(eq(sales.status, "expected"), eq(sales.source, "manual"), isNotNull(sales.shippedAt));

/** 下一笔卖出什么时候满 N 天转已实现；没有等着的是 Infinity。 */
async function nextRealizeAt(db: AppDb): Promise<number> {
  const [[first], [s]] = await Promise.all([db.select({ at: min(sales.shippedAt) }).from(sales).where(expectedSales), db.select({ days: stockSettings.realizeDays }).from(stockSettings)]);
  return first?.at ? first.at.getTime() + (s?.days ?? 10) * 86_400_000 : Infinity;
}

/** 要整块搬动库存的事（合并订单）排在对账后面做，做的时候不对账：对到一半商品被搬走会写错。里面不要再调 ensureStock。 */
export function withStockPaused<T>(db: AppDb, run: () => Promise<T>): Promise<T> {
  const p = (locks.get(db) ?? Promise.resolve()).catch(() => {}).then(run);
  locks.set(db, p.then(() => {}, () => {}));
  return p;
}

/** 件挂在这一行下面吗，同名的几行挑大的那行（foldRepeats）：有上架、卖出、卖过的件 3，有没动过的 2，只有多出来的 1，没有 0。 */
export function stockedAs(units: readonly { id: string; surplus: boolean; saleState: string }[] | undefined, soldBefore?: ReadonlySet<string>): number {
  const mine = units?.filter((u) => !u.surplus) ?? [];
  if (!mine.length) return units?.length ? 1 : 0;
  return mine.some((u) => u.saleState !== "unlisted" || soldBefore?.has(u.id)) ? 3 : 2;
}

type Row = { id: string; name: string; quantity: number; cancelled: boolean; unitPrice: string | null; sku: string | null };

/**
 * 同名几行以前并成一份、件都挂在一行下面，后来知道是分开买的：有的行件多了、有的行缺，把件分回缺的行。
 * 不然卖出过的件成了多出来的，旁边又新建一件。返回变了的那几行各有哪些件；没有缺的，一件都不动。
 *
 * - 先安排动过的（`weight` 大的），尽量留在原来的包裹里，再尽量不换行。
 * - 两行各有标价、SKU 的是两样商品，不互相挪；取消了的、件数是 0 的行不参加。
 */
function seatApart(items: readonly Row[], folded: ReadonlyMap<string, Row>, unitsOf: ReadonlyMap<string, Unit[]>, weight: (u: Unit) => number, allocOf: ReadonlyMap<string, { packageId: string; quantity: number }[]>): Map<string, Unit[]> {
  const out = new Map<string, Unit[]>();
  const known = (r: Row) => r.unitPrice != null || Boolean(r.sku);
  const byName = new Map<string, Row[]>();
  for (const it of items) if (!it.cancelled && it.quantity > 0) byName.set(nameKey(it.name), [...(byName.get(nameKey(it.name)) ?? []), it]);
  for (const rows of byName.values()) {
    const room = new Map(rows.flatMap((r) => (folded.has(r.id) ? [[r.id, Math.min(999, folded.get(r.id)!.quantity)] as const] : [])));
    const count = (id: string) => unitsOf.get(id)?.length ?? 0;
    if (room.size < 2 || !rows.some((r) => count(r.id) < (room.get(r.id) ?? 0)) || !rows.some((r) => count(r.id) > (room.get(r.id) ?? 0))) continue;
    const boxes = new Map(rows.map((r) => [r.id, (allocOf.get(r.id) ?? []).flatMap((a) => Array.from({ length: a.quantity }, () => a.packageId))]));
    const pool = rows.flatMap((r) => (unitsOf.get(r.id) ?? []).map((unit) => ({ unit, from: r })));
    pool.sort((a, b) => weight(b.unit) - weight(a.unit) || Number(known(b.from)) - Number(known(a.from)) || a.unit.seq - b.unit.seq);
    for (const r of rows) out.set(r.id, []);
    for (const { unit, from } of pool) {
      const inBox = (r: Row) => (unit.packageId ? boxes.get(r.id)!.indexOf(unit.packageId) : -1);
      const score = (r: Row) => (inBox(r) >= 0 ? 2 : 0) + (r === from ? 1 : 0);
      const open = rows.filter((r) => (room.get(r.id) ?? 0) > 0 && (r === from || !(known(r) && known(from))));
      const to = open.length ? open.reduce((a, b) => (score(b) > score(a) ? b : a)) : from;
      if (open.length) room.set(to.id, room.get(to.id)! - 1);
      if (inBox(to) >= 0) boxes.get(to.id)!.splice(inBox(to), 1);
      out.get(to.id)!.push(unit);
    }
  }
  return out;
}

/** 是哪一行第几件；这次新建的件，编号先定下来 */
const spotOf = (u: Unit | NewUnit) => ({ id: (u.id ??= randomUUID()), item: u.orderItemId, seq: u.seq });

/** 件比件数多的时候，哪几件是退回商家了的，什么时候退的，标过验货没有。 */
async function sentBack(db: AppDb, have: readonly Unit[], want: number): Promise<Map<string, SentBack>> {
  const out = have.length > want ? have.filter((u) => u.saleState === "written_off").map((u) => u.id) : [];
  if (!out.length) return new Map();
  const last = new Map((await db.select({ id: stockMoves.stockUnitId, reason: stockMoves.reason, at: stockMoves.at, note: stockMoves.note }).from(stockMoves).where(and(inArray(stockMoves.stockUnitId, out), eq(stockMoves.to, "written_off"))).orderBy(asc(stockMoves.at))).map((m) => [m.id, m]));
  const back = [...last.values()].filter((m) => m.reason === SENT_OUT);
  const checks = await checksOf(db, back.map((m) => m.id));
  return new Map(back.map(({ id, at, note }) => [id, { at: at.toISOString(), note, ...(checks.has(id) ? { check: checks.get(id)! } : {}) }]));
}

/** 整体核对一遍；写过库返回 true。 */
export async function reconcileStock(db: AppDb, now = new Date()): Promise<boolean> {
  reconcileStats.runs++;
  const [orderRows, itemRows, links, allocRows, pkgRows, boxRows, costRows, unitRows, lineRows, settingRows] = await Promise.all([
    readOrders(db),
    readItems(db),
    readLinks(db),
    keep(db, "allocations", ["order_item_allocations"], () => db.select({ itemId: orderItemAllocations.orderItemId, packageId: orderItemAllocations.packageId, quantity: orderItemAllocations.quantity }).from(orderItemAllocations).orderBy(orderItemAllocations.packageId)),
    readPackages(db),
    keep(db, "box_packages", ["consolidation_packages"], () => db.select({ boxId: consolidationPackages.consolidationId, packageId: consolidationPackages.packageId, role: consolidationPackages.role }).from(consolidationPackages).orderBy(consolidationPackages.packageId)),
    keep(db, "cost_entries", ["cost_entries"], () => db.select().from(costEntries)),
    readUnits(db),
    keep(db, "sold_units", ["sale_lines"], () => db.selectDistinct({ unitId: saleLines.stockUnitId }).from(saleLines)),
    db.select().from(stockSettings),
  ]);
  const linkRows = [...links].sort((a, b) => (a.orderId < b.orderId ? -1 : a.orderId > b.orderId ? 1 : a.packageId < b.packageId ? -1 : 1));
  const fx = await loadFxIndex(db);
  const startedAt = settingRows[0]?.startedAt ?? now;
  const stageOf = new Map(pkgRows.map((p) => [p.id, p.stage]));
  const soldBefore = new Set(lineRows.map((r) => r.unitId));
  const group = <T, K>(rows: readonly T[], key: (r: T) => K) => {
    const m = new Map<K, T[]>();
    for (const r of rows) (m.get(key(r)) ?? m.set(key(r), []).get(key(r))!).push(r);
    return m;
  };
  const itemsOf = group(itemRows, (r) => r.orderId);
  const pkgsOf = group(linkRows, (r) => r.orderId);
  const allocOf = group(allocRows, (r) => r.itemId);
  const unitsOf = group(unitRows, (r) => r.orderItemId);
  for (const list of unitsOf.values()) list.sort((a, b) => a.seq - b.seq);
  /** 单独记在一件上的费用 */
  const feesOn = group(costRows.filter((c) => c.scopeType === "unit"), (c) => c.scopeId);

  const create: NewUnit[] = [];
  const remove: string[] = [];
  const patches = new Map<string, Partial<Unit>>();
  const moves: (typeof stockMoves.$inferInsert)[] = [];
  /** 这次对账后还在的件，按订单 / 包裹找，用来摊费用 */
  type Live = { /** 固定的先后：费用的零头照它给，见 items 的排法 */ n: number; unit: Unit | null; draft: NewUnit | null; /** 换到这一行下面 */ at?: { orderItemId: string; seq: number }; orderId: string; packageId: string | null; item: number | null; approx: boolean; fees: number; byCount: boolean; surplus: boolean; place: StockPlace };
  const live: Live[] = [];
  /** 单独记在一件上的费用要换到哪一件（按费用编号找）：那件去掉了，或者件数改回来了 */
  const feeTo = new Map<string, FeeStep & { on: Live }>();
  /** 退回商家的件，这次不算了、又算进来了的 */
  const sent: SentStep[] = [];
  /** 填了实付的单 */
  const paidOrders = new Set<string>();

  const orderOf = new Map(itemRows.map((it) => [it.id, it.orderId]));
  /** 转走过的费用，按订单 */
  const farOf = group((feesOn.size ? unitRows : []).flatMap((u) => (feesOn.get(u.id) ?? []).filter((c) => movedFrom(c.note).length).map((cost) => ({ id: cost.id, note: cost.note, item: u.orderItemId, order: orderOf.get(u.orderItemId)!, cost, u }))), (f) => f.order);

  // 没选包裹、算到手了的件，它的单又没到齐了：看看要不要退回在途
  const loose = unitRows.filter((u) => !u.packageId && u.receivedAt && u.place === "inhand" && !u.surplus);
  const looseOrders = new Set(loose.map((u) => orderOf.get(u.orderItemId)));
  const open = new Map(orderRows.filter((o) => looseOrders.has(o.id) && !SIGNED.test(o.status)).map((o) => [o.id, (pkgsOf.get(o.id) ?? []).map((l) => l.packageId).filter((id) => !["delivered", "cancelled"].includes(stageOf.get(id) ?? ""))] as const));
  const back = await sweptBack(db, open, loose.filter((u) => open.has(orderOf.get(u.orderItemId)!)));
  /** 分过包裹的单 */
  const splits = new Set<string>();

  for (const o of orderRows) {
    // 有标价的行在前，再按行编号。分不尽的几分钱照这个先后给，不看哪行有没有件：看了，建完件再对一遍，零头又换人
    const rank = (it: (typeof itemRows)[number]) => Number(it.unitPrice != null || Boolean(it.sku));
    const items = (itemsOf.get(o.id) ?? []).sort((a, b) => rank(b) - rank(a) || (a.id < b.id ? -1 : 1));
    if (!items.length) continue;
    const orderCancelled = /已取消|cancel/i.test(o.status);
    const day = orderDay(o);
    const folded = new Map(orderCancelled ? [] : foldRepeats(items.map((it) => ({ ...it, boxes: allocOf.get(it.id) ?? [] })), (id) => stockedAs(unitsOf.get(id), soldBefore)).map((l) => [l.id, l]));
    const wanted = new Map(items.map((it) => {
      const l = folded.get(it.id);
      return [it.id, l && !l.cancelled ? Math.min(999, Math.max(0, l.quantity)) : 0];
    }));
    const lines = items.filter((it) => wanted.get(it.id)).map((it) => {
      const price = folded.get(it.id)!.unitPrice ?? folded.get(it.id)!.lent;
      return { id: it.id, quantity: wanted.get(it.id)!, unitPrice: price == null ? null : Number(price) };
    });
    const cnyOf = (amount: string | number | null) => toCents(amountToCny(fx, amount, o.currency, day, o.fxRate)?.cny);
    const paid = o.amount == null || o.amount === "" ? null : cnyOf(o.amount);
    // 有金额但没有汇率：不知道，不能退回去用标价凑
    const noRate = o.amount != null && o.amount !== "" && paid == null;
    if (paid != null || noRate) paidOrders.add(o.id);
    const costs = orderUnitCosts(lines, paid, (l) => (noRate || l.unitPrice == null ? null : cnyOf(l.unitPrice)));
    // 没有总额、标价又是借同名那行的：标「约」
    const approxOf = (id: string) => o.createdAt < startedAt || (paid == null && !noRate && folded.get(id)?.lent != null);
    const linked = (pkgsOf.get(o.id) ?? []).map((l) => l.packageId).filter((id) => stageOf.get(id) !== "cancelled");
    // 分过包裹的单，没分到的货不知道在哪：不看剩下的包裹到没到，除非人确认过这一单到齐了
    const split = items.some((it) => it.split || allocOf.has(it.id));
    const loosePlace: StockPlace = (split ? null : slowestPlace(linked.map((id) => placeOfStage(stageOf.get(id))))) ?? (SIGNED.test(o.status) ? "inhand" : "transit");
    if (split) splits.add(o.id);

    const touched = (u: Unit) => u.saleState !== "unlisted" || soldBefore.has(u.id);
    /** 换包裹、换行时先顾谁不动 */
    const firm = (u: Unit | null) => (u ? (touched(u) ? 2 : 0) + (feesOn.has(u.id) ? 1 : 0) : 0);
    /** 退回商家了也不能去掉的：销售记录还指着它，或者本来就标着多出来的 */
    const stuck = (u: Unit) => touched(u) && (soldBefore.has(u.id) || u.surplus);
    const spare = (u: Unit): Live => ({ n: live.length, unit: u, draft: null, orderId: o.id, packageId: u.packageId, item: toCents(u.itemCostCny), approx: u.costApprox, fees: 0, byCount: false, surplus: true, place: u.place as StockPlace });
    /** 留下的件，按商品行 */
    const staying = new Map<string, Live[]>();
    const leaving: { u: Unit; of: number }[] = [];
    /** 转走过的费用原来记在哪几件上，件数多起来时才去查；came：这次回来了的那几件 */
    const far = farOf.get(o.id) ?? [];
    let homes: Map<string, Home[]> | undefined;
    const came = new Map<string, Live>();
    const seated = seatApart(items, folded, unitsOf, firm, allocOf);
    for (const it of items) {
      const own = unitsOf.get(it.id) ?? [];
      const all = seated.get(it.id) ?? own;
      const want = wanted.get(it.id)!;
      // 件数多起来了：去掉过的那几件，要等件数回到它没了之前那么多才回来
      const up = want > all.filter((u) => !u.surplus).length;
      if (up && far.length) homes ??= await homesOf(db, far);
      const waits = up ? homesOn(it.id, [...[...(homes?.values() ?? [])].flat(), ...(all.length ? await sentAway(db, it.id) : [])]) : [];
      const later = (u: Unit) => u.surplus && waits.some((h) => h.unit === u.id && h.of > want);
      for (const u of all) if (later(u)) live.push(spare(u));
      const have = all.filter((u) => !later(u));
      // 分配表说每个包裹里有几件。同名的几行，分配记在哪行都算
      const boxes = [it.id, ...(folded.get(it.id)?.repeats ?? [])].flatMap((id) => allocOf.get(id) ?? []).filter((a) => stageOf.has(a.packageId) && stageOf.get(a.packageId) !== "cancelled").flatMap((a) => Array.from({ length: a.quantity }, () => a.packageId));
      // 先留现在上架着、卖着、出了库的，再留卖过又取消的，再留坐在分好的包裹里的（到手的不能替没到的去掉），再留单独记过费用的，再留序号小的；多出来又动过的标 surplus。都动过的只按序号，免得记一笔费用就换了哪件算多出来的
      const gone = want ? await sentBack(db, have, want) : new Map<string, SentBack>();
      const rank = (u: Unit) => (gone.has(u.id) ? -1 : u.saleState !== "unlisted" ? 5 : touched(u) ? 4 : (u.packageId && boxes.includes(u.packageId) ? 2 : 0) + (feesOn.has(u.id) ? 1 : 0));
      const keep = [...have].sort((a, b) => rank(b) - rank(a) || a.seq - b.seq);
      const kept = keep.slice(0, want);
      for (const [i, u] of keep.entries()) {
        if (i < want) continue;
        const of = keep.slice(0, i).filter((x) => !x.surplus).length + 1;
        if (gone.has(u.id) && !u.surplus) sent.push({ name: it.name, unit: spotOf(u), of, sentBack: gone.get(u.id)! });
        if (touched(u) && !gone.has(u.id)) live.push(spare(u));
        // 件留着，退的钱已经转走了的
        else if (gone.has(u.id) && stuck(u) && !feesOn.has(u.id)) live.push(spare(u));
        else if (feesOn.has(u.id)) leaving.push({ u, of });
        else remove.push(u.id);
      }
      const used = new Set(own.map((u) => u.seq));
      const due = waits.filter((h) => h.of <= want && !used.has(h.seq)).slice(0, want - kept.length);
      for (const h of waits) used.add(h.seq);
      let seq = 0;
      const nextSeq = () => {
        do seq++;
        while (used.has(seq));
        used.add(seq);
        return seq;
      };
      const slots = [...kept.sort((a, b) => a.seq - b.seq), ...Array.from({ length: want - kept.length }, () => null)]
        .map((u, i): { u: Unit | null; seq: number; fresh?: boolean; home?: Home } => {
          if (u?.orderItemId === it.id) return { u, seq: u.seq };
          const home = u ? undefined : due[i - kept.length];
          return { u, seq: home?.seq ?? nextSeq(), fresh: true, ...(home ? { home } : {}) };
        })
        .sort((a, b) => a.seq - b.seq);
      // 按顺序装进分好的包裹；没分配的见 looseParcel
      // 已经定在某个包裹里的件先占回原来的包裹，动过的先占，再是单独记过费用的；剩下的位子再按序号补
      const seats = new Map<Unit, string>();
      for (const { u } of [...slots].sort((a, b) => firm(b.u) - firm(a.u))) {
        const i = u?.packageId ? boxes.indexOf(u.packageId) : -1;
        if (u && i >= 0) seats.set(u, boxes.splice(i, 1)[0]!);
      }
      // 空位子先给原来在别的包裹里、这回没位子了的：给了没有包裹的那件，它到过手就会留在原处，那个包裹多出一件
      for (const { u } of slots) if (u?.packageId && linked.includes(u.packageId) && !seats.has(u) && boxes.length) seats.set(u, boxes.shift()!);
      slots.forEach(({ u, seq, fresh, home }, i) => {
        const packageId = (u && seats.get(u)) ?? boxes.shift() ?? looseParcel({ split, live: linked, sat: u && staysPut(u) ? u.packageId : null });
        // 到过手的，包裹删掉了也还在手上
        const place = packageId ? placeOfStage(stageOf.get(packageId)) : split && u?.receivedAt && !back.has(u.id) ? "inhand" : loosePlace;
        const item = costs.get(it.id)?.[i] ?? null;
        let draft: NewUnit | null = null;
        const at: Live["at"] = fresh ? { orderItemId: it.id, seq } : undefined;
        if (at && !u) create.push((draft = { ...at, ...(home?.sentBack ? sentUnit(home.sentBack) : {}) }));
        const one: Live = { n: live.length, unit: u, draft, at, orderId: o.id, packageId, item, approx: approxOf(it.id), fees: 0, byCount: false, surplus: false, place };
        live.push(one);
        const was = home ?? (u?.surplus ? (waits.find((h) => h.unit === u.id) ?? { unit: u.id, item: it.id, seq, of: want }) : undefined);
        if (was) came.set(homeKey(was), one);
        if (was?.sentBack) sent.push({ name: it.name, unit: spotOf(u ?? draft!), sentBack: was.sentBack });
        if (draft && was?.sentBack) moves.push(...sentMoves(spotOf(draft).id, was.sentBack));
        staying.set(it.id, [...(staying.get(it.id) ?? []), one]);
      });
    }
    for (const { u, of } of leaving) {
      const head = [...folded.values()].find((l) => l.id === u.orderItemId || l.repeats.includes(u.orderItemId));
      const list = staying.get(head?.id ?? "") ?? [];
      // 有没动过的就给它，不去改卖出那件的利润
      const to = list.find((l) => !l.unit || !touched(l.unit)) ?? list[0];
      if (!head || !to) {
        live.push(spare(u));
        continue;
      }
      for (const c of feesOn.get(u.id)!) feeTo.set(c.id, { cost: c, name: head.name, from: spotOf(u), to: spotOf(to.unit ?? to.draft!), on: to, of });
      if (stuck(u)) live.push(spare(u));
      else remove.push(u.id);
    }
    // 件数改回来了：转走过的费用回到原来那件上
    for (const { cost, u } of homes && came.size ? far : []) {
      const was = homes!.get(cost.id)!.map((h) => came.get(homeKey(h)));
      const on = was.find(Boolean);
      if (!on) continue;
      const to = spotOf(on.unit ?? on.draft!);
      feeTo.set(cost.id, { cost, name: items.find((it) => it.id === to.item)!.name, from: spotOf(u), to, on, left: was.indexOf(on) });
    }
  }

  // 后来发生的费用：包裹上的分给包裹里的件，箱子上的分给箱里所有包裹的件
  const byPkg = group(live.filter((l) => l.packageId && !l.surplus), (l) => l.packageId!);
  const byOrder = group(live.filter((l) => !l.surplus), (l) => l.orderId);
  const byUnit = new Map(live.flatMap((l) => (l.unit ? [[l.unit.id, l] as const] : [])));
  /** 记在一件上的费用算到哪几件头上。退款冲的是实付：那件不算在单子里了，跟着它那份实付一起摊给留下的件 */
  const unitTargets = (c: (typeof costRows)[number]): Live[] => {
    const to = feeTo.get(c.id);
    const on = to?.on ?? byUnit.get(c.scopeId);
    if (!on) return [];
    const gone = on.surplus || (to ? ("left" in to ? to.left : 1) : movedFrom(c.note).length) > 0;
    if (!gone || !isRefund(c)) return [on];
    return paidOrders.has(on.orderId) ? (byOrder.get(on.orderId) ?? []) : [];
  };
  const ordersOfPkg = group(linkRows, (r) => r.packageId);
  const inPackage = (id: string): Live[] => byPkg.get(id) ?? (ordersOfPkg.get(id) ?? []).flatMap((l) => (byOrder.get(l.orderId) ?? []).filter((x) => x.packageId == null));
  /** 记在包裹上的：包裹取消了，按这几张单剩下的货分，不看选了哪个包裹；提示照同一条写（shared/domain/parcels.ts 的 feeGoesTo）。整箱的不这样分，箱里还有别人的货 */
  const paidOn = (id: string): Live[] => (stageOf.get(id) === "cancelled" ? (ordersOfPkg.get(id) ?? []).flatMap((l) => byOrder.get(l.orderId) ?? []) : inPackage(id));
  const pkgsOfBox = group(boxRows.filter((b) => b.role === "inbound"), (b) => b.boxId);
  for (const c of costRows) {
    const targets =
      c.scopeType === "unit" ? unitTargets(c)
      : [...new Set(c.scopeType === "package" ? paidOn(c.scopeId) : (pkgsOfBox.get(c.scopeId) ?? []).flatMap((b) => inPackage(b.packageId)))].sort((a, b) => a.n - b.n);
    if (!targets.length) continue;
    const cents = toCents(amountToCny(fx, c.amount, c.currency, shanghaiDay(c.paidAt), c.fxRate)?.cny);
    if (cents == null) {
      // 那天没有汇率：先不加进成本，标「约」
      for (const t of targets) t.approx = true;
      continue;
    }
    const { shares, byCount } = splitFee(cents * costSign(c.kind), targets.map((t) => t.item));
    targets.forEach((t, i) => {
      t.fees += shares[i]!;
      if (byCount && targets.length > 1) t.byCount = true;
    });
  }

  // 到手时间：在同一个包裹里没动的不变；刚到手的、换了包裹的，照现在这个包裹哪天到的（arrivals.ts）
  const stayed = (l: Live) => Boolean(l.unit?.receivedAt) && l.unit!.packageId === l.packageId;
  const arrived = live.filter((l) => l.place === "inhand" && l.packageId && !l.surplus && !stayed(l)).map((l) => l.packageId!);
  const seated = arrived.length ? group(unitRows.filter((u) => u.packageId && u.receivedAt && !u.surplus && u.place === "inhand"), (u) => u.packageId!) : new Map<string, Unit[]>();
  const arrivalOf = await arrivalsOf(db, arrived, new Map([...seated].map(([id, list]) => [id, list.map((u) => u.receivedAt!)])));
  const arrivedAt = ({ unit, packageId, ...l }: Live): Date | null => {
    if (l.place !== "inhand") return null;
    const was = unit?.receivedAt ?? null;
    if (!packageId || (was && unit!.packageId === packageId)) return was ?? now;
    const { day, touched } = arrivalOf(packageId, unit?.id);
    if (day) return day;
    // 包裹没有记录：原来不知道在哪个包裹的、原来那个包裹并掉删掉了的，日期照旧；从别的包裹来的不带着走
    if (was && !(unit!.packageId && stageOf.has(unit!.packageId))) return was;
    return touched && touched < now ? touched : now;
  };

  /** 离开了签收了的包裹：原来的到手日期记下来，挪回去还用它 */
  const left: Leaving[] = [];
  const leftBox = (u: Unit) => void (u.packageId && u.receivedAt && stageOf.get(u.packageId) === "delivered" && left.push({ unitId: u.id, packageId: u.packageId, receivedAt: u.receivedAt }));
  const swept: Swept[] = [];
  const removing = new Set(remove);
  if (removing.size) for (const u of unitRows) if (removing.has(u.id)) leftBox(u);

  for (const l of live) {
    const cost = l.item == null ? null : l.item + l.fees;
    // 多出来的件订单已经不认它了：包裹、成本保持原样
    const next: Partial<Unit> = l.surplus ? { surplus: true } : {
      packageId: l.packageId, place: l.place, itemCostCny: centsText(l.item), feesCny: centsText(l.fees)!, costCny: centsText(cost),
      costApprox: l.approx, feesByCount: l.byCount, surplus: false, ...l.at,
      receivedAt: arrivedAt(l),
    };
    if (l.place === "inhand" && !l.packageId && !l.surplus && !l.unit?.receivedAt && splits.has(l.orderId)) swept.push({ unitId: l.unit?.id ?? (l.draft!.id ??= randomUUID()), orderId: l.orderId, receivedAt: next.receivedAt! });
    if (l.draft) {
      Object.assign(l.draft, next);
      continue;
    }
    const u = l.unit!;
    const diff: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(next)) {
      const old = u[k as keyof Unit];
      const a = old instanceof Date ? old.getTime() : old;
      const b = v instanceof Date ? v.getTime() : v;
      if (a !== b) diff[k] = v;
    }
    if (!Object.keys(diff).length) continue;
    patches.set(u.id, diff as Partial<Unit>);
    if ("packageId" in diff) leftBox(u);
    if (diff.place) moves.push({ stockUnitId: u.id, from: u.place, to: l.place, reason: l.place === "inhand" ? "签收入库" : "物流更新", actor: "system", at: now });
    if (diff.costCny !== undefined && u.saleState === "sold") moves.push({ stockUnitId: u.id, from: u.costCny ?? "未填", to: centsText(cost) ?? "未填", reason: COST_MOVE, actor: "system", at: now });
  }

  const realizeBefore = new Date(now.getTime() - (settingRows[0]?.realizeDays ?? 10) * 86_400_000);
  const due = await db.select({ id: sales.id }).from(sales).where(and(expectedSales, lte(sales.shippedAt, realizeBefore)));

  if (!create.length && !remove.length && !patches.size && !due.length && !feeTo.size) return false;
  await db.transaction(async (tx) => {
    for (let i = 0; i < remove.length; i += CHUNK) await tx.delete(stockUnits).where(inArray(stockUnits.id, remove.slice(i, i + CHUNK)));
    for (let i = 0; i < create.length; i += CHUNK) await tx.insert(stockUnits).values(create.slice(i, i + CHUNK)).onConflictDoNothing();
    await moveFees(tx as unknown as AppDb, [...feeTo.values()]);
    await noteSent(tx as unknown as AppDb, sent);
    for (const [id, p] of patches) await tx.update(stockUnits).set({ ...p, updatedAt: now }).where(eq(stockUnits.id, id));
    await noteLeaving(tx, left);
    await noteSwept(tx, swept);
    for (let i = 0; i < moves.length; i += CHUNK) await tx.insert(stockMoves).values(moves.slice(i, i + CHUNK));
    if (due.length) await tx.update(sales).set({ status: "realized", realizedAt: now, updatedAt: now }).where(inArray(sales.id, due.map((d) => d.id)));
  });
  reconcileStats.created += create.length;
  reconcileStats.changed += patches.size;
  reconcileStats.removed += remove.length;
  return true;
}
