/**
 * 库存账要看的几张大表：整张读进来，没写过就一直用这份（server/db/keep.ts）。
 * 对账和拼件都从这里取，改一单时只重读改到的表。给出去的是同一份，不要改里面的行。
 */
import { asc, sql } from "drizzle-orm";
import type { AppDb } from "../../db/client.ts";
import { itemOrder } from "../../db/itemOrder.ts";
import { jsonRows, type JsonRow } from "../../db/jsonRows.ts";
import { keep } from "../../db/keep.ts";
import { orderItems, orderPackages, orders, packages, stockUnits } from "../../db/schema.ts";
import { isSplit } from "../../../shared/domain/parcels.ts";
import { isApart } from "../../../shared/domain/stock.ts";

const UNIT = {
  id: stockUnits.id, orderItemId: stockUnits.orderItemId, seq: stockUnits.seq, packageId: stockUnits.packageId, place: stockUnits.place, saleState: stockUnits.saleState,
  itemCostCny: stockUnits.itemCostCny, feesCny: stockUnits.feesCny, costCny: stockUnits.costCny, costApprox: stockUnits.costApprox, feesByCount: stockUnits.feesByCount,
  needsCheck: stockUnits.needsCheck, surplus: stockUnits.surplus, brandId: stockUnits.brandId, brandSource: stockUnits.brandSource, listingId: stockUnits.listingId,
  receivedAt: stockUnits.receivedAt, listedAt: stockUnits.listedAt, rowVersion: stockUnits.rowVersion,
};
export type StockUnitRow = JsonRow<typeof UNIT>;

export const unitRows = (db: AppDb): Promise<readonly StockUnitRow[]> => keep(db, "stock_units", ["stock_units"], () => jsonRows(db, stockUnits, UNIT));

/** 按建单时间（到毫秒）、编号排：摊费用的零头照这个先后给 */
export const orderRows = (db: AppDb) =>
  keep(db, "orders", ["orders"], () =>
    jsonRows(db, orders, {
      id: orders.id, orderNo: orders.orderNo, platform: orders.platform, accountKey: orders.accountKey, status: orders.status, orderedAt: orders.orderedAt, createdAt: orders.createdAt, amount: orders.amount, currency: orders.currency,
      fxRate: orders.fxRate, expected: orders.expectedDeliveryDate, systemEta: orders.systemEta, locks: orders.fieldLocks,
    }, { orderBy: sql`date_trunc('milliseconds', ${orders.createdAt}), ${orders.id}` }));

/** 一单里先填的在前（`at` 是第几个填的）。摊钱的零头不看这个先后，对账自己按编号排 */
export const itemRows = (db: AppDb) =>
  keep(db, "order_items", ["order_items"], async () =>
    (await jsonRows(db, orderItems, {
      id: orderItems.id, orderId: orderItems.orderId, name: orderItems.name, quantity: orderItems.quantity, unitPrice: orderItems.unitPrice, sku: orderItems.sku, cancelled: orderItems.cancelled, at: orderItems.seq,
      // raw 整个搬出来太大，只要「分开买」「分过包裹」两个记号
      apart: sql<unknown>`${orderItems.raw}->'apart'`, split: sql<unknown>`${orderItems.raw}->'split'`,
    }, { orderBy: sql.join([...itemOrder], sql`, `) })).map((r) => ({ ...r, apart: isApart(r), split: isSplit(r, r.orderId) })));

export const packageRows = (db: AppDb) =>
  keep(db, "packages", ["packages"], () =>
    jsonRows(db, packages, { id: packages.id, stage: packages.stage, carrier: packages.carrier, trackingNo: packages.trackingNo, summary: packages.latestSummary, expected: packages.expectedDeliveryDate }));

/** 哪单有哪些包裹，先关联的在前 */
export const linkRows = (db: AppDb) =>
  keep(db, "order_packages", ["order_packages"], () => jsonRows(db, orderPackages, { orderId: orderPackages.orderId, packageId: orderPackages.packageId }, { orderBy: sql`${asc(orderPackages.createdAt)}, ${asc(orderPackages.packageId)}` }));
