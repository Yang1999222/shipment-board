/**
 * v2.31.0 删除运单 · 最近删除。
 *
 * 删除是「先整份存起来再真删」：把这张运单卡片（订单 + 包裹）牵涉的各表原行存进
 * deleted_shipments.payload，然后从库里删掉。看板列表、日历、运输地图、待办、账单
 * 都只读原表，所以不用到处加「已删除」过滤；恢复时按原 id 原样插回去。
 *
 * - 一张卡片 = 订单 O 的包裹 P。O 还有别的包裹：只删 P（和 P 的轨迹、待办、图片、转运信息）。
 *   P 是 O 的最后一个包裹（或卡片本来就没有包裹）：O 一起删（orderDeleted）。
 * - P 同时挂在别的订单上：只解除 P 和 O 的关联，不删 P。
 * - v3.1 库存：要删掉的订单里有件已经上架、出库，或者卖过（取消、退货的也算），就不让删，
 *   说明是哪几件、先怎么处理；整批里有一单这样，一单都不删。没动过的件连同它的记录、挂在件上的费用一起存、一起恢复。
 * - 账单：订单删了、又没勾「同时删除关联的账单记录」（keepBill），账单仍按存下的金额计入，
 *   标「已删除运单」（bill.ts 读 billKeptOrders）。
 * - v3.7 合并重复订单（orders/merge.ts）时，被合掉的那张也存在这里，payload.merged 记着搬走了什么；恢复时搬回来（orders/unmerge.ts）。
 * - 30 天到期（或「永久删除」）清掉 payload；keepBill 的订单那一行留着给账单用（state = purged）。
 */
import { and, eq, getTableColumns, inArray, isNull, ne, or, sql, type SQL } from "drizzle-orm";
import type { PgTable } from "drizzle-orm/pg-core";
import { platformName } from "../../shared/domain/names.ts";
import { notedName, shownNote } from "../../shared/domain/orderNote.ts";
import type { AppDb } from "../db/client.ts";
import {
  auditLogs,
  consolidationPackages,
  consolidations,
  costEntries,
  deletedShipments,
  events,
  mediaImages,
  notionMirrors,
  orderItemAllocations,
  orderItems,
  orderPackages,
  orders,
  packageForwarding,
  orderTags,
  orderCategories,
  categories,
  packageInbound,
  packageLegs,
  packages,
  brands,
  listings,
  stockMoves,
  stockUnits,
  tags,
  taskLinks,
  tasks,
} from "../db/schema.ts";
import { usedInBoxMessage, usedMessage, usedUnits, type UsedUnit } from "./orders/usedUnits.ts";
import { dropSpareMarks, keepApart, markSplit, packedNames } from "./orders/boxes.ts";
import { refreshOrderStatus } from "./orders/lifecycle.ts";
import { knowTwins, reviveShared } from "./orders/mailCancel.ts";
import { broughtBy, rememberLinks, settleBoxes, takeInBox } from "./orders/mergeBoxes.ts";
import { rememberLost, settleMerge } from "./orders/mergeSettle.ts";
import { afterUnmerge, beforeUnmerge, keepResaved, stillMerged, type MergeUndo } from "./orders/unmerge.ts";
import { boxesWanted, handOverBoxes, holderOf, inRestoreOrder, keyBeforeMerge, mergedLater, movedAway, sharesMerged, undoOf, wasMerged, withoutKeep, type TrashRow } from "./trashNeeds.ts";
import { refillKeys } from "./trashKeys.ts";
import { noteLeaving } from "./stock/arrivals.ts";
import { ensureStock } from "./stock/reconcile.ts";
import { inTrash } from "./trashState.ts";

export const TRASH_DAYS = 30;
export const TRASH_MS = TRASH_DAYS * 86_400_000;
const DAY_MS = 86_400_000;
/** 一次最多删 / 恢复这么多张。 */
export const TRASH_BATCH_MAX = 200;

type Tx = Parameters<Parameters<AppDb["transaction"]>[0]>[0];
type Exec = AppDb | Tx;

/** payload 的表，按插回去的顺序（被引用的在前）。 */
const TABLES = {
  orders,
  orderItems,
  orderTags,
  orderCategories,
  notionMirrors,
  packages,
  packageLegs,
  orderPackages,
  orderItemAllocations,
  consolidationPackages,
  packageForwarding,
  packageInbound,
  stockUnits,
  stockMoves,
  costEntries,
  events,
  tasks,
  taskLinks,
  mediaImages,
} as const satisfies Record<string, PgTable>;
export type TableKey = keyof typeof TABLES;
/**
 * 只删包裹时，装在里面的件和到手时间：件还在库存里，恢复时坐回去。
 * 本来不知道在哪个包裹的件（packageId 空着），单上只剩一个包裹（`only`）时会算进那一个；恢复时要退出来，不然占了别的件的位子。
 * 不叫 id：按 id 找「这一行存在哪一条里」时，件不算存在这里。
 */
type Seat = { unitId: string; packageId: string | null; receivedAt: string | null; only?: string };
export type Payload = Partial<Record<TableKey, Record<string, unknown>[]>> & { merged?: MergeUndo[]; seats?: Seat[]; /** 删的时候分配就已经超过件数的商品：恢复时照原样放回，不裁 */ over?: string[] };

/** 存：时间留 ISO 字符串（JSON 自己会转），bytea 转 base64。 */
function pack(table: PgTable, rows: Record<string, unknown>[]): Record<string, unknown>[] {
  const cols = getTableColumns(table);
  return rows.map((row) => {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(row)) {
      const col = cols[k];
      out[k] = col && col.getSQLType() === "bytea" && v instanceof Uint8Array ? Buffer.from(v).toString("base64") : v;
    }
    return out;
  });
}

export const packRows = (key: TableKey, rows: Record<string, unknown>[]) => pack(TABLES[key], rows);

/** 取：按列类型还原 Date / bytea。 */
function unpack(table: PgTable, rows: Record<string, unknown>[]): Record<string, unknown>[] {
  const cols = getTableColumns(table);
  return rows.map((row) => {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(row)) {
      const col = cols[k];
      if (!col) continue;
      const type = col.getSQLType();
      if (v != null && typeof v === "string" && type === "bytea") out[k] = Buffer.from(v, "base64");
      else if (v != null && typeof v === "string" && type.startsWith("timestamp")) out[k] = new Date(v);
      else out[k] = v;
    }
    return out;
  });
}

export type TrashTarget = { orderId: string; packageId?: string | null; stageLabel?: string | null };

export type TrashEntry = {
  id: string;
  orderId: string;
  packageId: string | null;
  title: string;
  trackingNo: string | null;
  platform: string | null;
  stageBefore: string | null;
  orderDeleted: boolean;
  keepBill: boolean;
  deletedAt: string;
  purgeAt: string;
  daysLeft: number;
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isUuid = (v: unknown): v is string => typeof v === "string" && UUID.test(v);

const STAGE_NAMES: Record<string, string> = {
  pending_ship: "待发货",
  awaiting_inbound: "待入仓",
  at_warehouse: "已入仓",
  intl_transit: "国际运输",
  in_transit: "运输中",
  customs: "清关中",
  domestic: "国内派送",
  out_for_delivery: "派送中",
  delivered: "已签收",
  exception: "异常",
  cancelled: "已取消",
};

function cleanLabel(v: unknown): string | null {
  const s = typeof v === "string" ? v.replace(/\s+/g, " ").trim().slice(0, 40) : "";
  return s || null;
}

function daysLeft(purgeAt: Date, now: number): number {
  return Math.max(0, Math.ceil((purgeAt.getTime() - now) / DAY_MS));
}

/** 这一条叫什么。以前删的，标题可能是看板自己记在备注里的那几句 */
const titleOf = (r: { title: string; platform?: string | null }): string => shownNote(r.title) || platformName(r.platform) || "未命名运单";

function toEntry(r: typeof deletedShipments.$inferSelect, now: number): TrashEntry {
  return {
    id: r.id,
    orderId: r.orderId,
    packageId: r.packageId,
    title: titleOf(r),
    trackingNo: r.trackingNo,
    platform: platformName(r.platform),
    stageBefore: r.stageBefore,
    orderDeleted: r.orderDeleted,
    keepBill: r.keepBill,
    deletedAt: r.deletedAt.toISOString(),
    purgeAt: r.purgeAt.toISOString(),
    daysLeft: daysLeft(r.purgeAt, now),
  };
}

async function orderUnitIds(tx: Exec, orderId: string): Promise<string[]> {
  const rows = await tx.select({ id: stockUnits.id }).from(stockUnits).innerJoin(orderItems, eq(stockUnits.orderItemId, orderItems.id)).where(eq(orderItems.orderId, orderId));
  return rows.map((r) => r.id);
}

async function seatsIn(tx: Exec, orderId: string, packageId: string): Promise<Seat[]> {
  const left = await tx.select({ id: orderPackages.packageId }).from(orderPackages).innerJoin(packages, eq(packages.id, orderPackages.packageId))
    .where(and(eq(orderPackages.orderId, orderId), ne(orderPackages.packageId, packageId), ne(packages.stage, "cancelled")));
  const only = left.length === 1 ? left[0]!.id : null;
  const rows = await tx.select({ unitId: stockUnits.id, packageId: stockUnits.packageId, receivedAt: stockUnits.receivedAt }).from(stockUnits).innerJoin(orderItems, eq(stockUnits.orderItemId, orderItems.id))
    .where(and(eq(orderItems.orderId, orderId), or(eq(stockUnits.packageId, packageId), only ? isNull(stockUnits.packageId) : undefined)));
  return rows.map((r) => ({ unitId: r.unitId, packageId: r.packageId, receivedAt: r.receivedAt?.toISOString() ?? null, ...(r.packageId ? {} : { only: only! }) }));
}

/** 包裹回来了：件坐回去。这期间件没了、包裹没回来的不管；分配变过的，对账会再排。 */
async function sitBack(tx: Exec, seats: readonly Seat[]): Promise<void> {
  const boxes = await aliveIds(tx, packages, seats as unknown as Record<string, unknown>[], "packageId");
  // 先记下到手日期：这期间放进别的签收了的包裹的，对账还会排回那边去；件数改少、件没了的，这个包裹是哪天到的只有这里还写着
  const seatOf = new Map(seats.flatMap((s) => (s.packageId && boxes.has(s.packageId) ? [[s.unitId, s.packageId] as const] : [])));
  const now = seatOf.size ? await tx.select({ unitId: stockUnits.id, packageId: stockUnits.packageId, receivedAt: stockUnits.receivedAt }).from(stockUnits).where(inArray(stockUnits.id, [...seatOf.keys()])) : [];
  await noteLeaving(tx, [
    ...now.flatMap(({ unitId, packageId, receivedAt }) => (packageId && receivedAt && packageId !== seatOf.get(unitId) ? [{ unitId, packageId, receivedAt }] : [])),
    ...seats.flatMap(({ unitId, packageId, receivedAt }) => (packageId && receivedAt && seatOf.has(unitId) && !now.some((u) => u.unitId === unitId) ? [{ unitId, packageId, receivedAt: new Date(receivedAt) }] : [])),
  ]);
  for (const s of seats) if (s.packageId ? boxes.has(s.packageId) : s.only) await tx.update(stockUnits).set({ packageId: s.packageId, receivedAt: s.receivedAt ? new Date(s.receivedAt) : null }).where(and(eq(stockUnits.id, s.unitId), s.only ? eq(stockUnits.packageId, s.only) : undefined));
}

/** 这几样商品各分出去几件、一共有几件。 */
async function spreadOf(tx: Exec, itemIds: string[]): Promise<Map<string, { quantity: number; packed: number }>> {
  if (!itemIds.length) return new Map();
  const rows = await tx.select({ id: orderItems.id, quantity: orderItems.quantity, packed: sql<number>`coalesce(sum(${orderItemAllocations.quantity}), 0)::int` }).from(orderItems)
    .leftJoin(orderItemAllocations, eq(orderItemAllocations.orderItemId, orderItems.id)).where(inArray(orderItems.id, itemIds)).groupBy(orderItems.id, orderItems.quantity);
  return new Map(rows.map((r) => [r.id, r]));
}
const itemsIn = (p: Payload) => [...new Set((p.orderItemAllocations ?? []).map((a) => String(a.orderItemId)))];

/**
 * 包裹删掉以后，货又分到别的包裹去了：放回来的分配只补剩下的，不然一样商品会分得比买的还多。
 * 占着位子的是合进来的单带来的，就让它们让开：拆开时它们会去掉，自己的裁了就补不回来了。
 */
async function fitAllocations(tx: Exec, r: TrashRow, p: Payload): Promise<Payload> {
  if (!p.orderItemAllocations?.length || p.orderItems?.length) return p;
  const mine = itemsIn(p).filter((id) => !p.over?.includes(id));
  const db = tx as unknown as AppDb;
  if (!(await broughtBy(db, r.id, r.orderId))) await makeRoom(tx, p.orderItemAllocations.filter((a) => mine.includes(String(a.orderItemId))), (await stillMerged(db, { keepId: r.orderId, dropId: r.orderId })).flatMap((o) => o.undo.added.allocations));
  const now = await spreadOf(tx, mine);
  return { ...p, orderItemAllocations: p.orderItemAllocations.flatMap((a) => {
    const s = now.get(String(a.orderItemId));
    const quantity = s ? Math.min(Number(a.quantity), s.quantity - s.packed) : Number(a.quantity);
    if (s) s.packed += Math.max(0, quantity);
    return quantity > 0 ? [{ ...a, quantity }] : [];
  }) };
}

/** 这一单现在写的状态，就是照现在的包裹算出来的那个吗。只算一次比一比，什么都不改。 */
async function isSettled(tx: AppDb, orderId: string): Promise<boolean> {
  const [was] = await tx.select({ status: orders.status }).from(orders).where(eq(orders.id, orderId));
  let now: string | undefined;
  class JustLooking extends Error {}
  await tx.transaction(async (look) => {
    now = await refreshOrderStatus(look as unknown as AppDb, orderId);
    throw new JustLooking();
  }).catch((err: unknown) => {
    if (!(err instanceof JustLooking)) throw err;
  });
  return now === was?.status;
}

/** `back` 要放回来，坐不下的，从 `guests`（合进来的单带来的分配）里让出来。 */
async function makeRoom(tx: Exec, back: readonly Record<string, unknown>[], guests: readonly (readonly [string, string])[]): Promise<void> {
  const guest = new Set(guests.map((g) => g.join("|")));
  if (!guest.size) return;
  const own = back.filter((a) => !guest.has(`${a.orderItemId}|${a.packageId}`));
  for (const [id, s] of await spreadOf(tx, [...new Set(own.map((a) => String(a.orderItemId)))])) {
    let short = s.packed + own.reduce((n, a) => n + (a.orderItemId === id ? Number(a.quantity) : 0), 0) - s.quantity;
    const rows = await tx.select().from(orderItemAllocations).where(eq(orderItemAllocations.orderItemId, id)).orderBy(orderItemAllocations.packageId);
    for (const a of rows.filter((x) => guest.has(`${x.orderItemId}|${x.packageId}`))) {
      const give = Math.min(short, a.quantity);
      if (give <= 0) break;
      const at = and(eq(orderItemAllocations.orderItemId, id), eq(orderItemAllocations.packageId, a.packageId));
      await (give < a.quantity ? tx.update(orderItemAllocations).set({ quantity: a.quantity - give }).where(at) : tx.delete(orderItemAllocations).where(at));
      short -= give;
    }
  }
}

/** 让整批删除回滚。 */
class StockInUse extends Error {}

async function snapshotRows(tx: Exec, orderId: string, packageId: string | null, opts: { orderDeleted: boolean; packageShared: boolean }) {
  const payload: Payload = {};
  const put = async (key: TableKey, where: SQL | undefined) => {
    if (!where) return;
    const table = TABLES[key];
    const rows = (await tx.select().from(table as never).where(where)) as Record<string, unknown>[];
    if (rows.length) payload[key] = pack(table, rows);
  };
  const ownPackage = packageId && !opts.packageShared ? packageId : null;
  if (opts.orderDeleted) {
    await put("orders", eq(orders.id, orderId));
    await put("orderItems", eq(orderItems.orderId, orderId));
    await put("orderTags", eq(orderTags.orderId, orderId));
    await put("orderCategories", eq(orderCategories.orderId, orderId));
    await put("notionMirrors", eq(notionMirrors.orderId, orderId));
  }
  if (ownPackage) {
    await put("packages", eq(packages.id, ownPackage));
    await put("packageLegs", eq(packageLegs.packageId, ownPackage));
    await put("consolidationPackages", eq(consolidationPackages.packageId, ownPackage));
    await put("packageForwarding", eq(packageForwarding.packageId, ownPackage));
    await put("packageInbound", eq(packageInbound.packageId, ownPackage));
  }
  // 费用：挂在包裹上的，加上（订单一起删时）挂在件上的
  const unitIds = opts.orderDeleted ? await orderUnitIds(tx, orderId) : [];
  if (unitIds.length) {
    await put("stockUnits", inArray(stockUnits.id, unitIds));
    await put("stockMoves", inArray(stockMoves.stockUnitId, unitIds));
  }
  const costWhere: SQL[] = [];
  if (ownPackage) costWhere.push(and(eq(costEntries.scopeType, "package"), eq(costEntries.scopeId, ownPackage))!);
  if (unitIds.length) costWhere.push(and(eq(costEntries.scopeType, "unit"), inArray(costEntries.scopeId, unitIds))!);
  await put("costEntries", costWhere.length ? or(...costWhere) : undefined);
  if (packageId) {
    await put("orderPackages", and(eq(orderPackages.orderId, orderId), eq(orderPackages.packageId, packageId)));
  }
  // 分配：订单删了就是它所有商品的；只删包裹就是这个包裹的（共享包裹只取本订单商品上的）。
  const itemIds = (await tx.select({ id: orderItems.id }).from(orderItems).where(eq(orderItems.orderId, orderId))).map((r) => r.id);
  const allocWhere: SQL[] = [];
  if (opts.orderDeleted && itemIds.length) allocWhere.push(inArray(orderItemAllocations.orderItemId, itemIds));
  if (ownPackage) allocWhere.push(eq(orderItemAllocations.packageId, ownPackage));
  else if (packageId && itemIds.length)
    allocWhere.push(and(eq(orderItemAllocations.packageId, packageId), inArray(orderItemAllocations.orderItemId, itemIds))!);
  await put("orderItemAllocations", allocWhere.length ? or(...allocWhere) : undefined);

  const objWhere: SQL[] = [];
  if (opts.orderDeleted) objWhere.push(and(eq(events.objectType, "order"), eq(events.objectId, orderId))!);
  if (ownPackage) objWhere.push(and(eq(events.objectType, "package"), eq(events.objectId, ownPackage))!);
  await put("events", objWhere.length ? or(...objWhere) : undefined);

  const taskWhere: SQL[] = [];
  if (opts.orderDeleted) taskWhere.push(and(eq(tasks.objectType, "order"), eq(tasks.objectId, orderId))!);
  if (ownPackage) taskWhere.push(and(eq(tasks.objectType, "package"), eq(tasks.objectId, ownPackage))!);
  await put("tasks", taskWhere.length ? or(...taskWhere) : undefined);
  const taskIds = (payload.tasks || []).map((t) => String(t.id));
  if (taskIds.length) await put("taskLinks", inArray(taskLinks.taskId, taskIds));

  const mediaWhere: SQL[] = [];
  if (opts.orderDeleted) mediaWhere.push(eq(mediaImages.orderId, orderId));
  else if (packageId) mediaWhere.push(and(eq(mediaImages.orderId, orderId), eq(mediaImages.packageId, packageId))!);
  if (ownPackage) mediaWhere.push(eq(mediaImages.packageId, ownPackage));
  await put("mediaImages", mediaWhere.length ? or(...mediaWhere) : undefined);
  return payload;
}

/** 按存下的原行删掉（外键级联会顺带删掉的也一并列进 payload 了）。 */
async function removeRows(tx: Exec, payload: Payload, orderId: string, packageId: string | null, opts: { orderDeleted: boolean; packageShared: boolean }) {
  const ids = (key: TableKey) => (payload[key] || []).map((r) => String(r.id));
  const taskIds = ids("tasks");
  if (taskIds.length) await tx.delete(tasks).where(inArray(tasks.id, taskIds));
  const eventIds = ids("events");
  if (eventIds.length) await tx.delete(events).where(inArray(events.id, eventIds));
  const costIds = ids("costEntries");
  if (costIds.length) await tx.delete(costEntries).where(inArray(costEntries.id, costIds));
  const mediaIds = ids("mediaImages");
  if (mediaIds.length) await tx.delete(mediaImages).where(inArray(mediaImages.id, mediaIds));
  for (const a of payload.orderItemAllocations || []) {
    await tx
      .delete(orderItemAllocations)
      .where(and(eq(orderItemAllocations.orderItemId, String(a.orderItemId)), eq(orderItemAllocations.packageId, String(a.packageId))));
  }
  if (packageId) {
    await tx.delete(orderPackages).where(and(eq(orderPackages.orderId, orderId), eq(orderPackages.packageId, packageId)));
    if (!opts.packageShared) await tx.delete(packages).where(eq(packages.id, packageId));
  }
  if (opts.orderDeleted) await tx.delete(orders).where(eq(orders.id, orderId));
}

function billOf(order: Record<string, unknown> | undefined, title: string): Record<string, unknown> | null {
  if (!order) return null;
  return {
    id: order.id,
    orderNo: order.orderNo ?? null,
    platform: order.platform ?? "",
    status: order.status ?? "",
    orderedAt: order.orderedAt ?? null,
    createdAt: order.createdAt ?? null,
    currency: order.currency ?? null,
    amount: order.amount ?? null,
    fxRate: order.fxRate ?? null,
    title,
  };
}

/** 最近删除里写的名字；删的是一单里的一个包裹、又分过的，写它自己装的。 */
export async function titleFor(tx: Exec, orderId: string, packageId?: string | null): Promise<{ title: string; platform: string | null } | null> {
  const [o] = await tx
    .select({ platform: orders.platform, orderNo: orders.orderNo, notes: orders.notes })
    .from(orders)
    .where(eq(orders.id, orderId));
  if (!o) return null;
  const [item] = await tx.select({ name: orderItems.name }).from(orderItems).where(eq(orderItems.orderId, orderId)).limit(1);
  const own = packageId ? (await packedNames(tx, [orderId]))(orderId, packageId)?.join("、") : null;
  const title = own || item?.name || notedName(o.notes) || o.orderNo || o.platform || "未命名运单";
  return { title: String(title).slice(0, 120), platform: o.platform };
}

export type DeleteResult =
  | { ok: true; deleted: TrashEntry[]; missing: TrashTarget[] }
  | { ok: false; code: "bad_request" | "stock_in_use"; message: string };

/**
 * 删除运单卡片。`withBill`：同时删除关联的账单记录（订单一起删了才有意义）。
 * 已经不在的卡片记在 missing 里，不算失败。
 */
export async function deleteShipments(
  db: AppDb,
  targets: TrashTarget[],
  opts: { withBill: boolean; actor: string; now?: Date },
): Promise<DeleteResult> {
  if (!Array.isArray(targets) || !targets.length) return { ok: false, code: "bad_request", message: "没有要删除的运单" };
  if (targets.length > TRASH_BATCH_MAX) return { ok: false, code: "bad_request", message: `一次最多删除 ${TRASH_BATCH_MAX} 个运单` };
  for (const t of targets) {
    if (!isUuid(t?.orderId) || (t.packageId != null && !isUuid(t.packageId))) {
      return { ok: false, code: "bad_request", message: "运单编号不对" };
    }
  }
  const now = opts.now || new Date();
  const purgeAt = new Date(now.getTime() + TRASH_DAYS * DAY_MS);
  // 件在哪个包裹先对齐，恢复时才坐得回去；对不上账不耽误删
  await ensureStock(db).catch((err) => console.error("[删除运单] 删之前对账失败", err instanceof Error ? err.message : err));
  const deleted: TrashEntry[] = [];
  const missing: TrashTarget[] = [];
  const used: UsedUnit[] = [];
  /** 订单还在，只删包裹：包裹里动过的件 */
  const usedInBox: UsedUnit[] = [];
  const picked = new Set(targets.map((t) => `${t.orderId}|${t.packageId || ""}`));
  const checked = new Set<string>();
  const run = db.transaction(async (tx) => {
    for (const t of targets) {
      const packageId = t.packageId || null;
      const head = await titleFor(tx, t.orderId, packageId);
      if (!head) {
        missing.push(t);
        continue;
      }
      const links = await tx.select({ orderId: orderPackages.orderId, packageId: orderPackages.packageId }).from(orderPackages).where(
        packageId ? eq(orderPackages.packageId, packageId) : eq(orderPackages.orderId, t.orderId),
      );
      if (packageId && !links.some((l) => l.orderId === t.orderId)) {
        missing.push(t);
        continue;
      }
      const [pkg] = packageId
        ? await tx.select({ trackingNo: packages.trackingNo, stage: packages.stage }).from(packages).where(eq(packages.id, packageId))
        : [];
      const packageShared = packageId ? links.some((l) => l.orderId !== t.orderId) : false;
      const otherPackages = packageId
        ? (await tx.select({ id: orderPackages.packageId }).from(orderPackages).where(eq(orderPackages.orderId, t.orderId))).filter(
            (r) => r.id !== packageId,
          ).length
        : links.length;
      if (!packageId && otherPackages) {
        // 「没有包裹」的卡片，订单上其实有包裹了（别处刚加的）：按卡片删不清楚删哪个，跳过。
        missing.push(t);
        continue;
      }
      const orderDeleted = otherPackages === 0;
      // 几个包裹一起选上的，删到最后也是整单删，按整单说
      const all = orderDeleted || (await tx.select({ id: orderPackages.packageId }).from(orderPackages).where(eq(orderPackages.orderId, t.orderId))).every((r) => picked.has(`${t.orderId}|${r.id}`));
      const seen = checked.has(t.orderId);
      if (all) checked.add(t.orderId);
      const list = all ? (seen ? [] : await usedUnits(tx, t.orderId)) : await usedUnits(tx, t.orderId, packageId!);
      if (list.length) {
        (all ? used : usedInBox).push(...list);
        continue; // 接着看完整批，一次说清
      }
      const flags = { orderDeleted, packageShared };
      const payload = await snapshotRows(tx, t.orderId, packageId, flags);
      if (packageId && !orderDeleted) {
        const seats = await seatsIn(tx, t.orderId, packageId);
        if (seats.length) payload.seats = seats;
        const over = [...await spreadOf(tx, itemsIn(payload))].flatMap(([id, s]) => (s.packed > s.quantity ? [id] : []));
        if (over.length) payload.over = over;
        // 分配跟着包裹没了：分开买的几行先记下来，不然件数会变少
        await keepApart(tx, packageId, packageShared ? t.orderId : undefined);
      }
      // 状态本来就是照包裹算出来的，少了一个包裹再算一次；人手写的不动，恢复时也是这条（isSettled）
      const settled = !orderDeleted && (await isSettled(tx as unknown as AppDb, t.orderId));
      await removeRows(tx, payload, t.orderId, packageId, flags);
      if (!orderDeleted && payload.orderItemAllocations?.length) await markSplit(tx, t.orderId);
      // 剩下的包裹都是取消了的，不算：一算整单就变成已取消，货也跟着没了
      if (settled && (await hasLiveBox(tx, t.orderId))) await refreshOrderStatus(tx as unknown as AppDb, t.orderId);
      const keepBill = orderDeleted ? !opts.withBill : true;
      const stageBefore = cleanLabel(t.stageLabel) || (pkg ? STAGE_NAMES[pkg.stage] || pkg.stage : "待发货");
      const [row] = await tx
        .insert(deletedShipments)
        .values({
          orderId: t.orderId,
          packageId,
          title: head.title,
          trackingNo: pkg?.trackingNo || null,
          platform: head.platform,
          stageBefore,
          orderDeleted,
          keepBill,
          bill: orderDeleted && keepBill ? billOf(payload.orders?.[0], head.title) : null,
          payload: payload as Record<string, unknown[]>,
          deletedBy: opts.actor,
          deletedAt: now,
          purgeAt,
        })
        .returning();
      deleted.push(toEntry(row!, now.getTime()));
      await tx.insert(auditLogs).values({
        actor: opts.actor,
        action: "shipment.delete",
        objectType: packageId ? "package" : "order",
        objectId: packageId || t.orderId,
        summary: `删除运单「${head.title}」${pkg?.trackingNo ? `（${pkg.trackingNo}）` : ""}${orderDeleted ? (keepBill ? "，账单保留" : "，账单一并删除") : ""}，30 天内可在「最近删除」恢复`,
        diff: { trashId: row!.id, orderId: t.orderId, packageId, orderDeleted, keepBill },
      });
    }
    if (used.length || usedInBox.length) throw new StockInUse();
  });
  try {
    await run;
  } catch (err) {
    if (!(err instanceof StockInUse)) throw err;
    return { ok: false, code: "stock_in_use", message: `没有删除：${[used.length ? usedMessage(used) : "", usedInBox.length ? usedInBoxMessage(usedInBox) : ""].filter(Boolean).join("")}` };
  }
  return { ok: true, deleted, missing };
}

export async function listTrash(db: AppDb, opts: { now?: Date } = {}): Promise<{ ok: true; days: number; items: TrashEntry[] }> {
  const now = (opts.now || new Date()).getTime();
  const rows = await db
    .select()
    .from(deletedShipments)
    .where(inTrash)
    .orderBy(sql`${deletedShipments.deletedAt} DESC`, deletedShipments.id);
  return { ok: true, days: TRASH_DAYS, items: rows.map((r) => toEntry(r, now)) };
}

/** 某一列提到的编号里还在的。 */
async function aliveIds(tx: Exec, table: typeof orders | typeof packages | typeof orderItems | typeof stockUnits, rows: Record<string, unknown>[], col: string): Promise<Set<string>> {
  const ids = [...new Set(rows.map((r) => r[col]).filter(Boolean).map(String))];
  return ids.length ? new Set((await tx.select({ id: table.id }).from(table).where(inArray(table.id, ids))).map((r) => r.id)) : new Set();
}

/** 这些行提到的箱子里还在的。 */
async function aliveBoxes(tx: Exec, rows: Record<string, unknown>[]): Promise<Set<string>> {
  const ids = [...new Set(rows.map((r) => r.consolidationId).filter(Boolean).map(String))];
  if (!ids.length) return new Set();
  return new Set((await tx.select({ id: consolidations.id }).from(consolidations).where(inArray(consolidations.id, ids))).map((r) => r.id));
}

async function insertPayload(tx: Exec, payload: Payload) {
  for (const key of Object.keys(TABLES) as TableKey[]) {
    const rows = payload[key];
    if (!rows?.length) continue;
    const table = TABLES[key];
    const values = unpack(table, rows);
    if (key === "orderTags") {
      // v2.37.0 标签在这期间被删掉的，就不挂回去
      const ids = [...new Set(values.map((v) => String((v as { tagId: unknown }).tagId)))];
      const alive = new Set((await tx.select({ id: tags.id }).from(tags).where(inArray(tags.id, ids))).map((r) => r.id));
      const keep = values.filter((v) => alive.has(String((v as { tagId: unknown }).tagId)));
      if (keep.length) await tx.insert(table).values(keep as never).onConflictDoNothing();
    } else if (key === "orderCategories") {
      // v2.47.0 分类在这期间被删掉的，就回到未分类（不挂一个不存在的分类）
      const ids = [...new Set(values.map((v) => (v as { categoryId: unknown }).categoryId).filter(Boolean).map(String))];
      const alive = ids.length ? new Set((await tx.select({ id: categories.id }).from(categories).where(inArray(categories.id, ids))).map((r) => r.id)) : new Set<string>();
      const keep = values.filter((v) => {
        const c = (v as { categoryId: unknown }).categoryId;
        return !c || alive.has(String(c));
      });
      if (keep.length) await tx.insert(table).values(keep as never).onConflictDoNothing();
    } else if (key === "stockUnits") {
      // 品牌、商家编码、包裹在这期间没了的就空着，对账会重新对上
      const alive = async (table: typeof packages | typeof brands | typeof listings, col: string) => {
        const ids = [...new Set(values.map((v) => v[col]).filter(Boolean).map(String))];
        return ids.length ? new Set((await tx.select({ id: table.id }).from(table).where(inArray(table.id, ids))).map((r) => r.id)) : new Set<string>();
      };
      const refs = { packageId: await alive(packages, "packageId"), brandId: await alive(brands, "brandId"), listingId: await alive(listings, "listingId") };
      const rows = values.map((v) => {
        const row = { ...v };
        for (const [col, ids] of Object.entries(refs)) if (row[col] && !ids.has(String(row[col]))) row[col] = null;
        return row;
      });
      await tx.insert(table).values(rows as never).onConflictDoNothing();
    } else if (key === "mediaImages") {
      // 商品、包裹这期间没了的（订单合并过、改过商品），图片挂在订单上
      const items = await aliveIds(tx, orderItems, values, "orderItemId");
      const boxes = await aliveIds(tx, packages, values, "packageId");
      for (const v of values) await tx.insert(table).values({ ...v, orderItemId: items.has(String(v.orderItemId)) ? v.orderItemId : null, packageId: boxes.has(String(v.packageId)) ? v.packageId : null } as never);
    } else if (key === "orderPackages" || key === "orderItemAllocations") {
      const [owner, ownerCol] = key === "orderPackages" ? ([orders, "orderId"] as const) : ([orderItems, "orderItemId"] as const);
      const owners = await aliveIds(tx, owner, values, ownerCol);
      const boxes = await aliveIds(tx, packages, values, "packageId");
      const keep = values.filter((v) => owners.has(String(v[ownerCol])) && boxes.has(String(v.packageId)));
      if (keep.length) await tx.insert(table).values(keep as never).onConflictDoNothing();
    } else if (key === "consolidationPackages") {
      // 箱子在这期间拆开了，就不挂回去。先查再插：插失败会让整个恢复回滚。
      const alive = await aliveBoxes(tx, values);
      const keep = values.filter((v) => alive.has(String(v.consolidationId)));
      if (keep.length) await tx.insert(table).values(keep as never).onConflictDoNothing();
    } else if (key === "packageLegs") {
      const alive = await aliveBoxes(tx, values);
      const rows = values.map((v) => (v.consolidationId && !alive.has(String(v.consolidationId)) ? { ...v, consolidationId: null } : v));
      await tx.insert(table).values(rows as never).onConflictDoNothing();
    } else {
      await tx.insert(table).values(values as never).onConflictDoNothing();
    }
  }
}

export type RestoreFailure = { id: string; title: string; reason: string };
/** 恢复成了，但有一处和删之前不一样，要告诉人。 */
export type RestoreNote = { id: string; title: string; note: string };

/** 说得清为什么不能恢复的。别的错是出了意外。 */
class NotYet extends Error {}

const named = (r: { title: string; trackingNo: string | null }) => `「${titleOf(r)}」${r.trackingNo ? `（${r.trackingNo}）` : ""}`;

/** 它的包裹还在最近删除的另一条里就不恢复，说清先恢复哪一单。返回已经没了的那几个。 */
async function goneBoxes(tx: Exec, r: TrashRow, payload: Payload, given: ReadonlyMap<string, unknown>): Promise<Set<string>> {
  const wanted = boxesWanted(payload).filter((id) => !given.has(id));
  const alive = await aliveIds(tx, packages, wanted.map((id) => ({ id })), "id");
  const missing = wanted.filter((id) => !alive.has(id));
  const holder = await holderOf(tx, missing, r.id);
  if (holder) throw new NotYet(`它的包裹跟着 ${named(holder)} 一起删的，还在最近删除里。先恢复那一单，或者一起勾上恢复`);
  return new Set(missing);
}

/** 这一单还有没取消的包裹吗 */
async function hasLiveBox(tx: Exec, orderId: string): Promise<boolean> {
  const live = await tx.select({ id: packages.id }).from(orderPackages).innerJoin(packages, eq(packages.id, orderPackages.packageId)).where(and(eq(orderPackages.orderId, orderId), ne(packages.stage, "cancelled"))).limit(1);
  return live.length > 0;
}

/** 合掉的单更早删掉的、已取消的包裹，单独恢复会挂到保留的单上：那张单没有还在走的包裹时，整单会跟着变成已取消。 */
async function checkCancelledBox(tx: AppDb, r: TrashRow, payload: Payload): Promise<void> {
  if (payload.packages?.find((p) => p.id === r.packageId)?.stage !== "cancelled") return;
  const from = await broughtBy(tx, r.id, r.orderId);
  if (!from) return;
  const [keep] = await tx.select({ status: orders.status }).from(orders).where(eq(orders.id, r.orderId));
  if (!keep || /已取消|cancel/i.test(keep.status)) return;
  if (!(await hasLiveBox(tx, r.orderId))) throw new NotYet(`这个包裹已取消，它原来的那张单合并进来了。单独恢复，整单会变成已取消。先恢复那一张${named(from)}，再恢复它`);
}

/** 合掉的单搬回来之前：后来又合进同一单的、拿着它东西的，都要先回来。 */
async function checkUnmerge(tx: Exec, r: TrashRow, undo: MergeUndo, given: ReadonlySet<string>): Promise<void> {
  const inside = undo.later.length ? await tx.select().from(deletedShipments).where(and(inTrash, inArray(deletedShipments.orderId, undo.later))) : [];
  const next = inside.find((m) => mergedLater(undo, m));
  if (next) throw new NotYet(`「${titleOf(next)}」是后来合进同一单的，动过它的东西。先恢复那一张，或者一起勾上恢复`);
  const holder = await holderOf(tx, movedAway(undo).filter((id) => !given.has(id)), r.id, undo.keepId);
  if (holder) throw new NotYet(`合并时搬走的东西，后来跟着 ${named(holder)} 一起删了。先恢复那一单，或者一起勾上恢复`);
}

/**
 * 恢复。包裹那一条要先有订单：订单若也在最近删除里（同一单最后一个包裹那条），自动一起恢复。
 * 每条单独成败：一条恢复不了不影响别的。
 */
export async function restoreTrash(
  db: AppDb,
  ids: string[],
  opts: { actor: string },
): Promise<{ ok: true; restored: TrashEntry[]; failed: RestoreFailure[]; notes: RestoreNote[] }> {
  const want = [...new Set((ids || []).filter(isUuid))].slice(0, TRASH_BATCH_MAX);
  const restored: TrashEntry[] = [];
  const failed: RestoreFailure[] = [];
  const notes: RestoreNote[] = [];
  if (!want.length) return { ok: true, restored, failed, notes };
  const now = Date.now();
  let rows = await db
    .select()
    .from(deletedShipments)
    .where(and(inArray(deletedShipments.id, want), inTrash))
    .orderBy(sql`${deletedShipments.deletedAt} DESC`, deletedShipments.id);
  // 订单在别的条目里：带上它。
  const needOrders = rows.filter((r) => !r.orderDeleted).map((r) => r.orderId);
  if (needOrders.length) {
    const holders = await db
      .select()
      .from(deletedShipments)
      .where(and(inArray(deletedShipments.orderId, needOrders), eq(deletedShipments.orderDeleted, true), inTrash));
    const have = new Set(rows.map((r) => r.id));
    rows = rows.concat(holders.filter((h) => !have.has(h.id)));
  }
  rows = inRestoreOrder(rows);
  for (const r of rows) {
    try {
      const said = await db.transaction(async (tx) => {
        const said: string[] = [];
        /** 本来的合并键，被别的单占着时先空着，记下来 */
        let heldKey: string | null = null;
        let given: Awaited<ReturnType<typeof handOverBoxes>> = { boxes: new Map(), rows: new Set() };
        // 前面恢复的那几张可能改过这一条（合并过的单要交接），重新读
        const [fresh] = await tx.select({ v: deletedShipments.payload, orderId: deletedShipments.orderId }).from(deletedShipments).where(eq(deletedShipments.id, r.id)).for("update");
        if (!fresh) throw new NotYet("已经恢复过了");
        r.orderId = fresh.orderId;
        let payload = (fresh.v || {}) as Payload;
        let undo = payload.merged?.[0];
        const [order] = await tx.select({ id: orders.id }).from(orders).where(eq(orders.id, r.orderId));
        if (r.orderDeleted) {
          if (order) throw new NotYet("看板上已经有这一单了");
          if (undo && (await tx.select({ id: orders.id }).from(orders).where(eq(orders.id, undo.keepId))).length) {
            given = await handOverBoxes(tx as unknown as AppDb, r, undo, payload);
            for (const no of given.boxes.values()) said.push(`它的包裹${no ? `（${no}）` : ""}还在最近删除里，恢复那一条就挂回来`);
            await checkUnmerge(tx, r, undo, given.rows);
            await settleBoxes(tx as unknown as AppDb, payload, undo);
            await beforeUnmerge(tx as unknown as AppDb, undo, r.deletedAt);
          }
          else if (undo) {
            const [into] = await tx.select({ title: deletedShipments.title }).from(deletedShipments).where(and(eq(deletedShipments.orderId, undo.keepId), eq(deletedShipments.orderDeleted, true), inTrash));
            if (into) throw new NotYet(`它合并到的那一单「${titleOf(into)}」也在最近删除里，先恢复那一单`);
            payload = withoutKeep(payload, undo.keepId);
            undo = undefined;
          }
          const mergeKey = payload.orders?.[0]?.mergeKey;
          heldKey = typeof mergeKey === "string" ? mergeKey : null;
          if (typeof mergeKey === "string" && mergeKey) {
            const [dupe] = await tx.select({ id: orders.id }).from(orders).where(eq(orders.mergeKey, mergeKey));
            // 合并后保留的那张占着这个合并键、又改过了：恢复的这张先不带，单子照样回来
            if (dupe && dupe.id === undo?.keepId) payload.orders![0]!.mergeKey = null;
            else if (dupe) {
              // 是合并时改成统一写法才撞上的：两张都在，列进「重复的订单」；能用回合并前的就用回。本来就一样的不恢复
              const before = await keyBeforeMerge(tx, r.orderId, mergeKey);
              if (before === undefined && !(await wasMerged(tx, dupe.id))) throw new NotYet("看板上已有同一订单（之后又录入过），没有恢复。要换回这一张，先删掉看板上那张，再恢复这一张");
              const taken = before ? (await tx.select({ id: orders.id }).from(orders).where(eq(orders.mergeKey, before))).length : 0;
              payload.orders![0]!.mergeKey = taken ? null : (before ?? null);
              said.push("看板上还有一张同一个订单号的，可以在「重复的订单」里合并");
            }
          }
        } else if (!order) {
          const [into] = await tx.select({ title: deletedShipments.title, trackingNo: deletedShipments.trackingNo }).from(deletedShipments).where(and(eq(deletedShipments.orderId, r.orderId), eq(deletedShipments.orderDeleted, true), inTrash));
          throw new NotYet(into ? `它的订单在 ${named(into)} 那一条里，那一条没有恢复成` : "所属订单已经不在了");
        }
        if (r.packageId && payload.packages?.length) {
          const [pkg] = await tx.select({ id: packages.id }).from(packages).where(eq(packages.id, r.packageId));
          if (pkg) throw new NotYet("这个包裹已经在看板上了");
          if (!r.orderDeleted) await checkCancelledBox(tx as unknown as AppDb, r, payload);
        }
        const gone = await goneBoxes(tx, r, payload, given.boxes);
        if (payload.orderPackages?.some((l) => gone.has(String(l.packageId)))) said.push("包裹已经不在了，没有挂上");
        const before = r.orderDeleted ? payload : await rememberLinks(tx as unknown as AppDb, r, payload);
        // 包裹在最近删除里的时候，这一单重算过状态的（和现在算出来的一样），包裹回来了再算一次；没算过的还是删之前的，不动
        const settled = !r.orderDeleted && (await isSettled(tx as unknown as AppDb, r.orderId));
        await knowTwins(tx as unknown as AppDb, r.orderId, r.id);
        if (undo) payload = { ...payload, orderItemAllocations: await keepResaved(tx as unknown as AppDb, undo, payload, r.deletedAt) };
        await insertPayload(tx, await fitAllocations(tx, r, payload));
        await sitBack(tx, payload.seats ?? []);
        // 先记下「恢复了」：下面重算状态要看哪几张还合着
        const diff = { trashId: r.id, orderId: r.orderId, packageId: r.packageId, ...(r.orderDeleted ? { heldKey } : {}) };
        const [record] = await tx.insert(auditLogs).values({
          actor: opts.actor,
          action: "shipment.restore",
          objectType: r.packageId ? "package" : "order",
          objectId: r.packageId || r.orderId,
          summary: `恢复运单${named(r)}`,
          diff,
        }).returning({ id: auditLogs.id });
        if (undo) {
          said.push(...(await afterUnmerge(tx as unknown as AppDb, undo, payload, r.deletedAt)));
          const boxes = await aliveIds(tx, packages, undo.lastEvents, "objectId");
          await insertPayload(tx, { stockUnits: undo.replaced, events: undo.lastEvents.filter((e) => e.objectType === "order" || boxes.has(String(e.objectId))) });
          const units = await aliveIds(tx, stockUnits, undo.moves ?? [], "stockUnitId");
          await insertPayload(tx, { stockMoves: undo.moves?.filter((m) => units.has(String(m.stockUnitId))) });
        }
        // 拆合并时按当时在的包裹重算过状态：包裹后回来的，再算一次
        const linked = [...new Set([r.orderId, ...(payload.orderPackages ?? []).map((l) => String(l.orderId))])];
        if (!r.orderDeleted) {
          if (r.packageId && (await wasMerged(tx, r.orderId))) said.push(...(await takeInBox(tx as unknown as AppDb, { id: r.id, orderId: r.orderId, packageId: r.packageId }, before, new Date())));
          for (const id of linked) if ((settled && id === r.orderId) || (await wasMerged(tx, id)) || (await sharesMerged(tx, id))) await refreshOrderStatus(tx as unknown as AppDb, id);
        }
        for (const id of undo ? [...linked, undo.keepId] : linked) await reviveShared(tx as unknown as AppDb, id);
        await dropSpareMarks(tx, undo ? [...linked, undo.keepId] : linked);
        if (r.orderDeleted) await refillKeys(tx as unknown as AppDb, r.orderId, heldKey);
        await tx.delete(deletedShipments).where(eq(deletedShipments.id, r.id));
        if (said.length) await tx.update(auditLogs).set({ diff: { ...diff, notes: said } }).where(eq(auditLogs.id, record!.id));
        return said;
      });
      restored.push(toEntry(r, now));
      notes.push(...said.map((note) => ({ id: r.id, title: titleOf(r), note })));
    } catch (err) {
      if (!(err instanceof NotYet)) console.error("[最近删除] 恢复出错", err instanceof Error ? err.message : err);
      failed.push({ id: r.id, title: titleOf(r), reason: err instanceof NotYet ? err.message : "没恢复成功，这一单原样留在最近删除里，可以再试一次" });
    }
  }
  return { ok: true, restored, failed, notes };
}

/**
 * 永久删除（ids 为空 = 清空全部）。删掉带订单的那条时，同一单还在最近删除里的包裹条目
 * 已经没法恢复，一起清掉。keepBill 且订单删了的那条留个空壳给账单。
 * 别的单要靠它才恢复得了的不能先清：合在它里面的，或者比它先合、又被它动过东西的。人点的拒绝并说清，到期的等它们一起到期。
 */
export async function purgeTrash(
  db: AppDb,
  ids: string[] | "all",
  opts: { actor: string; reason?: "user" | "expired"; now?: Date },
): Promise<{ ok: true; purged: number } | { ok: false; status: number; message: string }> {
  let rows: TrashRow[];
  if (ids === "all") {
    rows = await db.select().from(deletedShipments).where(inTrash);
  } else if (opts.reason === "expired") {
    rows = await db
      .select()
      .from(deletedShipments)
      .where(and(inTrash, sql`${deletedShipments.purgeAt} <= ${(opts.now || new Date()).toISOString()}`));
  } else {
    const want = [...new Set(ids.filter(isUuid))];
    if (!want.length) return { ok: true, purged: 0 };
    rows = await db.select().from(deletedShipments).where(and(inTrash, inArray(deletedShipments.id, want)));
    const orderIds = rows.filter((r) => r.orderDeleted).map((r) => r.orderId);
    if (orderIds.length) {
      const siblings = await db
        .select()
        .from(deletedShipments)
        .where(and(inTrash, inArray(deletedShipments.orderId, orderIds)));
      const have = new Set(rows.map((r) => r.id));
      rows = rows.concat(siblings.filter((s) => !have.has(s.id)));
    }
  }
  if (ids !== "all" && rows.length) {
    const inside = await db.select().from(deletedShipments).where(and(inTrash, sql`${deletedShipments.payload} ? 'merged'`));
    const waiting = (r: TrashRow) => inside.filter((m) => {
      const undo = undoOf(m)!;
      return (undo.keepId === r.orderId || mergedLater(undo, r)) && !rows.some((x) => x.id === m.id);
    });
    if (opts.reason === "expired") {
      // 等的那张自己也可能合着别的，一层一层往外等
      for (let n = -1; n !== rows.length; ) {
        n = rows.length;
        rows = rows.filter((r) => !waiting(r).length);
      }
    } else {
      const held = rows.find((r) => r.orderDeleted && waiting(r).length);
      if (held) {
        const others = waiting(held);
        const names = others.slice(0, 3).map((m) => `「${titleOf(m)}」`).join("、");
        return { ok: false, status: 409, message: `没有删：合掉的 ${names}${others.length > 3 ? ` 等 ${others.length} 张` : ""}要靠「${titleOf(held)}」才恢复得了。要留着，就一起勾上恢复；都不要了，就一起勾上永久删除。` };
      }
    }
  }
  if (!rows.length) return { ok: true, purged: 0 };
  await db.transaction(async (tx) => {
    // 刚查完可能又被恢复了、交接过：以锁住时的为准
    rows = await tx.select().from(deletedShipments).where(and(inTrash, inArray(deletedShipments.id, rows.map((r) => r.id)))).orderBy(deletedShipments.id).for("update");
    if (!rows.length) return;
    const purging = new Set(rows.map((r) => r.id));
    for (const r of rows) {
      const payload = (r.payload ?? {}) as Payload;
      if (payload.merged?.[0]) await settleMerge(tx as unknown as AppDb, payload.merged[0], payload, purging);
      else if (!r.orderDeleted && r.packageId) await rememberLost(tx as unknown as AppDb, r.orderId, r.packageId, payload, purging);
    }
    const keep = rows.filter((r) => r.orderDeleted && r.keepBill && r.bill).map((r) => r.id);
    const drop = rows.filter((r) => !keep.includes(r.id)).map((r) => r.id);
    if (keep.length) {
      await tx.update(deletedShipments).set({ state: "purged", payload: null }).where(inArray(deletedShipments.id, keep));
    }
    if (drop.length) await tx.delete(deletedShipments).where(inArray(deletedShipments.id, drop));
    await tx.insert(auditLogs).values({
      actor: opts.actor,
      action: opts.reason === "expired" ? "shipment.purge_expired" : "shipment.purge",
      objectType: "deleted_shipments",
      summary:
        opts.reason === "expired"
          ? `最近删除：${rows.length} 个运单已满 ${TRASH_DAYS} 天，永久清除`
          : `最近删除：永久删除 ${rows.length} 个运单${ids === "all" ? "（清空全部）" : ""}`,
      diff: { ids: rows.map((r) => r.id) },
    });
  });
  return { ok: true, purged: rows.length };
}

export function purgeExpiredTrash(db: AppDb, now = new Date()) {
  return purgeTrash(db, [], { actor: "system", reason: "expired", now });
}

/** 启动时清一次到期的，之后每 6 小时一次。 */
export function startTrashPurger(db: AppDb): { stop(): void } {
  const run = () =>
    void purgeExpiredTrash(db).catch((err) => console.error("[最近删除] 到期清理失败", err instanceof Error ? err.message : err));
  run();
  const timer = setInterval(run, 6 * 3_600_000);
  timer.unref?.();
  return { stop: () => clearInterval(timer) };
}

/** 账单仍计入的已删订单（没勾「同时删除关联的账单记录」的）。 */
export async function billKeptOrders(db: AppDb): Promise<Record<string, unknown>[]> {
  const rows = await db
    .select({ bill: deletedShipments.bill })
    .from(deletedShipments)
    .where(and(eq(deletedShipments.orderDeleted, true), eq(deletedShipments.keepBill, true)));
  return rows.map((r) => r.bill).filter((b): b is Record<string, unknown> => Boolean(b && b.id));
}
