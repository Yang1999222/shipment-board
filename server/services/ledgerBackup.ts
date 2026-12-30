/**
 * Consistency export / import of the formal ledger (orders, packages, events…).
 * Used for restore drills independent of copying the raw PGlite directory.
 */
import { eq, getTableColumns, gte, or } from "drizzle-orm";
import type { PgTable } from "drizzle-orm/pg-core";
import type { AppDb } from "../db/client.ts";
import {
  auditLogs,
  consolidations,
  consolidationPackages,
  costEntries,
  events,
  notionImportRows,
  notionMirrors,
  orderItemAllocations,
  orderItems,
  orderPackages,
  orders,
  packageLegs,
  packages,
  reviewItems,
  sourceRecords,
  syncRuns,
  tasks,
  taskLinks,
  taskExternals,
  mailMarks,
  mailSenderRules,
  mailCoverage,
  packageForwarding,
  packageInbound,
  tags,
  orderTags,
  categories,
  orderCategories,
  forwardingWarehouses,
  productPresets,
  mediaImages,
  deletedShipments,
  aiSummaries,
  brands,
  listings,
  marketPrices,
  saleLines,
  sales,
  salesChannels,
  salesImportBatches,
  stockMoves,
  stockSettings,
  stockUnits,
} from "../db/schema.ts";

/** v3.1 进销存（迁移 0028）的表，按插回去的顺序（被引用的在前）。旧备份没有 `stock` 这一节。 */
const STOCK_TABLES = {
  stockSettings,
  brands,
  salesChannels,
  listings,
  stockUnits,
  stockMoves,
  salesImportBatches,
  sales,
  saleLines,
  marketPrices,
  aiSummaries,
} as const satisfies Record<string, PgTable>;
type StockTables = typeof STOCK_TABLES;
type StockPayload = { [K in keyof StockTables]?: StockTables[K]["$inferSelect"][] };
const INSERT_CHUNK = 500;

export const LEDGER_BACKUP_VERSION = 1 as const;

export type LedgerBackupPayload = {
  version: typeof LEDGER_BACKUP_VERSION;
  exportedAt: string;
  orders: (typeof orders.$inferSelect)[];
  orderItems: (typeof orderItems.$inferSelect)[];
  packages: (typeof packages.$inferSelect)[];
  packageLegs?: (typeof packageLegs.$inferSelect)[];
  orderPackages: (typeof orderPackages.$inferSelect)[];
  orderItemAllocations?: (typeof orderItemAllocations.$inferSelect)[];
  events: (typeof events.$inferSelect)[];
  sourceRecords: (typeof sourceRecords.$inferSelect)[];
  tasks: (typeof tasks.$inferSelect)[];
  /** v2.8.0；旧备份没有 */
  taskLinks?: (typeof taskLinks.$inferSelect)[];
  /** 待办对接的对应表；旧备份没有 */
  taskExternals?: (typeof taskExternals.$inferSelect)[];
  /** v3.15 收到的邮件：标记、记住的发件人、哪几天读过；旧备份没有 */
  mailMarks?: (typeof mailMarks.$inferSelect)[];
  mailSenderRules?: (typeof mailSenderRules.$inferSelect)[];
  mailCoverage?: (typeof mailCoverage.$inferSelect)[];
  /** v2.9.0；旧备份没有 */
  packageForwarding?: (typeof packageForwarding.$inferSelect)[];
  packageInbound?: (typeof packageInbound.$inferSelect)[];
  /** v2.37.0 标签与分类（旧备份没有） */
  tags?: (typeof tags.$inferSelect)[];
  orderTags?: (typeof orderTags.$inferSelect)[];
  /** v2.47.0 货物分类（旧备份没有） */
  categories?: (typeof categories.$inferSelect)[];
  orderCategories?: (typeof orderCategories.$inferSelect)[];
  /** v2.18.0；旧备份没有 */
  forwardingWarehouses?: (typeof forwardingWarehouses.$inferSelect)[];
  /** v2.28.0 常用商品；旧备份没有 */
  productPresets?: (typeof productPresets.$inferSelect)[];
  /** v2.31.0 最近删除；旧备份没有 */
  deletedShipments?: (typeof deletedShipments.$inferSelect)[];
  /** v2.13.0；旧备份没有。图片字节写成 base64 */
  mediaImages?: BackupImage[];
  reviewItems: (typeof reviewItems.$inferSelect)[];
  consolidations: (typeof consolidations.$inferSelect)[];
  consolidationPackages: (typeof consolidationPackages.$inferSelect)[];
  /** v3 费用；旧备份没有 */
  costEntries?: (typeof costEntries.$inferSelect)[];
  /** v3.1 进销存；旧备份没有 */
  stock?: StockPayload;
  notionMirrors: (typeof notionMirrors.$inferSelect)[];
  notionImportRows: (typeof notionImportRows.$inferSelect)[];
  syncRuns: (typeof syncRuns.$inferSelect)[];
  auditLogs: (typeof auditLogs.$inferSelect)[];
};

type BackupImage = Omit<typeof mediaImages.$inferSelect, "data" | "thumb"> & { data: string; thumb: string | null };

const b64 = (u: Uint8Array) => Buffer.from(u).toString("base64");

async function exportStock(db: AppDb): Promise<StockPayload> {
  const out: Record<string, unknown[]> = {};
  for (const [key, table] of Object.entries(STOCK_TABLES)) out[key] = await db.select().from(table as PgTable);
  return out as StockPayload;
}

async function importStock(db: AppDb, stock: StockPayload) {
  // 新库自带的设置和渠道（闲鱼、淘宝、京东）换成备份里的，编号要对得上
  if (stock.stockSettings?.length) await db.delete(stockSettings);
  if (stock.salesChannels?.length) await db.delete(salesChannels);
  for (const [key, table] of Object.entries(STOCK_TABLES) as [keyof StockTables, PgTable][]) {
    const times = Object.entries(getTableColumns(table)).filter(([, c]) => c.getSQLType().startsWith("timestamp")).map(([k]) => k);
    const rows = ((stock[key] ?? []) as Record<string, unknown>[]).map((row) => ({ ...row, ...Object.fromEntries(times.map((k) => [k, asDate(row[k])])) }));
    for (let i = 0; i < rows.length; i += INSERT_CHUNK) await db.insert(table).values(rows.slice(i, i + INSERT_CHUNK) as never);
  }
}

export async function exportLedgerBackup(
  db: AppDb,
): Promise<LedgerBackupPayload> {
  const [
    orderRows,
    itemRows,
    packageRows,
    legRows,
    linkRows,
    allocRows,
    eventRows,
    sourceRows,
    taskRows,
    taskLinkRows,
    forwardingRows,
    inboundRows,
    tagRows,
    orderTagRows,
    categoryRows,
    orderCategoryRows,
    warehouseRows,
    presetRows,
    trashRows,
    imageRows,
    reviewRows,
    consolidationRows,
    consolidationLinkRows,
    costRows,
    mirrorRows,
    importRows,
    runRows,
    auditRows,
  ] = await Promise.all([
    db.select().from(orders),
    db.select().from(orderItems),
    db.select().from(packages),
    db.select().from(packageLegs),
    db.select().from(orderPackages),
    db.select().from(orderItemAllocations),
    db.select().from(events),
    db.select().from(sourceRecords),
    db.select().from(tasks),
    db.select().from(taskLinks),
    db.select().from(packageForwarding),
    db.select().from(packageInbound),
    db.select().from(tags),
    db.select().from(orderTags),
    db.select().from(categories),
    db.select().from(orderCategories),
    db.select().from(forwardingWarehouses),
    db.select().from(productPresets),
    db.select().from(deletedShipments),
    db.select().from(mediaImages),
    db.select().from(reviewItems),
    db.select().from(consolidations),
    db.select().from(consolidationPackages),
    db.select().from(costEntries),
    db.select().from(notionMirrors),
    db.select().from(notionImportRows),
    db.select().from(syncRuns),
    db.select().from(auditLogs),
  ]);
  const stock = await exportStock(db);

  return {
    version: LEDGER_BACKUP_VERSION,
    taskExternals: await db.select().from(taskExternals),
    mailMarks: await db.select().from(mailMarks),
    mailSenderRules: await db.select().from(mailSenderRules),
    mailCoverage: await db.select().from(mailCoverage),
    exportedAt: new Date().toISOString(),
    orders: orderRows,
    orderItems: itemRows,
    packages: packageRows,
    packageLegs: legRows,
    orderPackages: linkRows,
    orderItemAllocations: allocRows,
    events: eventRows,
    sourceRecords: sourceRows,
    tasks: taskRows,
    taskLinks: taskLinkRows,
    packageForwarding: forwardingRows,
    packageInbound: inboundRows,
    tags: tagRows,
    orderTags: orderTagRows,
    categories: categoryRows,
    orderCategories: orderCategoryRows,
    forwardingWarehouses: warehouseRows,
    productPresets: presetRows,
    deletedShipments: trashRows,
    mediaImages: imageRows.map((r) => ({ ...r, data: b64(r.data), thumb: r.thumb ? b64(r.thumb) : null })),
    reviewItems: reviewRows,
    consolidations: consolidationRows,
    consolidationPackages: consolidationLinkRows,
    costEntries: costRows,
    stock,
    notionMirrors: mirrorRows,
    notionImportRows: importRows,
    syncRuns: runRows,
    auditLogs: auditRows,
  };
}

function asDate(value: unknown): Date | null {
  if (value == null) return null;
  if (value instanceof Date) return value;
  const d = new Date(String(value));
  return Number.isNaN(d.getTime()) ? null : d;
}

/** Import into an empty (or wiped) database. Does not delete existing rows. */
export async function importLedgerBackup(
  db: AppDb,
  payload: LedgerBackupPayload,
) {
  if (payload.version !== LEDGER_BACKUP_VERSION) {
    throw new Error(`不支持的备份版本：${payload.version}`);
  }

  if (payload.orders.length) {
    await db.insert(orders).values(
      payload.orders.map((row) => ({
        ...row,
        orderedAt: asDate(row.orderedAt),
        createdAt: asDate(row.createdAt) || new Date(),
        updatedAt: asDate(row.updatedAt) || new Date(),
      })),
    );
  }
  if (payload.packages.length) {
    await db.insert(packages).values(
      payload.packages.map((row) => ({
        ...row,
        createdAt: asDate(row.createdAt) || new Date(),
        updatedAt: asDate(row.updatedAt) || new Date(),
      })),
    );
  }
  if (payload.orderItems.length) {
    await db.insert(orderItems).values(payload.orderItems);
  }
  const legs = payload.packageLegs || [];
  if (legs.length) {
    await db.insert(packageLegs).values(
      legs.map((row) => ({
        ...row,
        closedAt: asDate(row.closedAt),
        createdAt: asDate(row.createdAt) || new Date(),
        updatedAt: asDate(row.updatedAt) || new Date(),
      })),
    );
  }
  if (payload.orderPackages.length) {
    await db.insert(orderPackages).values(
      payload.orderPackages.map((row) => ({
        ...row,
        createdAt: asDate(row.createdAt) || new Date(),
      })),
    );
  }
  const allocs = payload.orderItemAllocations || [];
  if (allocs.length) {
    await db.insert(orderItemAllocations).values(
      allocs.map((row) => ({
        ...row,
        createdAt: asDate(row.createdAt) || new Date(),
      })),
    );
  }
  if (payload.consolidations.length) {
    await db.insert(consolidations).values(
      payload.consolidations.map((row) => ({
        ...row,
        shippedAt: asDate(row.shippedAt),
        createdAt: asDate(row.createdAt) || new Date(),
      })),
    );
  }
  if (payload.consolidationPackages.length) {
    await db.insert(consolidationPackages).values(payload.consolidationPackages);
  }
  if (payload.costEntries?.length) {
    await db.insert(costEntries).values(
      payload.costEntries.map((row) => ({
        ...row,
        paidAt: asDate(row.paidAt) || new Date(),
        createdAt: asDate(row.createdAt) || new Date(),
      })),
    );
  }
  if (payload.stock) await importStock(db, payload.stock);
  if (payload.sourceRecords.length) {
    await db.insert(sourceRecords).values(
      payload.sourceRecords.map((row) => ({
        ...row,
        receivedAt: asDate(row.receivedAt) || new Date(),
      })),
    );
  }
  if (payload.events.length) {
    await db.insert(events).values(
      payload.events.map((row) => ({
        ...row,
        occurredAt: asDate(row.occurredAt) || new Date(),
        receivedAt: asDate(row.receivedAt) || new Date(),
      })),
    );
  }
  if (payload.tasks.length) {
    await db.insert(tasks).values(
      payload.tasks.map((row) => ({
        ...row,
        dueAt: asDate(row.dueAt),
        createdAt: asDate(row.createdAt) || new Date(),
        completedAt: asDate(row.completedAt),
      })),
    );
  }
  if (payload.mailMarks?.length) await db.insert(mailMarks).values(payload.mailMarks.map((row) => ({ ...row, markedAt: asDate(row.markedAt) || new Date() })));
  if (payload.mailSenderRules?.length) await db.insert(mailSenderRules).values(payload.mailSenderRules.map((row) => ({ ...row, createdAt: asDate(row.createdAt) || new Date() })));
  if (payload.mailCoverage?.length) await db.insert(mailCoverage).values(payload.mailCoverage.map((row) => ({ ...row, fromAt: asDate(row.fromAt)!, toAt: asDate(row.toAt)!, readAt: asDate(row.readAt) || new Date() })));
  if (payload.taskLinks?.length) {
    await db.insert(taskLinks).values(
      payload.taskLinks.map((row) => ({
        ...row,
        modifiedAt: asDate(row.modifiedAt),
        createdAt: asDate(row.createdAt) || new Date(),
      })),
    );
  }
  if (payload.taskExternals?.length) {
    await db.insert(taskExternals).values(
      payload.taskExternals.map((row) => ({ ...row, boardDueAt: asDate(row.boardDueAt), createdAt: asDate(row.createdAt) || new Date() })),
    );
  }
  if (payload.packageForwarding?.length) {
    await db.insert(packageForwarding).values(
      payload.packageForwarding.map((row) => ({
        ...row,
        updatedAt: asDate(row.updatedAt) || new Date(),
      })),
    );
  }
  if (payload.packageInbound?.length) {
    await db.insert(packageInbound).values(
      payload.packageInbound.map((row) => ({
        ...row,
        inboundAt: asDate(row.inboundAt),
        updatedAt: asDate(row.updatedAt) || new Date(),
      })),
    );
  }
  if (payload.tags?.length) {
    await db.insert(tags).values(
      payload.tags.map((row) => ({
        ...row,
        createdAt: asDate(row.createdAt) || new Date(),
        updatedAt: asDate(row.updatedAt) || new Date(),
      })),
    );
  }
  if (payload.orderTags?.length) {
    await db.insert(orderTags).values(
      payload.orderTags.map((row) => ({
        ...row,
        createdAt: asDate(row.createdAt) || new Date(),
      })),
    );
  }
  if (payload.categories?.length) {
    // 一级先进（二级引用一级）
    const rows = [...payload.categories].sort((a, b) => Number(Boolean(a.parentId)) - Number(Boolean(b.parentId)));
    await db.insert(categories).values(
      rows.map((row) => ({
        ...row,
        createdAt: asDate(row.createdAt) || new Date(),
        updatedAt: asDate(row.updatedAt) || new Date(),
      })),
    );
  }
  if (payload.orderCategories?.length) {
    await db.insert(orderCategories).values(
      payload.orderCategories.map((row) => ({
        ...row,
        updatedAt: asDate(row.updatedAt) || new Date(),
      })),
    );
  }
  if (payload.forwardingWarehouses?.length) {
    await db.insert(forwardingWarehouses).values(
      payload.forwardingWarehouses.map((row) => ({
        ...row,
        createdAt: asDate(row.createdAt) || new Date(),
        updatedAt: asDate(row.updatedAt) || new Date(),
      })),
    );
  }
  if (payload.productPresets?.length) {
    await db.insert(productPresets).values(
      payload.productPresets.map((row) => ({
        ...row,
        lastUsedAt: asDate(row.lastUsedAt) || new Date(),
        createdAt: asDate(row.createdAt) || new Date(),
      })),
    );
  }
  for (const row of payload.deletedShipments || []) {
    // 一条一条：payload 里可能带图片。
    await db.insert(deletedShipments).values({
      ...row,
      deletedAt: asDate(row.deletedAt) || new Date(),
      purgeAt: asDate(row.purgeAt) || new Date(),
    });
  }
  for (const row of payload.mediaImages || []) {
    // 一张一条：图片大，合成一条 INSERT 会很占内存。
    await db.insert(mediaImages).values({
      ...row,
      data: Buffer.from(row.data, "base64"),
      thumb: row.thumb ? Buffer.from(row.thumb, "base64") : null,
      createdAt: asDate(row.createdAt) || new Date(),
    });
  }
  if (payload.reviewItems.length) {
    await db.insert(reviewItems).values(
      payload.reviewItems.map((row) => ({
        ...row,
        resolvedAt: asDate(row.resolvedAt),
        createdAt: asDate(row.createdAt) || new Date(),
      })),
    );
  }
  if (payload.notionMirrors.length) {
    await db.insert(notionMirrors).values(
      payload.notionMirrors.map((row) => ({
        ...row,
        lastSyncedAt: asDate(row.lastSyncedAt),
        // v2.17.0：从 JSON 文件读回来时这两个也是文字，要转回时间。
        leaseExpiresAt: asDate(row.leaseExpiresAt),
        nextAttemptAt: asDate(row.nextAttemptAt),
        createdAt: asDate(row.createdAt) || new Date(),
        updatedAt: asDate(row.updatedAt) || new Date(),
      })),
    );
  }
  if (payload.notionImportRows.length) {
    await db.insert(notionImportRows).values(
      payload.notionImportRows.map((row) => ({
        ...row,
        createdAt: asDate(row.createdAt) || new Date(),
      })),
    );
  }
  if (payload.syncRuns.length) {
    await db.insert(syncRuns).values(
      payload.syncRuns.map((row) => ({
        ...row,
        startedAt: asDate(row.startedAt) || new Date(),
        finishedAt: asDate(row.finishedAt),
      })),
    );
  }
  if (payload.auditLogs.length) {
    await db.insert(auditLogs).values(
      payload.auditLogs.map((row) => ({
        ...row,
        createdAt: asDate(row.createdAt) || new Date(),
      })),
    );
  }

  return {
    orders: payload.orders.length,
    packages: payload.packages.length,
    packageLegs: (payload.packageLegs || []).length,
    orderItemAllocations: (payload.orderItemAllocations || []).length,
    events: payload.events.length,
  };
}

export async function spotCheckLedger(
  db: AppDb,
  orderId: string,
): Promise<{
  order: typeof orders.$inferSelect | null;
  packageCount: number;
  eventCount: number;
  mirror: typeof notionMirrors.$inferSelect | null;
}> {
  const [order] = await db.select().from(orders).where(eq(orders.id, orderId));
  const links = await db
    .select()
    .from(orderPackages)
    .where(eq(orderPackages.orderId, orderId));
  let eventCount = 0;
  for (const link of links) {
    const ev = await db
      .select()
      .from(events)
      .where(eq(events.objectId, link.packageId));
    eventCount += ev.length;
  }
  const [mirror] = await db
    .select()
    .from(notionMirrors)
    .where(eq(notionMirrors.orderId, orderId));
  return {
    order: order || null,
    packageCount: links.length,
    eventCount,
    mirror: mirror || null,
  };
}

/**
 * T16: export rows created/updated since a cutover timestamp for rollback drills.
 * Does not auto-replay onto a pre-cutover backup — that remains an ops step.
 */
export async function exportLedgerDeltaSince(db: AppDb, sinceIso: string) {
  const since = asDate(sinceIso);
  if (!since) {
    return { ok: false as const, message: "since 必须是有效 ISO 时间" };
  }

  const orderRows = await db
    .select()
    .from(orders)
    .where(or(gte(orders.createdAt, since), gte(orders.updatedAt, since)));
  const orderIds = new Set(orderRows.map((o) => o.id));

  const packageRows = await db
    .select()
    .from(packages)
    .where(or(gte(packages.createdAt, since), gte(packages.updatedAt, since)));
  const packageIds = new Set(packageRows.map((p) => p.id));

  const allLinks = await db.select().from(orderPackages);
  const linkRows = allLinks.filter(
    (l) => orderIds.has(l.orderId) || packageIds.has(l.packageId),
  );
  for (const l of linkRows) {
    orderIds.add(l.orderId);
    packageIds.add(l.packageId);
  }

  // Expand orders/packages referenced by links but outside the time window.
  const extraOrderIds = [...orderIds].filter(
    (id) => !orderRows.some((o) => o.id === id),
  );
  if (extraOrderIds.length) {
    for (const id of extraOrderIds) {
      const [row] = await db.select().from(orders).where(eq(orders.id, id));
      if (row) orderRows.push(row);
    }
  }
  const extraPkgIds = [...packageIds].filter(
    (id) => !packageRows.some((p) => p.id === id),
  );
  if (extraPkgIds.length) {
    for (const id of extraPkgIds) {
      const [row] = await db.select().from(packages).where(eq(packages.id, id));
      if (row) packageRows.push(row);
    }
  }

  const itemRows = (
    await db.select().from(orderItems)
  ).filter((i) => orderIds.has(i.orderId));

  const allLegs = await db.select().from(packageLegs);
  const legRows = allLegs.filter(
    (l) =>
      packageIds.has(l.packageId) ||
      (asDate(l.updatedAt) != null && (asDate(l.updatedAt) as Date) >= since) ||
      (asDate(l.createdAt) != null && (asDate(l.createdAt) as Date) >= since),
  );
  for (const leg of legRows) packageIds.add(leg.packageId);

  const allAllocs = await db.select().from(orderItemAllocations);
  const allocRows = allAllocs.filter(
    (a) =>
      packageIds.has(a.packageId) ||
      itemRows.some((i) => i.id === a.orderItemId) ||
      (asDate(a.createdAt) != null && (asDate(a.createdAt) as Date) >= since),
  );

  const eventRows = (
    await db.select().from(events)
  ).filter(
    (e) =>
      (e.objectType === "package" && packageIds.has(e.objectId)) ||
      (asDate(e.receivedAt) != null && (asDate(e.receivedAt) as Date) >= since),
  );

  const auditRows = await db
    .select()
    .from(auditLogs)
    .where(gte(auditLogs.createdAt, since));

  const reviewRows = (
    await db.select().from(reviewItems)
  ).filter((r) => {
    const created = asDate(r.createdAt);
    return created != null && created >= since;
  });

  return {
    ok: true as const,
    since: since.toISOString(),
    exportedAt: new Date().toISOString(),
    counts: {
      orders: orderRows.length,
      packages: packageRows.length,
      packageLegs: legRows.length,
      orderItems: itemRows.length,
      orderPackages: linkRows.length,
      orderItemAllocations: allocRows.length,
      events: eventRows.length,
      reviewItems: reviewRows.length,
      auditLogs: auditRows.length,
    },
    delta: {
      orders: orderRows,
      packages: packageRows,
      packageLegs: legRows,
      orderItems: itemRows,
      orderPackages: linkRows,
      orderItemAllocations: allocRows,
      events: eventRows,
      reviewItems: reviewRows,
      auditLogs: auditRows,
    },
  };
}
