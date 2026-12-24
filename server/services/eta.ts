/**
 * 预计送达（v2.19.0，Stitch「运单详情 · 已手动设定预计日期」）。
 *
 * - 手动设定 = orders.expected_delivery_date 上有字段锁（PATCH /api/orders/:id 写的）。
 * - 系统给的日期（邮件 / 导入 / 同步）记在 orders.system_eta；手动设定后系统再来新日期也记在这里。
 * - 走转运的：系统给的日期是到转运仓那天（亚马逊只管送到仓），单独放在 warehouse，不当成到手日期。
 * - 系统估算：按已签收包裹从第一条物流到最后一条物流用了几天，取同承运商（不够 5 票就用全部）的
 *   第 25 / 50 / 75 百分位，从这票的第一条物流算起。只是参考，不写回数据库。
 */
import { eq, sql } from "drizzle-orm";
import type { AppDb } from "../db/client.ts";
import { auditLogs, orderPackages, orders, packages } from "../db/schema.ts";
import { carrierKey, carrierName } from "../../shared/domain/names.ts";
import { writeEpoch } from "../db/writeEpoch.ts";
import { currentActor } from "../identity.ts";
import { lockOrder, orderGone } from "./orders/lock.ts";
import { asFieldLocks } from "./orders/writes.ts";
import { enqueueNotionMirrorJob } from "./syncJobs.ts";
import { listPackageRoutes } from "./packageRoute.ts";
import { inboundDays } from "./inboundDay.ts";
import { unlockFields } from "../../src/domain/fields.ts";

const DAY = 86_400_000;
/** 少于这么多票就不按承运商分，用全部；全部也不够就不估。 */
export const MIN_SAMPLES = 5;
/** 用时超过这个天数的当成异常不算。 */
const MAX_DAYS = 120;

type Row = Record<string, unknown>;

async function rows(db: AppDb, q: ReturnType<typeof sql>): Promise<Row[]> {
  const r = (await db.execute(q)) as unknown as { rows?: Row[] } | Row[];
  return Array.isArray(r) ? r : r.rows || [];
}

export type TransitStats = { n: number; p25: number; p50: number; p75: number };

/** 按升序排好的数组取百分位（线性插值），向上取整到天。 */
export function quantileDays(sorted: number[], q: number): number {
  if (!sorted.length) return 0;
  const pos = (sorted.length - 1) * q;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  const v = sorted[lo]! + (sorted[hi]! - sorted[lo]!) * (pos - lo);
  return Math.max(1, Math.ceil(v - 1e-9));
}

export function statsOf(days: number[]): TransitStats | null {
  const sorted = days.filter((d) => d > 0 && d <= MAX_DAYS).sort((a, b) => a - b);
  if (sorted.length < MIN_SAMPLES) return null;
  return { n: sorted.length, p25: quantileDays(sorted, 0.25), p50: quantileDays(sorted, 0.5), p75: quantileDays(sorted, 0.75) };
}

type StatsTable = { byCarrier: Map<string, TransitStats>; all: TransitStats | null };

/** 写入计数没变就复用（读一次要扫所有已签收包裹的物流）。 */
const statsCache = new WeakMap<object, { epoch: number; value: Promise<StatsTable> }>();

export async function transitStats(db: AppDb): Promise<StatsTable> {
  const epoch = writeEpoch(db);
  const hit = statsCache.get(db);
  if (hit && epoch != null && hit.epoch === epoch) return hit.value;
  const value = (async () => {
    const found = await rows(
      db,
      sql`SELECT p.carrier,
                 extract(epoch FROM max(e.occurred_at) - min(e.occurred_at)) / 86400.0 AS days
          FROM packages p
          JOIN events e ON e.object_type = 'package' AND e.object_id = p.id
          WHERE p.stage = 'delivered'
          GROUP BY p.id, p.carrier
          HAVING count(*) >= 2`,
    );
    const grouped = new Map<string, number[]>();
    const all: number[] = [];
    for (const r of found) {
      const d = Number(r.days);
      if (!Number.isFinite(d)) continue;
      all.push(d);
      const k = carrierKey(r.carrier);
      if (!k) continue;
      const arr = grouped.get(k) || [];
      arr.push(d);
      grouped.set(k, arr);
    }
    const byCarrier = new Map<string, TransitStats>();
    for (const [k, v] of grouped) {
      const s = statsOf(v);
      if (s) byCarrier.set(k, s);
    }
    return { byCarrier, all: statsOf(all) };
  })();
  if (epoch != null) statsCache.set(db, { epoch, value });
  value.catch(() => statsCache.delete(db));
  return value;
}

/** Asia/Shanghai 的日期 YYYY-MM-DD。 */
/**
 * 上海日期「YYYY-MM-DD」。上海没有夏令时，固定 +8 小时即可。
 * v2.60.2：原来每次 `toLocaleDateString(..., { timeZone })` 都新建一个格式器（约 90 µs），
 * 物流地图 5000 单要调约 1.2 万次，光这一项 1 s。结果一字不差（含无效时间回 "Invalid Date"）。
 */
export function shanghaiDay(ms: number): string {
  const d = new Date(ms + 8 * 3_600_000);
  return Number.isFinite(d.getTime()) ? d.toISOString().slice(0, 10) : "Invalid Date";
}

export type EtaEstimate = {
  /** 最早 / 最可能 / 最晚 */
  from: string;
  likely: string;
  to: string;
  /** 通常要几天（p25–p75，中位数） */
  days: TransitStats;
  /** carrier = 按同承运商；all = 同承运商不够，用了全部 */
  basis: "carrier" | "all";
  carrier: string | null;
};

export type EtaView = {
  ok: true;
  packageId: string;
  orderId: string | null;
  rowVersion: number | null;
  /** 页面上显示的预计送达（手动设定优先） */
  eta: string | null;
  manual: boolean;
  /** 系统给的日期（邮件 / 导入 / 同步）；没有 null */
  systemEta: string | null;
  /** 走转运的：哪天到转运仓。arrived = 已经到了（day 为 null 是不知道哪天到的）；直邮是 null */
  warehouse: { day: string | null; arrived: boolean } | null;
  delivered: boolean;
  /** 第一条物流的时间（估算从这天算起） */
  startedAt: string | null;
  /** 已经走了几天 */
  usedDays: number | null;
  estimate: EtaEstimate | null;
};

export async function packageEta(db: AppDb, packageId: string, nowMs = Date.now()): Promise<EtaView | null> {
  const [pkg] = await db.select().from(packages).where(eq(packages.id, packageId));
  if (!pkg) return null;
  const [link] = await db
    .select({ order: orders })
    .from(orderPackages)
    .innerJoin(orders, eq(orders.id, orderPackages.orderId))
    .where(eq(orderPackages.packageId, packageId))
    .limit(1);
  const order = link?.order || null;
  const manual = Boolean(order && asFieldLocks(order.fieldLocks).expectedDeliveryDate?.locked);
  const forwarding = (await listPackageRoutes(db))[packageId]?.route === "forwarding";
  const systemDay = pkg.expectedDeliveryDate || (manual ? order!.systemEta : order?.expectedDeliveryDate) || null;
  const eta = manual ? order!.expectedDeliveryDate : forwarding ? null : systemDay;
  const inbound = forwarding ? (await inboundDays(db, packageId)).get(packageId) : undefined;
  const [span] = await rows(
    db,
    sql`SELECT min(occurred_at) AS first, max(occurred_at) AS last FROM events
        WHERE object_type = 'package' AND object_id = ${packageId}`,
  );
  const first = span?.first ? new Date(span.first as string) : null;
  const delivered = pkg.stage === "delivered";
  const startedAt = first || pkg.createdAt;
  let estimate: EtaEstimate | null = null;
  if (!delivered && pkg.stage !== "cancelled") {
    const table = await transitStats(db);
    const key = carrierKey(pkg.carrier);
    const byCarrier = key ? table.byCarrier.get(key) : undefined;
    const days = byCarrier || table.all;
    if (days) {
      const base = startedAt.getTime();
      estimate = {
        from: shanghaiDay(base + days.p25 * DAY),
        likely: shanghaiDay(base + days.p50 * DAY),
        to: shanghaiDay(base + days.p75 * DAY),
        days,
        basis: byCarrier ? "carrier" : "all",
        carrier: byCarrier ? carrierName(pkg.carrier) : null,
      };
    }
  }
  const warehouse: EtaView["warehouse"] = forwarding
    ? inbound
      ? { day: inbound, arrived: true }
      : delivered || pkg.stage === "at_warehouse"
        ? { day: null, arrived: true }
        : { day: systemDay, arrived: false }
    : null;
  // 到手不会比到仓还早：估出来的比到仓日早就不给（库存总表同一条规矩）
  if (estimate && warehouse?.day && estimate.likely < warehouse.day) estimate = null;
  return {
    ok: true,
    packageId,
    orderId: order?.id || null,
    rowVersion: order?.rowVersion ?? null,
    eta,
    manual,
    systemEta: order ? order.systemEta ?? (manual ? null : order.expectedDeliveryDate) : pkg.expectedDeliveryDate,
    warehouse,
    delivered,
    startedAt: startedAt.toISOString(),
    usedDays: delivered ? null : Math.max(0, Math.floor((nowMs - startedAt.getTime()) / DAY)),
    estimate,
  };
}

export type RestoreResult =
  | { ok: true; eta: string | null }
  | { ok: false; status: number; code: string; message: string };

/** 恢复系统估算：去掉手动设定（字段锁），预计送达改回系统给的日期（没有就清空）。 */
export function restoreSystemEta(db: AppDb, orderId: string, expectedVersion?: number): Promise<RestoreResult> {
  return db.transaction((tx) => restoreEta(tx as unknown as AppDb, orderId, expectedVersion));
}

async function restoreEta(db: AppDb, orderId: string, expectedVersion?: number): Promise<RestoreResult> {
  if (!(await lockOrder(db, orderId))) {
    const gone = await orderGone(db, orderId);
    return { ok: false, status: gone.conflict ? 409 : 404, code: gone.conflict ?? "not_found", message: gone.message };
  }
  const [existing] = await db.select().from(orders).where(eq(orders.id, orderId));
  if (!existing) return { ok: false, status: 404, code: "not_found", message: "订单不存在" };
  if (expectedVersion != null && existing.rowVersion !== expectedVersion) {
    return { ok: false, status: 409, code: "version_mismatch", message: "订单刚被改过，刷新后再试" };
  }
  const locks = asFieldLocks(existing.fieldLocks);
  if (!locks.expectedDeliveryDate?.locked) return { ok: true, eta: existing.expectedDeliveryDate };
  const nextVersion = existing.rowVersion + 1;
  await db
    .update(orders)
    .set({
      expectedDeliveryDate: existing.systemEta,
      fieldLocks: unlockFields(locks, ["expectedDeliveryDate"]),
      rowVersion: nextVersion,
      updatedAt: new Date(),
    })
    .where(eq(orders.id, orderId));
  await db.insert(auditLogs).values({
    actor: currentActor(),
    action: "order.eta_restore",
    objectType: "order",
    objectId: orderId,
    summary: `恢复系统估算的预计送达：${existing.expectedDeliveryDate || "无"} → ${existing.systemEta || "无"}`,
    diff: { from: existing.expectedDeliveryDate, to: existing.systemEta, rowVersion: nextVersion },
  });
  await enqueueNotionMirrorJob(db, orderId, { targetVersion: nextVersion });
  return { ok: true, eta: existing.systemEta };
}
