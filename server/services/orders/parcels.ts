/**
 * 一单几个包裹（v3.11.0）：运单详情「包裹和商品」那张卡片读的、存的都在这里。
 * 每个包裹的单号、装着哪几件、每件多少钱、订单实付，一个事务里存完：要么全存上，要么都没动。
 *
 * 「哪件在哪个包裹」只存在 order_item_allocations，库存和费用分摊照它算（stock/reconcile.ts）。
 * 只有一个包裹、也没分过的，不写分配：库存本来就知道都在那一个里。
 */
import { createHash } from "node:crypto";
import { and, asc, eq, inArray, isNotNull, ne, sql } from "drizzle-orm";
import { groupMap } from "../../../shared/domain/groupMap.ts";
import { checkParcels, isSplit, looseParcel, looseShares, staysPut, trackingText, type ParcelShare, type ParcelsIn, type ParcelsView, type StayedShare } from "../../../shared/domain/parcels.ts";
import { apartMarks, foldRepeats, nameKey, type BoxShare, type Folded } from "../../../shared/domain/stock.ts";
import type { AppDb } from "../../db/client.ts";
import { auditLogs, orderItemAllocations, orderItems, orderPackages, orders, packageLegs, packages, stockUnits } from "../../db/schema.ts";
import { currentActor } from "../../identity.ts";
import { mirrorPackageOntoOpenLeg, setPackageTracking } from "../packageLegs.ts";
import { savedCarrier } from "../savedNames.ts";
import { enqueueNotionMirrorJob } from "../syncJobs.ts";
import { letGo, markApart, markSplit, withBoxes } from "./boxes.ts";
import { finalPackages, refreshOrderStatus } from "./lifecycle.ts";
import { orderGone, withOrder } from "./lock.ts";
import { CANCELLED } from "./mailCancel.ts";
import { linkPackage } from "./packageOps.ts";
import { patchOrderFields } from "./writes.ts";

type ItemRow = typeof orderItems.$inferSelect & { boxes: BoxShare[]; apart: boolean | null };
type Line = Folded<ItemRow>;
const linesOf = (rows: readonly ItemRow[]): Line[] => foldRepeats(rows);
const rowIds = (l: Line) => [l.id, ...l.repeats];

async function readAll(db: AppDb, orderId: string) {
  const [order] = await db.select().from(orders).where(eq(orders.id, orderId));
  if (!order) return null;
  const rows: ItemRow[] = await withBoxes(db, await db.select().from(orderItems).where(eq(orderItems.orderId, orderId)).orderBy(asc(orderItems.id)));
  const pkgs = (await db.select({ pkg: packages, at: orderPackages.createdAt }).from(orderPackages).innerJoin(packages, eq(orderPackages.packageId, packages.id)).where(eq(orderPackages.orderId, orderId)).orderBy(asc(orderPackages.createdAt), asc(packages.id))).map((r) => r.pkg);
  const legs = pkgs.length ? await db.select({ packageId: packageLegs.packageId, seq: packageLegs.seq, box: packageLegs.consolidationId }).from(packageLegs).where(inArray(packageLegs.packageId, pkgs.map((p) => p.id))) : [];
  const lastLeg = new Map<string, { seq: number; box: string | null }>();
  for (const l of legs) if ((lastLeg.get(l.packageId)?.seq ?? -1) < l.seq) lastLeg.set(l.packageId, l);
  const split = rows.some((r) => r.boxes.length || isSplit(r.raw, orderId));
  // 分过的单，没写进分配、可已经到手（上架、卖出）的件坐在哪
  const units = split
    ? await db.select({ itemId: stockUnits.orderItemId, packageId: stockUnits.packageId, saleState: stockUnits.saleState, receivedAt: stockUnits.receivedAt }).from(stockUnits)
        .where(and(inArray(stockUnits.orderItemId, rows.map((r) => r.id)), isNotNull(stockUnits.packageId), eq(stockUnits.surplus, false)))
    : [];
  const waiting = (await finalPackages(db, pkgs)).filter((p) => p.stage !== "delivered" && p.stage !== "cancelled").length;
  return { order, rows, lines: linesOf(rows), split, units, waiting, pkgs, boxed: new Set([...lastLeg].filter(([, l]) => l.box).map(([id]) => id)) };
}
type All = NonNullable<Awaited<ReturnType<typeof readAll>>>;

/** 这几行商品现在分在哪几个包裹，按卡片上的一样一样归好。 */
function sharesOf(all: Pick<All, "rows" | "lines">, packageId: string): ParcelShare[] {
  const boxes = new Map(all.rows.map((r) => [r.id, r.boxes]));
  return all.lines.flatMap((l) => {
    const quantity = rowIds(l).flatMap((id) => boxes.get(id) ?? []).reduce((n, b) => (b.packageId === packageId ? n + b.quantity : n), 0);
    return quantity ? [{ itemId: l.id, quantity }] : [];
  });
}

/** 物流往前走了不算改过：阶段只看取消没取消 */
const stampOf = (items: ParcelsView["items"], parcels: ParcelsView["parcels"]): string =>
  createHash("sha256")
    .update(JSON.stringify([items.map((i) => [i.id, i.name, i.quantity, i.unitPrice, i.cancelled]).sort(), parcels.map((p) => [p.id, p.trackingNo, p.carrier, p.stage === "cancelled", p.items.map((s) => `${s.itemId} ${s.quantity}`).sort()]).sort()]))
    .digest("base64url")
    .slice(0, 16);

function viewOf(all: All): ParcelsView {
  const items = all.lines.map((l) => ({ id: l.id, name: l.name, quantity: l.quantity, unitPrice: l.unitPrice, cancelled: l.cancelled }));
  const parcels = all.pkgs.map((p) => ({ id: p.id, trackingNo: p.trackingNo?.trim() || null, carrier: p.carrier?.trim() || null, stage: p.stage, boxed: all.boxed.has(p.id), items: sharesOf(all, p.id) }));
  // 没写进分配的，和库存算的一样放（looseParcel）
  const live = parcels.filter((p) => p.stage !== "cancelled");
  const ids = live.map((p) => p.id);
  const put = (packageId: string | null, itemId: string, quantity: number) => {
    const to = live.find((p) => p.id === packageId)?.items;
    const same = to?.find((x) => x.itemId === itemId);
    if (same) same.quantity += quantity;
    else if (quantity > 0) to?.push({ itemId, quantity });
  };
  for (const s of looseShares(items, parcels)) {
    if (!all.split) {
      put(looseParcel({ split: false, live: ids }), s.itemId, s.quantity);
      continue;
    }
    const own = rowIds(all.lines.find((l) => l.id === s.itemId)!);
    const units = groupMap(all.units.filter((u) => own.includes(u.itemId)), (u) => looseParcel({ split: true, live: ids, sat: u.packageId }));
    let left = s.quantity;
    for (const [packageId, list] of units) {
      // 写进分配的先占位子，多出来的才是没写进的
      const seated = live.find((p) => p.id === packageId)?.items.find((x) => x.itemId === s.itemId)?.quantity ?? 0;
      const n = packageId ? Math.min(left, list.filter(staysPut).length, Math.max(0, list.length - seated)) : 0;
      put(packageId, s.itemId, n);
      left -= n;
    }
  }
  return { orderId: all.order.id, rowVersion: all.order.rowVersion, amount: all.order.amount, currency: all.order.currency, items, parcels, waiting: all.waiting, stamp: stampOf(items, parcels) };
}

export async function readParcels(db: AppDb, orderId: string): Promise<{ ok: true; view: ParcelsView } | { ok: false; status: 404; message: string }> {
  const all = await readAll(db, orderId);
  return all ? { ok: true, view: viewOf(all) } : { ok: false, status: 404, message: (await orderGone(db, orderId)).message };
}

/** 对过账以后，哪几件人拿出来了、却还留在原来的包裹里：上架、卖出、验过货的不挪（boxes.ts 的 letGo）。 */
export async function stayedOf(db: AppDb, orderId: string, asked: ReadonlyMap<string, readonly ParcelShare[]>): Promise<StayedShare[]> {
  const all = await readAll(db, orderId);
  if (!all?.split) return [];
  const lineOf = new Map(all.lines.flatMap((l) => rowIds(l).map((id) => [id, l] as const)));
  const more = viewOf(all).parcels.flatMap((p) => p.items.flatMap((s) => {
    const line = lineOf.get(s.itemId)!;
    const wanted = (asked.get(p.id) ?? []).reduce((n, a) => (lineOf.get(a.itemId) === line ? n + a.quantity : n), 0);
    return asked.has(p.id) && s.quantity > wanted ? [{ packageId: p.id, line, n: s.quantity - wanted }] : [];
  }));
  if (!more.length) return [];
  const units = await db.select({ itemId: stockUnits.orderItemId, packageId: stockUnits.packageId, saleState: stockUnits.saleState, checkedAt: stockUnits.checkedAt }).from(stockUnits)
    .where(and(inArray(stockUnits.orderItemId, all.rows.map((r) => r.id)), inArray(stockUnits.packageId, more.map((m) => m.packageId)), eq(stockUnits.surplus, false)));
  return more.flatMap(({ packageId, line, n }) => {
    const here = units.filter((u) => u.packageId === packageId && lineOf.get(u.itemId) === line);
    let left = n;
    return (["sold", "written_off", "listed", "checked"] as const).flatMap((why) => {
      const quantity = Math.min(left, here.filter((u) => (u.saleState === "unlisted" ? u.checkedAt != null && why === "checked" : u.saleState === why)).length);
      left -= quantity;
      return quantity ? [{ packageId, name: line.name, quantity, why }] : [];
    });
  });
}

type Saved = { ok: true; view: ParcelsView; /** 换了、加了单号的包裹：存完去查一次 */ tracked: string[]; added: string[]; /** 重新分过的：人要的每个包裹里几件 */ asked?: ReadonlyMap<string, ParcelShare[]> };
type NotSaved = { ok: false; status: 400 | 404 | 409; message: string };
/** 事务里半路发现不对：抛出去整个退回，不留半截 */
class Stop extends Error {
  readonly status: NotSaved["status"];
  constructor(message: string, status: NotSaved["status"] = 400) {
    super(message);
    this.status = status;
  }
}

export async function saveParcels(db: AppDb, orderId: string, input: unknown): Promise<Saved | NotSaved> {
  try {
    const r = await withOrder(db, orderId, (tx) => save(tx, orderId, input));
    return "status" in r || r.ok ? (r as Saved) : { ok: false, status: r.conflict ? 409 : 404, message: r.message };
  } catch (err) {
    if (err instanceof Stop) return { ok: false, status: err.status, message: err.message };
    throw err;
  }
}

/** 单号、承运商照原样一起发过来的，当没带：合箱里的几个包裹单号本来就一样，不能说它们重复。 */
function onlyNew(raw: unknown, pkgs: All["pkgs"]): ParcelsIn {
  const input = (raw ?? {}) as ParcelsIn;
  if (!Array.isArray(input.parcels)) return input;
  const pkgOf = new Map(pkgs.map((p) => [p.id, p]));
  return {
    ...input,
    parcels: input.parcels.map((p) => {
      const pkg = p?.id ? pkgOf.get(p.id) : undefined;
      if (!pkg) return p;
      const { trackingNo, carrier, ...rest } = p;
      const keepNo = trackingNo !== undefined && !(typeof trackingNo === "string" && trackingText(trackingNo) === trackingText(pkg.trackingNo));
      const keepCarrier = carrier !== undefined && carrier !== (pkg.carrier?.trim() ?? "");
      return { ...rest, ...(keepNo ? { trackingNo } : {}), ...(keepCarrier ? { carrier } : {}) };
    }),
  };
}

/** 改件数。同名并进来的几行一起改，不然还按多的那行算；已经上架、卖出的件数不能再少。 */
async function saveCounts(db: AppDb, { rows, lines }: Pick<All, "rows" | "lines">, counts: NonNullable<ParcelsIn["counts"]>) {
  const done: { name: string; from: number; to: number }[] = [];
  const next = new Map<string, number>();
  for (const c of counts) {
    const line = lines.find((l) => l.id === c.itemId)!;
    if (line.quantity === c.quantity) continue;
    const ids = rowIds(line);
    if (c.quantity < line.quantity) {
      const used = await db.$count(stockUnits, and(inArray(stockUnits.orderItemId, ids), ne(stockUnits.saleState, "unlisted")));
      if (used > c.quantity) throw new Stop(`「${line.name.slice(0, 24)}」已经有 ${used} 件上架、卖出或出库了，件数不能少于 ${used}`);
    }
    for (const id of ids) next.set(id, c.quantity);
    done.push({ name: line.name.slice(0, 40), from: line.quantity, to: c.quantity });
  }
  // 同名的几行是不是分开买的，也看件数：照改之前的算，不能改着改着并成一样、拆成两样
  if (next.size) await markApart(db, apartMarks(rows, (r) => r.boxes, (r) => next.get(r.id) ?? r.quantity));
  for (const [id, quantity] of next) await db.update(orderItems).set({ quantity }).where(eq(orderItems.id, id));
  return done;
}

async function save(db: AppDb, orderId: string, raw: unknown): Promise<Saved> {
  let all = await readAll(db, orderId);
  if (!all) throw new Stop("订单不存在", 404);
  const { order, pkgs } = all;
  // 先看版本：照旧的一份填的，商品、包裹对不上是因为别处改过，不是填错了
  const seen = (raw as ParcelsIn | null)?.expectedVersion;
  const stamp = (raw as ParcelsIn | null)?.expectedStamp;
  if ((seen !== undefined && Number(seen) !== order.rowVersion) || (stamp !== undefined && stamp !== viewOf(all).stamp)) throw new Stop("这一单刚在别处改过，没有保存。关掉重新打开，照新的再改一次", 409);
  const checked = checkParcels(onlyNew(raw, pkgs), all.lines, pkgs, order.currency);
  if (!checked.ok) throw new Stop(checked.message);
  const input = checked.value;

  // 商品没取消、只是包裹都取消了的：这次一起加了新的包裹就是又发了，能补商品
  if (input.newItems && order.status === CANCELLED) {
    if (all.lines.every((l) => l.cancelled)) throw new Stop("这一单已经取消了，不能再加商品");
    if (input.parcels.every((p) => p.id)) throw new Stop("这一单的包裹都取消了。要加商品，先加一个新的包裹，再一起保存");
  }

  // 0. 件数、补登记的商品：先写好再重新读，后面和别的商品一样算
  const counted = await saveCounts(db, all, input.counts ?? []);
  const items: { name: string; quantity: number }[] = [];
  for (const n of input.newItems ?? []) {
    const [row] = await db.insert(orderItems).values({ orderId, name: n.name, quantity: n.quantity, unitPrice: n.unitPrice }).returning({ id: orderItems.id });
    for (const p of input.parcels) for (const s of p.items) if (s.itemId === n.key) s.itemId = row!.id;
    items.push({ name: n.name.slice(0, 40), quantity: n.quantity });
  }
  if (counted.length || items.length) all = (await readAll(db, orderId))!;
  const { rows, lines } = all;

  const lineOf = new Map(lines.map((l) => [l.id, l]));
  const pkgOf = new Map(pkgs.map((p) => [p.id, p]));
  const had = new Map(pkgs.map((p) => [p.id, sharesOf(all, p.id)]));
  const tracked: string[] = [];
  const added: string[] = [];
  /** 只改了没单号的包裹的承运商 */
  let named = false;

  // 1. 单号和承运商；新的包裹建出来
  const shares = new Map<string, ParcelShare[]>(had);
  const used = new Map(pkgs.map((p) => [String(p.trackingNo ?? "").trim().toUpperCase(), p.id] as const).filter(([no]) => no));
  for (const [i, p] of input.parcels.entries()) {
    const pkg = p.id ? pkgOf.get(p.id)! : null;
    const now = String(pkg?.trackingNo ?? "").trim();
    const owner = p.trackingNo ? used.get(p.trackingNo) : undefined;
    // 单号对调的：另一个包裹这次也换掉了，不算撞
    if (owner && owner !== p.id && !input.parcels.some((o) => o.id === owner && o.trackingNo && o.trackingNo !== p.trackingNo)) throw new Stop(`第 ${i + 1} 个包裹的单号，这一单里已经有一个包裹在用`);
    if (!pkg) {
      const made = await linkPackage(db, orderId, { trackingNo: p.trackingNo || undefined, carrier: p.carrier || undefined, stage: p.trackingNo ? "in_transit" : "pending_ship", linkSource: "manual" });
      if (!made) throw new Stop(`第 ${i + 1} 个包裹没建出来，再试一次`);
      // 一次加几个的，建立时间一样，先后就乱了：按填的顺序错开
      await db.update(orderPackages).set({ createdAt: sql`now() + ${added.length} * interval '1 millisecond'` }).where(and(eq(orderPackages.orderId, orderId), eq(orderPackages.packageId, made.id)));
      added.push(made.id);
      if (p.trackingNo) tracked.push(made.id);
      shares.set(made.id, p.items);
      continue;
    }
    shares.set(pkg.id, p.items);
    // 和原来一样的已经去掉了（onlyNew）
    const newNo = p.trackingNo !== undefined;
    const newCarrier = p.carrier !== undefined;
    if (!newNo && !newCarrier) continue;
    if (all.boxed.has(pkg.id)) throw new Stop(`第 ${i + 1} 个包裹在合箱里，单号跟着箱子走。到「我的转运」改箱子的单号`);
    if (newNo && !p.trackingNo) throw new Stop(`第 ${i + 1} 个包裹的单号不能清空，填错了就改成对的`);
    if (!newNo && !now) {
      // 还没有单号的，先记下承运商；运输段跟着写
      const carrier = (await savedCarrier(db, p.carrier)) || null;
      await db.update(packages).set({ carrier, updatedAt: new Date() }).where(eq(packages.id, pkg.id));
      await mirrorPackageOntoOpenLeg(db, pkg.id, { carrier });
      named = true;
      continue;
    }
    const r = await setPackageTracking(db, pkg.id, { trackingNo: p.trackingNo || now, carrier: p.carrier, actor: currentActor() });
    if (!r.ok) throw new Stop(`第 ${i + 1} 个包裹：${r.message}`);
    tracked.push(pkg.id);
  }

  // 2. 哪件在哪个包裹
  const sums = new Map<string, number>();
  for (const [id, list] of shares) if (pkgOf.get(id)?.stage !== "cancelled") for (const s of list) sums.set(s.itemId, (sums.get(s.itemId) ?? 0) + s.quantity);
  for (const [id, n] of sums) if (n > lineOf.get(id)!.quantity && !lineOf.get(id)!.cancelled) throw new Stop(`「${lineOf.get(id)!.name.slice(0, 24)}」一共 ${lineOf.get(id)!.quantity} 件，分到包裹里的有 ${n} 件`);
  const split = shares.size > 1 || all.split;
  const text = (m: ReadonlyMap<string, ParcelShare[]>) => [...m].flatMap(([p, list]) => list.map((s) => `${s.itemId}|${p}|${s.quantity}`)).sort().join();
  // 照打开时看到的原样存回来的，不算重新分：没写过分配的单，只改价格不写。改了件数、以前又分过的，分配跟着写够
  const shown = new Map(viewOf(all).parcels.map((p) => [p.id, p.items]));
  const assigned = split && text(shares) !== text(had) && (added.length > 0 || (counted.length > 0 && rows.some((r) => r.boxes.length)) || text(shares) !== text(shown));
  if (assigned) {
    const nth = new Map([...pkgs.map((p) => p.id), ...added].map((id, i) => [id, i + 1]));
    for (const [packageId, list] of shares) {
      const was = new Map((shown.get(packageId) ?? []).map((s) => [s.itemId, s.quantity]));
      const more = list.filter((s) => s.quantity > (was.get(s.itemId) ?? 0));
      const off = more.find((s) => lineOf.get(s.itemId)!.cancelled);
      if (off) throw new Stop(`「${lineOf.get(off.itemId)!.name.slice(0, 24)}」已经取消了，不能再分到包裹里`);
      if (more.length && pkgOf.get(packageId)?.stage === "cancelled") throw new Stop(`包裹 ${nth.get(packageId)} 已经取消了，「${lineOf.get(more[0]!.itemId)!.name.slice(0, 24)}」不能放进去`);
    }
    const next = new Map<string, BoxShare[]>();
    for (const [packageId, list] of shares) for (const s of list) next.set(s.itemId, [...(next.get(s.itemId) ?? []), { packageId, quantity: s.quantity }]);
    // 同名的几行是不是分开买的，照现在的算：只换包裹，件数不能变
    await markApart(db, apartMarks(rows, (r) => next.get(r.id) ?? []));
    // 卡片上本来在某个包裹里、现在改成「没选包裹」的
    const inBoxes = (list: Iterable<readonly [string, readonly ParcelShare[]]>, itemId: string) => new Map([...list].flatMap(([p, items]) => items.filter((s) => s.itemId === itemId).map((s) => [p, s.quantity] as const)));
    await letGo(db, lines.map((l) => ({ ids: rowIds(l), from: inBoxes(shown, l.id), to: inBoxes(shares, l.id) })));
    await db.delete(orderItemAllocations).where(inArray(orderItemAllocations.orderItemId, rows.map((r) => r.id)));
    const put = [...next].flatMap(([orderItemId, list]) => list.map((b) => ({ orderItemId, packageId: b.packageId, quantity: b.quantity })));
    if (put.length) await db.insert(orderItemAllocations).values(put);
    else await markSplit(db, orderId);
  }

  // 3. 每件多少钱
  const prices: { name: string; from: string | null; to: string | null }[] = [];
  for (const p of input.prices ?? []) {
    const line = lineOf.get(p.itemId)!;
    if ((line.unitPrice == null ? null : Number(line.unitPrice)) === (p.unitPrice == null ? null : Number(p.unitPrice))) continue;
    if (p.unitPrice == null && lines.some((l) => l !== line && !l.cancelled && nameKey(l.name) === nameKey(line.name))) throw new Stop(`「${line.name.slice(0, 24)}」有同名的另一样，价格不能清空，填一个数`);
    await db.update(orderItems).set({ unitPrice: p.unitPrice }).where(eq(orderItems.id, line.priceRow));
    prices.push({ name: line.name.slice(0, 40), from: line.unitPrice, to: p.unitPrice });
  }

  // 4. 订单实付：和「编辑」走同一处，照样锁住、记操作
  const money: { amount?: string | null; currency?: string | null } = {};
  if (input.amount !== undefined && (input.amount == null ? null : Number(input.amount)) !== (order.amount == null ? null : Number(order.amount))) money.amount = input.amount;
  if (input.currency !== undefined && input.currency !== order.currency) money.currency = input.currency;
  if (Object.keys(money).length) {
    const r = await patchOrderFields(db, orderId, { ...money, actor: currentActor() });
    if (!r.ok) throw new Stop(r.message);
  }

  const did = assigned || named || counted.length || items.length || prices.length || tracked.length || added.length;
  if (did) {
    await db.update(orders).set({ rowVersion: sql`${orders.rowVersion} + 1`, updatedAt: new Date() }).where(eq(orders.id, orderId));
    await db.insert(auditLogs).values({
      actor: currentActor(),
      action: "order.parcels",
      objectType: "order",
      objectId: orderId,
      summary: [added.length ? `加了 ${added.length} 个包裹` : "", items.length ? `加了 ${items.length} 样商品` : "", counted.length ? `改了 ${counted.length} 样的件数` : "", assigned ? "重新分了哪件在哪个包裹" : "", prices.length ? `改了 ${prices.length} 样的价格` : "", !added.length && tracked.length ? "改了单号" : "", named ? "写了承运商" : ""].filter(Boolean).join("，"),
      // assigned：人分过包裹，邮件不再动
      diff: { assigned, shares: assigned ? [...shares].map(([packageId, items]) => ({ packageId, items })) : undefined, counts: counted, items, prices, added, tracked },
    });
    // 只改价格的不重算状态：没有包裹的旧单，状态是人写的「已签收」，一算就变成待发货，货也跟着不在手了
    if (assigned || added.length || tracked.length || ((counted.length || items.length) && pkgs.length)) await refreshOrderStatus(db, orderId);
    await enqueueNotionMirrorJob(db, orderId);
  }
  return { ok: true, view: viewOf((await readAll(db, orderId))!), tracked, added, ...(assigned ? { asked: shares } : {}) };
}
