/**
 * v3 库存总表的读（M14）：一次把所有件拼成 StockUnitView，用到的表（VIEW_TABLES）和北京日期没变就一直用这份；
 * 筛选、分页、首页三个数、待处理、汇总都从这一份里算，数字不会各说各话。
 * 这里返回的都带成本和利润，出接口前由路由过 projectForRole。
 */
import { and, asc, desc, eq, gt, gte, inArray, min, sql } from "drizzle-orm";
import type {
  OrderCosts,
  ArrivalDate, BoardToday, Capital, CostLine, GroupProfit, MonthProfit, SalesPage, SalesSummary, SaleView, StockPackage, StockPage, StockQuery, StockUnitDetail, StockUnitView, TodoGroup, TodoItem, UnitCost,
} from "../../../shared/contracts/stock.ts";
import { unsoldDaysFor } from "../../../shared/domain/brand.ts";
import { centsText, saleProfit, splitCents, toCents, type SaleStatus } from "../../../shared/domain/costing.ts";
import { costLabel } from "../../../shared/domain/costs.ts";
import { overdueDays } from "../../../shared/domain/arrival.ts";
import { carrierKey, nameLabels, platformKey, realCarrier } from "../../../shared/domain/names.ts";
import { FUTURE_GRACE_MS, staleHours, staleText } from "../../../shared/domain/packageLight.ts";
import { refundNote } from "../../../shared/domain/refund.ts";
import { dayDiff, holdsMoney, nameKey, STOCK_STATUS_LABEL, stockStatus, type SaleState, type StockPlace, type StockStatus, type TodoKind } from "../../../shared/domain/stock.ts";
import type { AppDb } from "../../db/client.ts";
import { keep } from "../../db/keep.ts";
import {
  aiSummaries, brands, categories, events, consolidationPackages, costEntries, listings, mediaImages, orderCategories, orderPackages, orders, packages, saleLines, sales, salesChannels, stockMoves, stockSettings,
} from "../../db/schema.ts";
import { actorName } from "../../identity.ts";
import { isRefund } from "../costs.ts";
import { trackTimesByPackageIds } from "../lastTrack.ts";
import { asFieldLocks } from "../orders/writes.ts";
import { transitStats } from "../eta.ts";
import { FORWARDING_TABLES, forwarderName, listPackageForwarding } from "../forwarding.ts";
import { amountToCny, loadFxIndex, orderDay, shanghaiDay } from "../fxRates.ts";
import { inboundDays } from "../inboundDay.ts";
import { needsTodos } from "../mailIngest/needsAction.ts";
import { listPackageRoutes } from "../packageRoute.ts";
import { movedFrom } from "./goneUnits.ts";
import { ensureStock } from "./reconcile.ts";
import { itemRows, linkRows, orderRows, packageRows, unitRows } from "./rows.ts";

export type SaleRow = typeof sales.$inferSelect & { channelName: string | null; unitIds: string[] };
export type StockData = {
  day: string;
  facets: StockPage["facets"];
  units: StockUnitView[];
  byId: Map<string, StockUnitView>;
  sales: SaleRow[];
  unsoldDays: number;
};

const ROUTE_TABLES = [...FORWARDING_TABLES, "package_inbound"];
const TRACK_TABLES = ["packages", "package_legs", "events"];
const INBOUND_TABLES = ["packages", "package_inbound", "events"];
/** 拼件看的表。多读了一张就要加进来。 */
export const VIEW_TABLES = [
  ...new Set([
    ...ROUTE_TABLES, ...TRACK_TABLES, ...INBOUND_TABLES, "stock_units", "order_items", "listings", "brands", "categories", "order_categories", "media_images", "sales", "sale_lines", "sales_channels", "stock_settings",
  ]),
];

/** 写着以后时间的轨迹（承运商时区写错了、预告），到时间才算数（lastTrack.ts）：有几条已经到时间了。 */
async function tracksDue(db: AppDb): Promise<number> {
  const ahead = await keep(db, "future_tracks", ["events"], () => db.select({ at: events.occurredAt }).from(events).where(and(eq(events.objectType, "package"), gt(events.occurredAt, new Date(Date.now() + FUTURE_GRACE_MS)))));
  const now = Date.now() + FUTURE_GRACE_MS;
  return ahead.filter((e) => e.at.getTime() < now).length;
}

/** 对账 → 读全部件。用到的表没变就是上次那份，调用方不要改它。 */
export async function loadStock(db: AppDb): Promise<StockData> {
  await ensureStock(db);
  const due = String(await tracksDue(db));
  const day = shanghaiDay();
  return keep(db, "stock_view", VIEW_TABLES, () => build(db, day, due), `${day} ${due}`);
}

const addDays = (day: string, n: number) => new Date(Date.parse(`${day}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const orNull = (d: Date | null) => (d ? shanghaiDay(d) : null);

const uniq = (list: ({ id: string; name: string } | null)[]) => [...new Map(list.filter((x) => x !== null).map((x) => [x.id, { id: x.id, name: x.name }])).values()].sort((a, b) => a.name.localeCompare(b.name));

async function build(db: AppDb, day: string, tracks: string): Promise<StockData> {
  const forwarding = () => keep(db, "forwarding_of", FORWARDING_TABLES, () => listPackageForwarding(db));
  const [unitList, itemList, orderList, packageList, linkList, listingRows, brandRows, categoryRows, orderCats, imageRows, saleRows, lineRows, channelRows, settings, firstRows, inbound, fwd, stats, routes, times] = await Promise.all([
    unitRows(db),
    itemRows(db),
    orderRows(db),
    packageRows(db),
    linkRows(db),
    keep(db, "listings", ["listings"], () => db.select().from(listings)),
    db.select({ id: brands.id, name: brands.name, unsoldDays: brands.unsoldDays }).from(brands),
    db.select({ id: categories.id, name: categories.name, parentId: categories.parentId, unsoldDays: categories.unsoldDays }).from(categories),
    keep(db, "order_categories", ["order_categories"], () => db.select({ orderId: orderCategories.orderId, categoryId: orderCategories.categoryId }).from(orderCategories)),
    keep(db, "product_images", ["media_images"], () => db.select({ id: mediaImages.id, orderId: mediaImages.orderId }).from(mediaImages).where(eq(mediaImages.kind, "product")).orderBy(sql`${mediaImages.isMain} DESC`, asc(mediaImages.createdAt))),
    keep(db, "sales", ["sales"], () => db.select().from(sales).orderBy(desc(sales.soldAt), desc(sales.createdAt))),
    keep(db, "sale_lines", ["sale_lines"], () => db.select().from(saleLines)),
    db.select({ id: salesChannels.id, name: salesChannels.name }).from(salesChannels),
    db.select().from(stockSettings),
    keep(db, "first_tracks", ["events"], () => db.select({ id: events.objectId, at: min(events.occurredAt) }).from(events).where(eq(events.objectType, "package")).groupBy(events.objectId)),
    keep(db, "inbound_days", INBOUND_TABLES, () => inboundDays(db)),
    forwarding(),
    transitStats(db),
    keep(db, "routes_of", ROUTE_TABLES, async () => listPackageRoutes(db, await forwarding())),
    keep(db, "track_times", TRACK_TABLES, async () => trackTimesByPackageIds(db, (await packageRows(db)).map((p) => p.id)), tracks),
  ]);
  const itemOf = new Map(itemList.map((i) => [i.id, i]));
  const orderOf = new Map(orderList.map((o) => [o.id, o]));
  const packageBy = new Map(packageList.map((p) => [p.id, p]));
  const rows = unitList.flatMap((u) => {
    const item = itemOf.get(u.orderItemId);
    const o = item && orderOf.get(item.orderId);
    return o ? [{ u, item, o, p: u.packageId ? packageBy.get(u.packageId) : undefined }] : [];
  });
  const links = linkList.flatMap((l) => {
    const p = packageBy.get(l.packageId);
    return p ? [{ orderId: l.orderId, id: p.id, stage: p.stage, carrier: p.carrier, trackingNo: p.trackingNo, latest: p.summary }] : [];
  });
  const firstEvent = new Map(firstRows.map((r) => [r.id, r.at]));
  const packageOf = (p: { id: string; stage: string; carrier: string | null; trackingNo: string | null; latest: string | null }): StockPackage => ({
    id: p.id, carrier: realCarrier(p.carrier, p.trackingNo) || null, stage: p.stage, trackingNo: p.trackingNo, latest: p.latest, lastEventAt: times.get(p.id)?.lastEventAt ?? null, trackingSince: times.get(p.id)?.trackingSince ?? null,
  });
  const packagesOf = new Map<string, StockPackage[]>();
  for (const { orderId, ...p } of links) packagesOf.set(orderId, [...(packagesOf.get(orderId) ?? []), packageOf(p)]);
  // 取消了的包裹不算「可能在的」；全取消了的留着，灯才和清单一样写「已取消」
  for (const [orderId, list] of packagesOf) if (list.some((p) => p.stage !== "cancelled")) packagesOf.set(orderId, list.filter((p) => p.stage !== "cancelled"));
  const listingOf = new Map(listingRows.map((l) => [l.id, l]));
  const brandOf = new Map(brandRows.map((b) => [b.id, b]));
  const catOf = new Map(categoryRows.map((c) => [c.id, c]));
  const catOfOrder = new Map(orderCats.map((c) => [c.orderId, c.categoryId]));
  const thumbOf = new Map<string, string>();
  for (const r of imageRows) if (r.orderId && !thumbOf.has(r.orderId)) thumbOf.set(r.orderId, `/api/stock/thumb/${r.id}`);
  const channelOf = new Map(channelRows.map((c) => [c.id, c.name]));
  const unitsOfSale = new Map<string, string[]>();
  const activeSale = new Map<string, string>();
  for (const l of lineRows) {
    unitsOfSale.set(l.saleId, [...(unitsOfSale.get(l.saleId) ?? []), l.stockUnitId]);
    if (l.active) activeSale.set(l.stockUnitId, l.saleId);
  }
  const saleList: SaleRow[] = saleRows.map((s) => ({ ...s, channelName: s.channelId ? (channelOf.get(s.channelId) ?? null) : null, unitIds: unitsOfSale.get(s.id) ?? [] }));
  const saleOf = new Map(saleList.map((s) => [s.id, s]));
  const startedAt = settings[0]?.startedAt ?? new Date(0);
  const globalUnsold = settings[0]?.unsoldDays ?? 30;
  const perItem = new Map<string, number>();
  for (const r of rows) if (!r.u.surplus) perItem.set(r.u.orderItemId, (perItem.get(r.u.orderItemId) ?? 0) + 1);
  // 这一件买入花了多少原币：按人民币成本在全单里的比例倒推，只用来显示
  const orderCny = new Map<string, number>();
  for (const r of rows) if (!r.u.surplus) orderCny.set(r.o.id, (orderCny.get(r.o.id) ?? 0) + (toCents(r.u.itemCostCny) ?? 0));

  const platformOf = nameLabels("platform", rows.map((r) => r.o.platform));
  const units = rows.map((r): StockUnitView => {
    const { u, o, p } = r;
    const listing = u.listingId ? listingOf.get(u.listingId) : undefined;
    const brand = u.brandId ? brandOf.get(u.brandId) : undefined;
    const cat = catOf.get(catOfOrder.get(o.id) ?? "");
    const parent = cat?.parentId ? catOf.get(cat.parentId) : undefined;
    const place = u.place as StockPlace;
    const saleState = u.saleState as SaleState;
    const route = (u.packageId && routes[u.packageId]?.route) || "direct";
    const f = u.packageId ? fwd.get(u.packageId) : undefined;
    const limit = unsoldDaysFor({ brand: brand?.unsoldDays, category: cat?.unsoldDays, parent: parent?.unsoldDays, global: globalUnsold });
    const listedDays = saleState === "listed" && u.listedAt ? dayDiff(shanghaiDay(u.listedAt), day) : null;
    const sale = saleOf.get(activeSale.get(u.id) ?? "");
    const item = toCents(u.itemCostCny);
    const total = orderCny.get(o.id) ?? 0;
    const paid = o.amount != null && o.currency ? (total > 0 && item != null ? (Number(o.amount) * item) / total : null) : null;
    const cost: UnitCost = { item: u.itemCostCny, fees: u.feesCny, total: u.costCny, approx: u.costApprox, feesByCount: u.feesByCount };
    // 到手日期：已签收用签收日；手动定的优先；邮件给的其次；都没有按历史天数估。
    // 走转运的，邮件写的是到转运仓的日子，不是到手的：放到仓那一项，到手的只认手动定的和估的
    const manual = Boolean(asFieldLocks(o.locks).expectedDeliveryDate?.locked);
    const mailDay = p?.expected ?? (manual ? o.systemEta : o.expected);
    const known = (manual ? o.expected : null) ?? (route === "forwarding" ? null : mailDay);
    const firstAt = u.packageId ? firstEvent.get(u.packageId) : null;
    let inhand: ArrivalDate = { kind: "inhand", day: orNull(u.receivedAt), source: u.receivedAt ? "track" : null, actual: Boolean(u.receivedAt) };
    if (place !== "inhand" && known) inhand = { kind: "inhand", day: known, source: manual ? "manual" : "mail", actual: false };
    else if (place !== "inhand" && firstAt) {
      const s = stats.byCarrier.get(carrierKey(p?.carrier)) ?? stats.all;
      if (s) inhand = { kind: "inhand", day: addDays(shanghaiDay(firstAt), s.p50), source: "estimate", actual: false };
    }
    const toWarehouse = u.packageId ? inbound.get(u.packageId) : undefined;
    const warehouse: ArrivalDate = toWarehouse ? { kind: "warehouse", day: toWarehouse, source: "track", actual: true } : { kind: "warehouse", day: mailDay, source: mailDay ? "mail" : null, actual: false };
    // 到手不会比到仓还早：估出来的比到仓日早，说明按历史天数算不准，不如不写
    if (route === "forwarding" && inhand.source === "estimate" && warehouse.day && inhand.day! < warehouse.day) inhand = { kind: "inhand", day: null, source: null, actual: false };
    const dates: ArrivalDate[] = route === "forwarding" ? [warehouse, inhand] : [inhand];
    for (const d of dates) {
      // 已经在仓（只是不知道哪天到的）不算到仓晚了；取消的不催
      const waiting = !d.actual && p?.stage !== "cancelled" && (d.kind === "warehouse" ? place === "transit" : place !== "inhand");
      const late = waiting ? overdueDays(d.day, day) : 0;
      if (late) d.overdue = late;
    }
    const profit = sale && sale.unitIds.length === 1 ? centsText(saleProfit({ status: sale.status as SaleStatus, price: toCents(sale.price)!, platformFee: toCents(sale.platformFee)!, shippingFee: toCents(sale.shippingFee)!, costs: [toCents(u.costCny)] })) : null;
    return {
      id: u.id, orderId: o.id, orderNo: o.orderNo, platform: platformOf(o.platform), name: r.item.name, seq: u.seq, of: perItem.get(u.orderItemId) ?? 1, orderedDay: orderDay(o), ...(o.orderedAt ? {} : { dayRecorded: true as const }),
      thumb: thumbOf.get(o.id) ?? null,
      brand: brand ? { id: brand.id, name: brand.name, source: u.brandSource === "manual" ? "manual" : "auto" } : null,
      category: cat ? { id: cat.id, name: cat.name, parentName: parent?.name ?? null } : null,
      place, saleState, status: stockStatus(place, saleState), needsCheck: u.needsCheck, surplus: u.surplus, old: o.createdAt < startedAt,
      route, forwarder: route === "forwarding" && f ? forwarderName(f.forwarder) : null,
      packageId: u.packageId, carrier: realCarrier(p?.carrier, p?.trackingNo) || null, trackingNo: p?.trackingNo ?? null, stage: p?.stage ?? null, latestSummary: p?.summary ?? null,
      packages: u.packageId && p ? [packageOf({ id: u.packageId, stage: p.stage, carrier: p.carrier, trackingNo: p.trackingNo, latest: p.summary })] : (packagesOf.get(o.id) ?? []),
      dates, receivedAt: u.receivedAt?.toISOString() ?? null,
      sku: listing?.skuCode ?? null, listingId: u.listingId, listPrice: listing?.listPrice ?? null, channelIds: listing?.channelIds ?? [],
      listedAt: u.listedAt?.toISOString() ?? null, listedDays, unsoldLimit: limit, unsold: listedDays != null && listedDays > limit,
      sale: sale ? { id: sale.id, channelName: sale.channelName, price: sale.price, units: sale.unitIds.length, status: sale.status as SaleStatus, soldDay: shanghaiDay(sale.soldAt), shipped: Boolean(sale.shippedAt) } : null,
      paid: paid == null ? null : { amount: String(Math.round(paid * 100) / 100), currency: o.currency! },
      cost, profit, rowVersion: u.rowVersion,
    };
  });
  // 一单里同名的两行，件号也一样：按行号排，先后才固定
  const lineOf = new Map(unitList.map((u) => [u.id, u.orderItemId]));
  units.sort((a, b) => (a.orderedDay < b.orderedDay ? 1 : a.orderedDay > b.orderedDay ? -1 : a.orderId < b.orderId ? -1 : a.orderId > b.orderId ? 1 : a.name.localeCompare(b.name) || a.seq - b.seq || (lineOf.get(a.id)! < lineOf.get(b.id)! ? -1 : 1)));
  const facets = { sites: [...new Set(units.map((u) => u.platform))].filter(Boolean).sort(), brands: uniq(units.map((u) => u.brand)), categories: uniq(units.map((u) => u.category)) };
  return { day, facets, units, byId: new Map(units.map((u) => [u.id, u])), sales: saleList, unsoldDays: globalUnsold };
}

/** 占用资金三段 + 没填成本的件数。 */
export function capitalOf(units: readonly StockUnitView[]): { capital: Capital; uncosted: number } {
  const sum = { transit: 0, warehouse: 0, inhand: 0 };
  let uncosted = 0;
  for (const u of units) {
    if (!holdsMoney(u)) continue;
    const c = toCents(u.cost?.total);
    if (c == null) uncosted++;
    else sum[u.place] += c;
  }
  return { capital: { transit: centsText(sum.transit)!, warehouse: centsText(sum.warehouse)!, inhand: centsText(sum.inhand)!, total: centsText(sum.transit + sum.warehouse + sum.inhand)! }, uncosted };
}

const isTodo: Record<Exclude<TodoKind, "needs" | "number" | "stale" | "arriving" | "place" | "toship">, (u: StockUnitView) => boolean> = {
  check: (u) => u.needsCheck && u.place === "inhand" && u.saleState !== "written_off",
  // 旧货一开始都在「到手未上架」，会淹没真正要处理的，另外计数
  unlisted: (u) => u.place === "inhand" && u.saleState === "unlisted" && !u.needsCheck && !u.surplus && !u.old,
  unsold: (u) => u.unsold && !u.surplus,
};
const inTransit = (u: StockUnitView) => u.place === "transit" && u.packages.length > 0 && u.saleState !== "written_off" && !u.surplus && u.stage !== "cancelled";
/** 这一件的停更包裹。还没分到包裹的，可能在的那几个里停更的都算 */
const staleOf = (u: StockUnitView, now: number) => (inTransit(u) ? u.packages.flatMap((pkg) => { const hours = staleHours(pkg, now); return hours == null ? [] : [{ pkg, hours }]; }) : []);
/** 发货了、还没填单号的包裹：查不了物流。到仓、待取的不催，那时候用不着了 */
const numberless = (u: StockUnitView) => (inTransit(u) ? u.packages.flatMap((pkg) => (pkg.stage === "in_transit" && !pkg.trackingNo?.trim() ? [{ pkg }] : [])) : []);
/** 按包裹归到一起：几件在同一个包裹里的只算一次 */
function perPackage<T extends { pkg: StockPackage }>(data: StockData, of: (u: StockUnitView) => T[]) {
  const out = new Map<string, T & { units: StockUnitView[] }>();
  for (const u of data.units) {
    for (const x of of(u)) {
      const hit = out.get(x.pkg.id);
      if (hit) hit.units.push(u);
      else out.set(x.pkg.id, { ...x, units: [u] });
    }
  }
  return [...out.values()];
}
/** 停更的包裹，最久的在前 */
export const stalePackages = (data: StockData, now = Date.now()) => perPackage(data, (u) => staleOf(u, now)).sort((a, b) => b.hours - a.hours);
const arrivingSoon = (u: StockUnitView, day: string) => {
  const d = u.dates.at(-1)!;
  return inTransit(u) && u.packageId != null && !d.actual && d.day != null && (d.day === day || d.day === addDays(day, 1));
};
/** 到了一个包裹，可这一件没选在哪个包裹、不知道到没到。只有一个包裹的、一个都没到的不催 */
const placeless = (u: StockUnitView) => u.packageId == null && u.place !== "inhand" && u.saleState !== "written_off" && !u.surplus && u.packages.length > 1 && u.packages.some((p) => p.stage === "delivered");
export function matchesTodo(u: StockUnitView, kind: TodoKind, data: StockData, now = Date.now()): boolean {
  if (kind === "needs") return false; // 是信，不是货
  if (kind === "number") return numberless(u).length > 0;
  if (kind === "stale") return staleOf(u, now).length > 0;
  if (kind === "arriving") return arrivingSoon(u, data.day);
  if (kind === "place") return placeless(u);
  if (kind === "toship") return u.saleState === "sold" && u.sale?.status === "expected" && !u.sale.shipped;
  return isTodo[kind](u);
}

const fold = (s: string) => s.normalize("NFKC").toLowerCase();

/** 每单几件的成本加起来（清单、运单详情用）。 */
export function orderCostsOf(data: StockData): OrderCosts {
  const out: OrderCosts = {};
  for (const u of data.units) {
    if (u.surplus) continue;
    const o = (out[u.orderId] ??= { cost: null, units: 0, uncosted: 0, approx: false });
    o.units++;
    const cents = toCents(u.cost?.total);
    if (cents == null) o.uncosted++;
    else o.cost = centsText((toCents(o.cost) ?? 0) + cents);
    if (u.cost?.approx) o.approx = true;
  }
  return out;
}

/** 没填成本的排最后；退款退得多的件成本会是负的，不能拿 -1 当「没填」 */
const NO_COST = -Number.MAX_SAFE_INTEGER;

export function queryStock(data: StockData, q: StockQuery): StockPage {
  const words = fold(q.q ?? "").split(/\s+/).filter(Boolean);
  const now = Date.now();
  const base = data.units.filter((u) => {
    if (q.order && u.orderId !== q.order) return false;
    if (q.site && platformKey(u.platform) !== platformKey(q.site)) return false;
    if (q.route && u.route !== q.route) return false;
    if (q.brand && (q.brand === "none" ? u.brand : u.brand?.id !== q.brand)) return false;
    if (q.category && (q.category === "none" ? u.category : u.category?.id !== q.category)) return false;
    if (q.channel && !u.channelIds.includes(q.channel)) return false;
    if (q.uncosted && (u.cost?.total != null || !holdsMoney(u))) return false;
    if (q.hideOld && u.old) return false;
    if (q.todo && !matchesTodo(u, q.todo, data, now)) return false;
    if (words.length) {
      const hay = fold([u.name, u.orderNo, u.sku, u.trackingNo, u.brand?.name, u.platform].filter(Boolean).join(" "));
      if (!words.every((w) => hay.includes(w))) return false;
    }
    return true;
  });
  const counts = { all: base.length, instock: 0, ...Object.fromEntries(Object.keys(STOCK_STATUS_LABEL).map((k) => [k, 0])) } as StockPage["counts"];
  for (const u of base) {
    counts[u.status]++;
    if (holdsMoney(u)) counts.instock++;
  }
  const status = q.status ?? (q.todo ? "all" : "instock");
  const list = base.filter((u) => status === "all" || (status === "instock" ? holdsMoney(u) || u.surplus : u.status === (status as StockStatus)));
  if (q.sort === "old") list.reverse();
  else if (q.sort === "cost") list.sort((a, b) => (toCents(b.cost?.total) ?? NO_COST) - (toCents(a.cost?.total) ?? NO_COST));
  else if (q.sort === "listed") list.sort((a, b) => (b.listedDays ?? -1) - (a.listedDays ?? -1));
  const size = Math.min(200, Math.max(1, Math.floor(q.size ?? 50) || 50));
  const page = Math.min(Math.max(1, Math.ceil(list.length / size)), Math.max(1, Math.floor(q.page ?? 1) || 1));
  // 分类 › 品牌：选了分类，品牌只列这个分类里有的
  const facets = q.category ? { ...data.facets, brands: uniq(data.units.filter((u) => (q.category === "none" ? !u.category : u.category?.id === q.category)).map((u) => u.brand)) } : data.facets;
  return { ok: true, units: list.slice((page - 1) * size, page * size), total: list.length, page, size, counts, facets, ...capitalOf(base) };
}

export function saleViewOf(data: StockData, s: SaleRow): SaleView {
  const units = s.unitIds.map((id) => data.byId.get(id)).filter((u): u is StockUnitView => Boolean(u));
  const costs = units.map((u) => toCents(u.cost?.total));
  const total = costs.reduce<number | null>((a, c) => (a == null || c == null ? null : a + c), 0);
  return {
    id: s.id, channel: s.channelId ? { id: s.channelId, name: s.channelName ?? "" } : null, soldDay: shanghaiDay(s.soldAt),
    price: s.price, platformFee: s.platformFee, shippingFee: s.shippingFee, shippedDay: orNull(s.shippedAt), externalOrderNo: s.externalOrderNo,
    status: s.status as SaleStatus, source: s.source as "manual" | "import", note: s.note,
    units: units.map((u) => ({ id: u.id, name: u.name, thumb: u.thumb, sku: u.sku, place: u.place, needsCheck: u.needsCheck, cost: u.cost })),
    costTotal: centsText(total),
    profit: centsText(saleProfit({ status: s.status as SaleStatus, price: toCents(s.price)!, platformFee: toCents(s.platformFee)!, shippingFee: toCents(s.shippingFee)!, costs })),
    rowVersion: s.rowVersion,
  };
}

const toShip = (s: SaleRow) => s.status === "expected" && !s.shippedAt;

export function querySales(data: StockData, q: { q?: string; status?: SaleStatus | "toship" | "all"; channel?: string; month?: string; page?: number; size?: number }): SalesPage {
  const words = fold(q.q ?? "").split(/\s+/).filter(Boolean);
  const base = data.sales.filter((s) => {
    if (q.channel && s.channelId !== q.channel) return false;
    if (q.month && !shanghaiDay(s.soldAt).startsWith(q.month)) return false;
    if (!words.length) return true;
    const hay = fold([s.externalOrderNo, s.note, s.channelName, ...s.unitIds.flatMap((id) => [data.byId.get(id)?.name, data.byId.get(id)?.sku])].filter(Boolean).join(" "));
    return words.every((w) => hay.includes(w));
  });
  const counts = { all: base.length, toship: 0, expected: 0, realized: 0, returned: 0, cancelled: 0 } as SalesPage["counts"];
  for (const s of base) {
    counts[s.status as SaleStatus]++;
    if (toShip(s)) counts.toship++;
  }
  const status = q.status ?? "all";
  const list = base.filter((s) => status === "all" || (status === "toship" ? toShip(s) : s.status === status));
  const size = Math.min(200, Math.max(1, Math.floor(q.size ?? 50) || 50));
  const page = Math.min(Math.max(1, Math.ceil(list.length / size)), Math.max(1, Math.floor(q.page ?? 1) || 1));
  return { ok: true, sales: list.slice((page - 1) * size, page * size).map((s) => saleViewOf(data, s)), total: list.length, page, size, counts };
}

/** 利润归到卖出那天所在的月；退货的亏损也改回那个月。 */
export function monthProfits(data: StockData, year: number): MonthProfit[] {
  const acc = Array.from({ length: 12 }, () => ({ expected: 0, realized: 0, loss: 0, revenue: 0, count: 0, unknown: 0 }));
  for (const s of data.sales) {
    const day = shanghaiDay(s.soldAt);
    if (Number(day.slice(0, 4)) !== year || s.status === "cancelled") continue;
    const m = acc[Number(day.slice(5, 7)) - 1]!;
    const profit = toCents(saleViewOf(data, s).profit);
    m.count++;
    if (s.status === "returned") {
      m.loss += -(profit ?? 0);
      m.realized += profit ?? 0;
      continue;
    }
    m.revenue += toCents(s.price)!;
    if (profit == null) m.unknown++;
    else m[s.status as "expected" | "realized"] += profit;
  }
  return acc.map((m, i) => ({ month: `${year}-${String(i + 1).padStart(2, "0")}`, expected: centsText(m.expected)!, realized: centsText(m.realized)!, loss: centsText(m.loss)!, revenue: centsText(m.revenue)!, count: m.count, unknown: m.unknown }));
}

/** 按渠道、品牌看利润。组合卖出按每件成本的比例拆到品牌，标「含组合」。没填成本的不算。 */
export function salesSummary(data: StockData, year?: number): SalesSummary {
  const years = [...new Set([Number(data.day.slice(0, 4)), ...data.sales.map((s) => Number(shanghaiDay(s.soldAt).slice(0, 4)))])].sort((a, b) => b - a);
  const y = year && years.includes(year) ? year : years[0]!;
  type Acc = { name: string; revenue: number; profit: number; count: number; combined: boolean };
  const channel = new Map<string, Acc>();
  const brand = new Map<string, Acc>();
  const bump = (m: Map<string, Acc>, key: string, name: string, revenue: number, profit: number, combined: boolean) => {
    const a = m.get(key) ?? { name, revenue: 0, profit: 0, count: 0, combined: false };
    m.set(key, { ...a, revenue: a.revenue + revenue, profit: a.profit + profit, count: a.count + 1, combined: a.combined || combined });
  };
  for (const s of data.sales) {
    if (s.status === "cancelled" || Number(shanghaiDay(s.soldAt).slice(0, 4)) !== y) continue;
    const v = saleViewOf(data, s);
    const profit = toCents(v.profit);
    if (profit == null) continue;
    const revenue = s.status === "returned" ? 0 : toCents(s.price)!;
    bump(channel, s.channelId ?? "none", s.channelName ?? "没选渠道", revenue, profit, false);
    const units = s.unitIds.map((id) => data.byId.get(id)).filter((u): u is StockUnitView => Boolean(u));
    const weights = units.map((u) => toCents(u.cost?.total) ?? 0);
    const rev = splitCents(revenue, weights);
    const pro = splitCents(profit, weights);
    units.forEach((u, i) => bump(brand, u.brand?.id ?? "none", u.brand?.name ?? "没认出品牌", rev[i]!, pro[i]!, units.length > 1));
  }
  const rows = (m: Map<string, Acc>): GroupProfit[] => [...m].map(([key, a]) => ({ key, name: a.name, revenue: centsText(a.revenue)!, profit: centsText(a.profit)!, count: a.count, combined: a.combined })).sort((a, b) => Number(b.profit) - Number(a.profit));
  return { ok: true, year: y, years, months: monthProfits(data, y), byChannel: rows(channel), byBrand: rows(brand) };
}

const titleOf = (units: StockUnitView[]) => (units.length > 1 ? `${units[0]!.name} 等 ${units.length} 件` : units[0]!.name);
const TODO_ORDER: TodoKind[] = ["needs", "number", "stale", "arriving", "place", "check", "unlisted", "unsold", "toship"];
export const TODO_TOP = 20;

/**
 * 首页放哪份小结：今天的每日小结；还没到点就看昨天那份；没有每日的（关掉了）看上一周的。
 * 更早的不放：里面的「要处理」「占用资金」早就不对了。
 */
async function homeSummary(db: AppDb, today: string) {
  const back = (n: number) => new Date(Date.parse(`${today}T00:00:00Z`) - n * 86_400_000).toISOString().slice(0, 10);
  const [daily] = await db.select().from(aiSummaries).where(and(eq(aiSummaries.kind, "daily"), gte(aiSummaries.period, back(1)))).orderBy(desc(aiSummaries.period)).limit(1);
  if (daily) return daily;
  const [weekly] = await db.select().from(aiSummaries).where(and(eq(aiSummaries.kind, "weekly"), gte(aiSummaries.createdAt, new Date(`${back(7)}T00:00:00+08:00`)))).orderBy(desc(aiSummaries.period)).limit(1);
  return weekly ?? null;
}

/**
 * 「到手未上架」「压货」：同一单买的几件一样的并成一行，一次上架、改价（v3.13）。
 * 买入单价、挂牌价不一样的，不是同一天到手（上架）的，不并。「待验货」不并：要一件一件看，点一下不能算都看过了。
 */
async function sameBuy(db: AppDb): Promise<(u: StockUnitView, kind: "unlisted" | "unsold") => string> {
  const [units, items] = await Promise.all([unitRows(db), itemRows(db)]);
  const priceOf = new Map(items.map((i) => [i.id, i.unitPrice == null ? "" : String(Number(i.unitPrice))]));
  const itemOf = new Map(units.map((u) => [u.id, u.orderItemId]));
  return (u, kind) => {
    const price = priceOf.get(itemOf.get(u.id) ?? "");
    if (price == null) return u.id;
    const when = kind === "unlisted" ? [u.receivedAt ? shanghaiDay(new Date(u.receivedAt)) : ""] : [u.listedDays, u.unsoldLimit, ...[...u.channelIds].sort()];
    return JSON.stringify([u.orderId, nameKey(u.name), price, u.listPrice, u.sku, ...when]);
  };
}

/** 并在一行里的每一件是第几件；几行商品并的，件号会重，就从 1 数起。 */
const piecesOf = (list: readonly StockUnitView[]) => {
  const own = new Set(list.map((u) => u.seq)).size === list.length;
  return list.map((u, i) => ({ id: u.id, no: own ? u.seq : i + 1 }));
};

/** 首页：三个数 + 九类待处理（每类前 20 条和总数）+ 最近一份 AI 小结。 */
export async function boardToday(db: AppDb): Promise<BoardToday> {
  const data = await loadStock(db);
  const now = Date.now();
  const [summary, needs, buyOf] = await Promise.all([homeSummary(db, data.day), needsTodos(db), sameBuy(db)]);
  const todos = TODO_ORDER.map((kind): TodoGroup => {
    let items: TodoItem[];
    let pieces = 0;
    if (kind === "needs") items = needs;
    else if (kind === "toship") {
      items = data.sales.filter(toShip).map((s) => {
        const units = s.unitIds.map((id) => data.byId.get(id)).filter((u): u is StockUnitView => Boolean(u));
        const waiting = units.some((u) => u.place !== "inhand");
        return { kind, saleId: s.id, title: units.map((u) => u.name).join("、").slice(0, 120), detail: `${s.channelName ?? ""} ${shanghaiDay(s.soldAt)} 卖出${waiting ? " · 货还没到手" : ""}`.trim(), thumb: units[0]?.thumb ?? null };
      });
    } else if (kind === "stale" || kind === "number") {
      const list = kind === "stale" ? stalePackages(data, now).map((x) => ({ ...x, said: staleText(x.hours) })) : perPackage(data, numberless).map((x) => ({ ...x, said: "发货了，还没填单号" }));
      items = list.map(({ pkg, said, units }) => {
        // 箱里有分好的件就写分好的；都没分到包裹的，写明不一定在这个里
        const sure = units.filter((u) => u.packageId);
        const u = (sure[0] ?? units[0])!;
        const detail = [said, [pkg.carrier, pkg.trackingNo].filter(Boolean).join(" "), sure.length ? "" : "可能在这个包裹里"].filter(Boolean).join(" · ");
        return { kind, unitId: u.id, orderId: u.orderId, packageId: pkg.id, title: titleOf(sure.length ? sure : units), detail, thumb: u.thumb };
      });
    } else {
      const hit = data.units.filter((u) => matchesTodo(u, kind, data, now));
      // 快到的按包裹算，一个包裹里几件只出一条；没选包裹的按订单算，去一次就都选好了
      const keyOf = (u: StockUnitView) => (kind === "arriving" ? u.packageId! : kind === "place" ? u.orderId : kind === "unlisted" || kind === "unsold" ? buyOf(u, kind) : u.id);
      if (kind === "unlisted" || kind === "unsold") pieces = hit.length;
      const seen = new Map<string, StockUnitView[]>();
      for (const u of hit) seen.set(keyOf(u), [...(seen.get(keyOf(u)) ?? []), u]);
      items = [...seen.values()].map((list) => {
        const u = list[0]!;
        if (kind === "place") {
          const got = u.packages.filter((p) => p.stage === "delivered");
          return { kind, unitId: u.id, orderId: u.orderId, packageId: got[0]!.id, title: titleOf(list), detail: `${u.packages.length} 个包裹到了 ${got.length} 个，这 ${list.length} 件还没选在哪个里面`, thumb: u.thumb };
        }
        const detail =
          kind === "arriving" ? `${u.dates.at(-1)!.day === data.day ? "今天" : "明天"}到 · ${u.carrier ?? ""} ${u.trackingNo ?? ""}`
          : kind === "unsold" ? `上架 ${u.listedDays} 天，超过 ${u.unsoldLimit} 天${u.listPrice ? ` · 挂牌 ¥${u.listPrice}` : ""}`
          : `${u.receivedAt ? shanghaiDay(new Date(u.receivedAt)) : ""} 到手`;
        return { kind, unitId: u.id, orderId: u.orderId, ...(list.length > 1 && pieces ? { pieces: piecesOf(list) } : {}), ...(u.packageId && list.every((x) => x.packageId === u.packageId) ? { packageId: u.packageId } : {}), title: titleOf(list), detail: detail.trim(), thumb: u.thumb };
      });
    }
    return { kind, total: pieces || items.length, items: items.slice(0, TODO_TOP) };
  });
  const month = monthProfits(data, Number(data.day.slice(0, 4)))[Number(data.day.slice(5, 7)) - 1]!;
  return {
    ok: true, day: data.day, todoTotal: todos.reduce((a, t) => a + t.total, 0), todos,
    oldUnsorted: data.units.filter((u) => u.old && u.place === "inhand" && u.saleState === "unlisted" && !u.surplus).length,
    ...capitalOf(data.units),
    profitMonth: { expected: month.expected, realized: month.realized, unknown: month.unknown },
    summary: summary ? { kind: summary.kind as "daily" | "weekly", period: summary.period, content: summary.content, createdAt: summary.createdAt.toISOString() } : null,
  };
}

/** 一件的详情：成本组成、状态记录、卖出记录。 */
export async function stockUnitDetail(db: AppDb, id: string): Promise<StockUnitDetail | null> {
  const data = await loadStock(db);
  const unit = data.byId.get(id);
  if (!unit) return null;
  const [moves, fx, [order], linked] = await Promise.all([
    db.select().from(stockMoves).where(eq(stockMoves.stockUnitId, id)).orderBy(desc(stockMoves.at)),
    loadFxIndex(db),
    db.select({ amount: orders.amount, currency: orders.currency, fxRate: orders.fxRate }).from(orders).where(eq(orders.id, unit.orderId)),
    db.select({ id: packages.id, stage: packages.stage }).from(orderPackages).innerJoin(packages, eq(packages.id, orderPackages.packageId)).where(eq(orderPackages.orderId, unit.orderId)),
  ]);
  const lines: CostLine[] = [];
  const conv = order?.amount != null ? amountToCny(fx, order.amount, order.currency, unit.orderedDay, order.fxRate) : null;
  const mates = data.units.filter((u) => u.orderId === unit.orderId);
  const siblings = mates.filter((u) => !u.surplus).length;
  lines.push({
    label: "商品价",
    detail: order?.amount == null ? (unit.cost?.item ? "按这件的标价折算" : "这单没登记金额") : `订单实付 ${Number(order.amount)} ${order.currency ?? ""}${conv && order.currency !== "CNY" ? ` × ${conv.rate}（${conv.rateSource === "manual" ? "锁定的汇率" : `${conv.rateDay} 汇率${unit.dayRecorded ? "，没有下单日期，按录入那天" : ""}`}）` : ""}${unit.surplus ? "，以前摊到这一件的那份" : siblings > 1 ? `，全单 ${siblings} 件里摊到这一件` : ""}`,
    cny: unit.cost?.item ?? null,
  });
  // 费用从哪几个包裹分到这一件，和对账同一条（reconcile.ts）：所在的那个；没选包裹的，看里面还没有货的那几个；取消了的，这一单剩下的货都有份
  const through = unit.packageId ? [unit.packageId] : linked.map((p) => p.id).filter((p) => !data.units.some((u) => u.packageId === p && !u.surplus));
  const off = linked.filter((p) => p.stage === "cancelled").map((p) => p.id);
  const boxes = through.length ? await db.select({ id: consolidationPackages.consolidationId }).from(consolidationPackages).where(and(inArray(consolidationPackages.packageId, through), eq(consolidationPackages.role, "inbound"))) : [];
  // 退款：那件不算在单子里了的，整单一起减（reconcile.ts）；没填实付的不减
  const gone = new Set(mates.filter((u) => u.surplus).map((u) => u.id));
  const whole = (c: typeof costEntries.$inferSelect) => !unit.surplus && isRefund(c) && (gone.has(c.scopeId) || movedFrom(c.note).length > 0);
  const costs = (await db.select().from(costEntries).where(inArray(costEntries.scopeId, [id, ...through, ...off, ...boxes.map((b) => b.id), ...mates.map((u) => u.id)])).orderBy(asc(costEntries.paidAt)))
    .filter((c) => c.scopeType !== "unit" || c.scopeId === id || (whole(c) && order?.amount != null));
  for (const c of costs) {
    const v = amountToCny(fx, c.amount, c.currency, shanghaiDay(c.paidAt), c.fxRate);
    const where = c.scopeType === "consolidation" ? "整箱" : c.scopeType === "package" ? (off.includes(c.scopeId) ? "已取消的包裹" : "整个包裹") : whole(c) ? "整单" : "这一件";
    const why = where !== "整单" ? "" : order?.amount != null ? "，退的那件不在单子里了，从整单里减" : "，退的那件不在单子里了，这单没填实付，不用减";
    const note = why ? refundNote(c.note) : c.note;
    lines.push({ label: costLabel(c.kind, c.scopeType), detail: `${where} ${Number(c.amount)} ${c.currency}${v && c.currency !== "CNY" ? ` × ${v.rate}（${v.rateDay} 汇率）` : v ? "" : "，那天没有汇率，先没算进去"}${why}${note ? ` · ${note}` : ""}`, cny: null });
  }
  if (costs.length) lines.push({ label: "分摊到这一件", detail: unit.cost?.feesByCount ? "同箱有件没登记价格，按件数平分" : "按商品价比例分", cny: unit.cost?.fees ?? null });
  return {
    ok: true, unit, costLines: lines,
    moves: moves.map((m) => ({ at: m.at.toISOString(), from: m.from, to: m.to, reason: m.reason, note: m.note, actor: actorName(m.actor) })),
    sales: data.sales.filter((s) => s.unitIds.includes(id)).map((s) => saleViewOf(data, s)),
  };
}
