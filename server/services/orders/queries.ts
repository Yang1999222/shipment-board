/** orders · queries (split from server/services/orders.ts). */
import { orderNoKey } from "../../../shared/domain/orderNo.ts";
import { shownNote } from "../../../shared/domain/orderNote.ts";
import { findSameOrders, isSplitOnPurpose, type OrderRef } from "../../../shared/domain/sameOrder.ts";
import { buildMergeKey, buildTrackingKey } from "../../../src/domain/mergeKey.ts";
import type { MatchInput } from "../../../src/domain/match.ts";
import type { MatchCandidate, PackageStage } from "../../../src/domain/types.ts";
import { carrierName, platformKey } from "../../../shared/domain/names.ts";
import type { AppDb } from "../../db/client.ts";
import { events, orderItems, orderPackages, orders, packageLegs, packages } from "../../db/schema.ts";
import { enrichOrderProductFromMail } from "../productFromMail.ts";
import { amountToCny, loadFxIndex, orderDay } from "../fxRates.ts";
import { tagIdsByOrder } from "../tags.ts";
import { packedOf } from "./boxes.ts";
import { orderGone } from "./lock.ts";
import { maybeSameNo, maybeSameTracking, sameTracking, trackingText } from "./roughMatch.ts";
import { categoryIdByOrder } from "../categories.ts";
import { trackTimesByPackageIds, UNDOABLE } from "../lastTrack.ts";
import { and, asc, desc, eq, inArray, isNotNull, or, sql, type SQL } from "drizzle-orm";

export function stageToPackageView(stage: string): PackageStage {
  const allowed: PackageStage[] = [
    "pending_ship",
    "in_transit",
    "awaiting_pickup",
    "at_warehouse",
    "delivered",
    "cancelled",
    "unknown",
  ];
  return (allowed.includes(stage as PackageStage)
    ? stage
    : "unknown") as PackageStage;
}

/**
 * 看板页面用到的列（`?view=board`，v1.9.2）：和 src/lib/ordersApi.ts 的 ApiOrder /
 * ApiPackage 对齐。少传的列：订单 anomalyFlags，包裹 carrierTrackingKey /
 * anomalyFlags / createdAt / updatedAt，商品 orderId / unitPrice / sku / cancelled / raw。
 * 一单分成几个包裹、分过的，两种都给包裹带上 contents（装着哪几样）或 left（还没分出去的）；别的包裹没有这两项。
 * 5000 单时 JSON 从 6.9 MB 降到约 4.9 MB，PGlite 传回的列也少了。
 * 不带 view 的请求（脚本、导出）照旧返回所有列。
 */
const BOARD_ORDER_COLUMNS = {
  id: orders.id,
  platform: orders.platform,
  accountKey: orders.accountKey,
  orderNo: orders.orderNo,
  mergeKey: orders.mergeKey,
  orderedAt: orders.orderedAt,
  currency: orders.currency,
  amount: orders.amount,
  /** 手动锁定的汇率（v2.3.0，汇率换算页写入）；多数订单为 null。 */
  fxRate: orders.fxRate,
  status: orders.status,
  latestSummary: orders.latestSummary,
  expectedDeliveryDate: orders.expectedDeliveryDate,
  notes: orders.notes,
  remark: orders.remark,
  fulfillmentConfirmedAt: orders.fulfillmentConfirmedAt,
  fulfillmentConfirmedBy: orders.fulfillmentConfirmedBy,
  fieldLocks: orders.fieldLocks,
  rowVersion: orders.rowVersion,
  createdAt: orders.createdAt,
  updatedAt: orders.updatedAt,
};
const BOARD_PACKAGE_COLUMNS = {
  id: packages.id,
  carrier: packages.carrier,
  trackingNo: packages.trackingNo,
  stage: packages.stage,
  latestSummary: packages.latestSummary,
  expectedDeliveryDate: packages.expectedDeliveryDate,
};

export type OrderListView = "full" | "board";

/** 库里和这个平台是同一个的各种写法。 */
async function platformSpellings(db: AppDb, platform: string): Promise<string[]> {
  const key = platformKey(platform);
  const rows = await db.selectDistinct({ platform: orders.platform }).from(orders);
  return [platform, ...rows.map((r) => r.platform).filter((p) => platformKey(p) === key)];
}

export async function listOrders(
  db: AppDb,
  filters?: { status?: string; platform?: string },
  view: OrderListView = "full",
) {
  const where = and(
    filters?.status ? eq(orders.status, filters.status) : undefined,
    filters?.platform ? inArray(orders.platform, await platformSpellings(db, filters.platform)) : undefined,
  );
  return buildOrderList(db, where, view);
}

/**
 * The same rows as listOrders, only for these orders (missing ids are skipped).
 * Used to patch the board list after a write (listSnapshot.ts, v2.1.0).
 */
export async function listOrdersByIds(db: AppDb, ids: string[], view: OrderListView = "full") {
  if (!ids.length) return [];
  return buildOrderList(db, inArray(orders.id, ids), view);
}

/** 人点「已签收」「已到手」的、到了自提点自动算的包裹：只有这些能撤销，承运商签收的不能（undoCompletePackage 同一条）。 */
async function doneByHand(db: AppDb, packageIds: readonly string[]): Promise<Set<string>> {
  if (!packageIds.length) return new Set();
  const some = packageIds.length <= 500 ? inArray(events.objectId, [...packageIds]) : undefined;
  return new Set((await db.selectDistinct({ id: events.objectId }).from(events).where(and(eq(events.objectType, "package"), inArray(events.eventType, UNDOABLE), some))).map((r) => r.id));
}

/** 页面、Notion 看到的备注：看板自己记的那几句不给人看（orderNote.ts）。以前也会带进最新动态。 */
const shownTexts = (o: { notes: string | null; latestSummary: string | null }) => ({ notes: shownNote(o.notes), latestSummary: shownNote(o.latestSummary) });

async function buildOrderList(db: AppDb, where: SQL | undefined, view: OrderListView) {
  const board = view === "board";
  // The board view selects fewer columns; the row type is the same for the
  // code below (orderId / id are always present), so cast to the full type.
  const rows = (await (board ? db.select(BOARD_ORDER_COLUMNS) : db.select())
    .from(orders)
    .where(where)
    .orderBy(desc(orders.updatedAt))) as (typeof orders.$inferSelect)[];
  if (!rows.length) return [];

  // Three queries in total instead of two per order (N+1): with 2000 orders
  // the old loop made ~4000 round trips and took ~5 s.
  // 这几单的编号上面已经读出来了，直接用，不再子查询一遍（改一单时每趟省一点，v3.11.0）
  const scope = where ? rows.map((r) => r.id) : undefined;
  const [linked, itemRows] = await Promise.all([
    db
      .select({ orderId: orderPackages.orderId, pkg: board ? BOARD_PACKAGE_COLUMNS : packages })
      .from(orderPackages)
      .innerJoin(packages, eq(orderPackages.packageId, packages.id))
      .where(scope ? inArray(orderPackages.orderId, scope) : undefined)
      // Fixed order (linked first, then id): the full list, a patched list and
      // the order detail must agree on which package comes first (v2.1.0).
      .orderBy(asc(orderPackages.createdAt), asc(orderPackages.packageId)) as unknown as Promise<
      { orderId: string; pkg: typeof packages.$inferSelect }[]
    >,
    (board
      ? db
          .select({ id: orderItems.id, orderId: orderItems.orderId, name: orderItems.name, quantity: orderItems.quantity })
          .from(orderItems)
      : db.select().from(orderItems)
    ).where(scope ? inArray(orderItems.orderId, scope) : undefined) as unknown as Promise<(typeof orderItems.$inferSelect)[]>,
  ]);

  const pkgsByOrder = new Map<string, (typeof linked)[number]["pkg"][]>();
  const allPkgIds: string[] = [];
  for (const { orderId, pkg } of linked) {
    const list = pkgsByOrder.get(orderId);
    if (list) list.push(pkg);
    else pkgsByOrder.set(orderId, [pkg]);
    allPkgIds.push(pkg.id);
  }
  const itemsByOrder = new Map<string, Partial<(typeof itemRows)[number]>[]>();
  for (const item of itemRows) {
    // Board view: orderId was only needed for grouping.
    const out = board ? { id: item.id, name: item.name, quantity: item.quantity } : item;
    const list = itemsByOrder.get(item.orderId);
    if (list) list.push(out);
    else itemsByOrder.set(item.orderId, [out]);
  }

  const packed = await packedOf(db, linked.map((l) => ({ orderId: l.orderId, packageId: l.pkg.id, stage: l.pkg.stage })), scope && inArray(orderItems.orderId, scope));
  const times = await trackTimesByPackageIds(db, allPkgIds);
  const byHand = await doneByHand(db, linked.flatMap((l) => (l.pkg.stage === "delivered" ? [l.pkg.id] : [])));
  const fx = await loadFxIndex(db);
  // v2.37.0 标签：只带 id，名字和颜色由 GET /api/tags 给
  const tagMap = await tagIdsByOrder(db, where ? rows.map((r) => r.id) : "all");
  // v2.47.0 货物分类：只带 id，名字和颜色由 GET /api/categories 给
  const catMap = await categoryIdByOrder(db, where ? rows.map((r) => r.id) : "all");
  return rows.map((order) => ({
    ...order,
    ...shownTexts(order),
    tagIds: tagMap.get(order.id) || [],
    categoryId: catMap.get(order.id) ?? null,
    /** Amount in CNY at the rate of the order date (null: no amount / unknown currency). */
    amountCny: amountToCny(fx, order.amount, order.currency, orderDay(order), order.fxRate),
    items: itemsByOrder.get(order.id) || [],
    packages: (pkgsByOrder.get(order.id) || []).map((pkg) => ({
      ...pkg,
      lastEventAt: times.get(pkg.id)?.lastEventAt ?? null,
      trackingSince: times.get(pkg.id)?.trackingSince ?? null,
      ...(pkg.stage === "delivered" && byHand.has(pkg.id) ? { doneByHand: true as const } : {}),
      ...packed(order.id, pkg.id),
    })),
  }));
}

export async function getOrder(db: AppDb, id: string) {
  // Backfill full product titles from mail bodies (subject often truncates).
  await enrichOrderProductFromMail(db, id);

  const [order] = await db.select().from(orders).where(eq(orders.id, id));
  if (!order) return null;
  const items = await db
    .select()
    .from(orderItems)
    .where(eq(orderItems.orderId, id));
  const linked = await db
    .select({ pkg: packages, linkSource: orderPackages.linkSource })
    .from(orderPackages)
    .innerJoin(packages, eq(orderPackages.packageId, packages.id))
    .where(eq(orderPackages.orderId, id))
    .orderBy(asc(orderPackages.createdAt), asc(orderPackages.packageId));
  const timeline = await db
    .select()
    .from(events)
    .where(and(eq(events.objectType, "order"), eq(events.objectId, id)))
    .orderBy(desc(events.occurredAt));
  const pkgIds = linked.map((l) => l.pkg.id);
  const times = await trackTimesByPackageIds(db, pkgIds, { withId: true });
  const byHand = await doneByHand(db, pkgIds);
  const packageEvents = [];
  for (const l of linked) {
    const ev = await db
      .select()
      .from(events)
      .where(
        and(eq(events.objectType, "package"), eq(events.objectId, l.pkg.id)),
      )
      .orderBy(desc(events.occurredAt), desc(events.receivedAt));
    // latest = 最后轨迹：灯挂在这一条上
    packageEvents.push({ packageId: l.pkg.id, events: ev.map((e) => (e.id === times.get(l.pkg.id)?.lastEventId ? { ...e, latest: true } : e)) });
  }
  const packed = await packedOf(db, linked.map((l) => ({ orderId: id, packageId: l.pkg.id, stage: l.pkg.stage })), eq(orderItems.orderId, id));
  const fx = await loadFxIndex(db);
  const tagMap = await tagIdsByOrder(db, [id]);
  const catMap = await categoryIdByOrder(db, [id]);
  return {
    ...order,
    ...shownTexts(order),
    tagIds: tagMap.get(id) || [],
    categoryId: catMap.get(id) ?? null,
    amountCny: amountToCny(fx, order.amount, order.currency, orderDay(order), order.fxRate),
    items,
    packages: linked.map((l) => ({
      ...l.pkg,
      linkSource: l.linkSource,
      lastEventAt: times.get(l.pkg.id)?.lastEventAt ?? null,
      trackingSince: times.get(l.pkg.id)?.trackingSince ?? null,
      ...(l.pkg.stage === "delivered" && byHand.has(l.pkg.id) ? { doneByHand: true as const } : {}),
      ...packed(id, l.pkg.id),
    })),
    timeline,
    packageEvents,
  };
}

const ORDER_UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/**
 * Resolve an order reference that may be the internal UUID or external 订单号.
 */
export async function resolveOrderRef(
  db: AppDb,
  raw: string,
): Promise<
  | { ok: true; orderId: string; orderNo: string | null }
  | { ok: false; message: string }
> {
  const target = String(raw || "").trim();
  if (!target) {
    return { ok: false, message: "还没写是哪一单" };
  }

  if (ORDER_UUID_RE.test(target)) {
    const [byId] = await db.select().from(orders).where(eq(orders.id, target));
    if (byId) {
      return { ok: true, orderId: byId.id, orderNo: byId.orderNo };
    }
    const gone = await orderGone(db, target);
    if (gone.conflict) return { ok: false, message: gone.message };
  }

  let byNo = await db.select({ id: orders.id, orderNo: orders.orderNo }).from(orders).where(eq(orders.orderNo, target));
  const key = orderNoKey(target);
  // 旧单的单号可能带前缀或看不见的字符
  if (!byNo.length && key) byNo = (await db.select({ id: orders.id, orderNo: orders.orderNo }).from(orders).where(isNotNull(orders.orderNo))).filter((o) => orderNoKey(o.orderNo) === key);
  if (byNo.length === 1) {
    return {
      ok: true,
      orderId: byNo[0]!.id,
      orderNo: byNo[0]!.orderNo,
    };
  }
  if (byNo.length > 1) {
    return {
      ok: false,
      message: `订单号 ${target} 在看板里有 ${byNo.length} 张单，看不出是哪张`,
    };
  }

  return {
    ok: false,
    message: ORDER_UUID_RE.test(target) ? "看板里已经没有这一单了，刷新看看" : `看板里没有订单号 ${target}`,
  };
}

export async function healthCheck(db: AppDb) {
  const result = await db.execute(sql`select 1 as ok`);
  return result;
}

/**
 * 台账里和它是同一单的（单号写法不同也算），建单、改单号之前都先问这里。
 * 「拆分新建」是人说了要分开的，只挡完全一样的合并键。
 */
export async function sameOrdersInLedger(db: AppDb, ref: OrderRef): Promise<{ id: string; mergeKey: string | null }[]> {
  const mergeKey = buildMergeKey({ platform: ref.platform ?? "", orderNo: ref.orderNo ?? "", accountKey: ref.accountKey ?? undefined });
  const exact = mergeKey ? await db.select({ id: orders.id, mergeKey: orders.mergeKey }).from(orders).where(eq(orders.mergeKey, mergeKey)) : [];
  return exact.length || isSplitOnPurpose(ref.accountKey) ? exact : sameNumberOrders(db, ref);
}

/** 同一个订单号的全部几张。上面那个合并键对上就只给那一张；要替人决定放进哪张时得看这个，不止一张就不能替人选。 */
export async function sameNumberOrders(db: AppDb, ref: OrderRef): Promise<{ id: string; mergeKey: string | null }[]> {
  if (!orderNoKey(ref.orderNo)) return [];
  const all = await db.select({ id: orders.id, mergeKey: orders.mergeKey, orderNo: orders.orderNo, platform: orders.platform, accountKey: orders.accountKey }).from(orders).where(maybeSameNo(orders.orderNo, ref.orderNo));
  return findSameOrders(ref, all);
}

/**
 * Candidates for decideMatch: order merge keys + linked package tracking keys.
 * 给了 `mail`（和传给 decideMatch 的一样）就只拿可能对得上它的；认很多封时不给，拿一次用到底。
 */
export async function listMatchCandidates(db: AppDb, mail?: Omit<MatchInput, "existing">): Promise<MatchCandidate[]> {
  const mergeKey = mail && buildMergeKey(mail);
  const none = sql`false`;
  const orderRows = await db
    .select({ id: orders.id, mergeKey: orders.mergeKey, orderNo: orders.orderNo, platform: orders.platform, accountKey: orders.accountKey })
    .from(orders)
    .where(mail && (or(mergeKey ? eq(orders.mergeKey, mergeKey) : undefined, maybeSameNo(orders.orderNo, mail.orderNo)) ?? none));
  const candidates: MatchCandidate[] = orderRows.map((o) => ({
    id: o.id,
    mergeKey: o.mergeKey,
    orderNo: o.orderNo,
    platform: o.platform,
    accountKey: o.accountKey,
  }));

  // 有订单号的不按快递单号认（见 decideMatch）
  const trackingKey = mail && buildTrackingKey(mail.carrier, mail.trackingNo);
  if (mail && (mergeKey || !trackingKey)) return candidates;
  const linked = await db
    .select({
      orderId: orderPackages.orderId,
      carrier: packages.carrier,
      trackingNo: packages.trackingNo,
      carrierTrackingKey: packages.carrierTrackingKey,
    })
    .from(orderPackages)
    .innerJoin(packages, eq(orderPackages.packageId, packages.id))
    .where(trackingKey ? or(eq(packages.carrierTrackingKey, trackingKey), maybeSameTracking(packages.trackingNo, mail!.trackingNo!)) : undefined);

  for (const row of linked) {
    const trackingKey =
      buildTrackingKey(carrierName(row.carrier), row.trackingNo) ||
      row.carrierTrackingKey ||
      undefined;
    if (!trackingKey) continue;
    candidates.push({ id: row.orderId, trackingKey });
  }
  return candidates;
}

export { trackingText };
/** 太短的不拿来认包裹，容易撞上别的编号 */
const TRACKING_MIN = 8;

export type TrackingOwner = { orderId: string; packageId: string; /** 看板里记的写法 */ no: string; /** 还是包裹现在的单号；false = 前一段用过的 */ current: boolean };

/** 单号 → 看板里的哪些包裹。合过箱的一个单号会有几单；转运前一段的旧单号也认。不看承运商：同一个快递两边的叫法常不一样。给了 `no` 就只找这一个单号。 */
export async function trackingOwners(db: AppDb, no?: string | null): Promise<Map<string, TrackingOwner[]>> {
  if (no !== undefined && trackingText(no).length < TRACKING_MIN) return new Map();
  const now = await db.select({ orderId: orderPackages.orderId, packageId: packages.id, no: packages.trackingNo }).from(orderPackages).innerJoin(packages, eq(orderPackages.packageId, packages.id)).where(no ? sameTracking(packages.trackingNo, no) : undefined);
  const legs = await db.select({ orderId: orderPackages.orderId, packageId: packageLegs.packageId, no: packageLegs.trackingNo }).from(packageLegs).innerJoin(orderPackages, eq(orderPackages.packageId, packageLegs.packageId)).where(no ? sameTracking(packageLegs.trackingNo, no) : undefined);
  const out = new Map<string, TrackingOwner[]>();
  const add = (r: { orderId: string; packageId: string; no: string | null }, current: boolean) => {
    const key = trackingText(r.no);
    if (key.length < TRACKING_MIN) return;
    const list = out.get(key) ?? [];
    if (!list.some((o) => o.packageId === r.packageId && o.orderId === r.orderId)) out.set(key, [...list, { orderId: r.orderId, packageId: r.packageId, no: r.no!, current }]);
  };
  for (const r of now) add(r, true);
  for (const r of legs) add(r, false);
  return out;
}
