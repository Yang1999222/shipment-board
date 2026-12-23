/**
 * v2.21.0 送达估算（Stitch「送达估算」）。
 *
 * 样本 = 已签收的包裹。每票算全程天数（第一条到最后一条物流）和各段天数
 * （src/domain/segments.ts，按运输段和关键词找分界，找不到的段不算）。
 * 估算：按起运仓（转运商 / 仓库）、国际段承运商、国内段承运商筛近 90 天的样本，
 * 不够 5 票先用同条件下更早的记录，还不够再依次放宽（先不管国内段，再不管起运仓，最后全部）。
 * 从发货日期往后数全程的第 25 / 50 / 75 百分位天数。只是参考，不写数据库；
 * 页面上「写入该订单」走 PATCH /api/orders/:id（手动设定）。
 */
import { eq, sql } from "drizzle-orm";
import type { AppDb } from "../db/client.ts";
import { forwardingWarehouses, orderPackages, orders, packageLegs, packages } from "../db/schema.ts";
import { writeEpoch } from "../db/writeEpoch.ts";
import {
  PHASES,
  SEGMENTS,
  findMilestones,
  segmentDays,
  currentPhase,
  type Milestones,
  type PhaseKey,
  type SegmentKey,
  type TrackEvent,
} from "../../src/domain/segments.ts";
import { carrierKey, carrierName, platformName } from "../../shared/domain/names.ts";
import { MIN_SAMPLES, quantileDays, shanghaiDay, statsOf, type TransitStats } from "./eta.ts";
import { forwarderName, listPackageForwarding } from "./forwarding.ts";

const DAY = 86_400_000;
/** 默认只看最近这么多天签收的。 */
export const WINDOW_DAYS = 90;
/** 一段至少这么多票才给天数。 */
export const MIN_SEGMENT_SAMPLES = 3;
const MAX_DAYS = 120;

type Row = Record<string, unknown>;

async function rows(db: AppDb, q: ReturnType<typeof sql>): Promise<Row[]> {
  const r = (await db.execute(q)) as unknown as { rows?: Row[] } | Row[];
  return Array.isArray(r) ? r : r.rows || [];
}

export type Sample = {
  packageId: string;
  carrier: string | null;
  origin: string | null;
  domesticCarrier: string | null;
  endAt: number;
  total: number;
  segments: Partial<Record<SegmentKey, number>>;
};

function parseEvents(raw: unknown): TrackEvent[] {
  const list = (typeof raw === "string" ? JSON.parse(raw) : raw) as { t: number | string; s: string; l: number | null }[] | null;
  return (list || []).map((e) => ({ at: Number(e.t), summary: String(e.s || ""), legSeq: e.l == null ? null : Number(e.l) }));
}

/** 转运仓的名字：仓库编码换成名字；没有仓库用转运商名（「其他」不算）。 */
async function originNamer(db: AppDb) {
  const whs = await db.select({ code: forwardingWarehouses.code, name: forwardingWarehouses.name }).from(forwardingWarehouses);
  const byCode = new Map(whs.map((w) => [w.code.toUpperCase(), w.name]));
  const fwd = await listPackageForwarding(db);
  return (packageId: string) => {
    const f = fwd.get(packageId);
    if (!f) return { origin: null, domesticCarrier: null };
    const wh = f.warehouse?.trim() || "";
    const origin = wh ? byCode.get(wh.toUpperCase()) || wh : f.forwarder !== "other" ? forwarderName(f.forwarder) : null;
    return { origin, domesticCarrier: f.domesticCarrier?.trim() || null };
  };
}

const sampleCache = new WeakMap<object, { epoch: number; value: Promise<Sample[]> }>();

/** 所有已签收包裹的样本（写入计数不变就复用）。 */
export async function deliverySamples(db: AppDb): Promise<Sample[]> {
  const epoch = writeEpoch(db);
  const hit = sampleCache.get(db);
  if (hit && epoch != null && hit.epoch === epoch) return hit.value;
  const value = (async () => {
    const found = await rows(
      db,
      // 只能以 SELECT 开头（server/db/writeEpoch.ts）。每个包裹一行，物流拼成 JSON，少传行。
      // 开了第 2 段以后 packages.carrier 会换成新一段的（packageLegs.openPackageLeg），
      // 所以多段的包裹，国际段承运商取第 1 段的。
      sql`SELECT p.id, CASE WHEN coalesce(lg.n, 0) > 1 THEN coalesce(lg.c1, p.carrier) ELSE p.carrier END AS carrier,
                 json_agg(json_build_object('t', floor(extract(epoch FROM e.occurred_at) * 1000), 's', e.summary, 'l', l.seq)
                          ORDER BY e.occurred_at) AS evs
          FROM packages p
          JOIN events e ON e.object_type = 'package' AND e.object_id = p.id
          LEFT JOIN package_legs l ON l.id = e.package_leg_id
          LEFT JOIN (
            SELECT package_id, count(*) AS n, (array_agg(carrier ORDER BY seq))[1] AS c1
            FROM package_legs GROUP BY package_id
          ) lg ON lg.package_id = p.id
          WHERE p.stage = 'delivered'
          GROUP BY p.id, p.carrier, lg.n, lg.c1
          HAVING count(*) >= 2`,
    );
    const nameOf = await originNamer(db);
    const out: Sample[] = [];
    for (const r of found) {
      const evs = parseEvents(r.evs);
      const m = findMilestones(evs, { delivered: true });
      if (m.start == null || m.end == null) continue;
      const total = (m.end - m.start) / DAY;
      if (!(total > 0) || total > MAX_DAYS) continue;
      const id = String(r.id);
      out.push({
        packageId: id,
        carrier: carrierName(r.carrier as string | null) || null,
        ...nameOf(id),
        endAt: m.end,
        total,
        segments: segmentDays(m),
      });
    }
    return out;
  })();
  if (epoch != null) sampleCache.set(db, { epoch, value });
  value.catch(() => sampleCache.delete(db));
  return value;
}

export type RangeStats = { n: number; p25: number; p50: number; p75: number };

/** 一段的天数：可以是 0（当天就过了），整天向上取。 */
export function segmentStats(values: number[]): RangeStats | null {
  const sorted = values.filter((v) => v >= 0 && v <= MAX_DAYS).sort((a, b) => a - b);
  if (sorted.length < MIN_SEGMENT_SAMPLES) return null;
  const q = (p: number) => {
    const pos = (sorted.length - 1) * p;
    const lo = Math.floor(pos);
    const hi = Math.ceil(pos);
    const v = sorted[lo]! + (sorted[hi]! - sorted[lo]!) * (pos - lo);
    return v < 0.25 ? 0 : Math.ceil(v - 1e-9);
  };
  return { n: sorted.length, p25: q(0.25), p50: q(0.5), p75: q(0.75) };
}

export type EstimateInput = {
  origin?: string | null;
  carrier?: string | null;
  domesticCarrier?: string | null;
  /** YYYY-MM-DD，默认今天 */
  shipDate?: string | null;
};

export type Confidence = "good" | "fair" | "rough";

export type EstimateResult = {
  ok: true;
  input: { origin: string | null; carrier: string | null; domesticCarrier: string | null; shipDate: string };
  /** 用到的筛选；dropped = 为了凑够样本放宽了哪些 */
  basis: { used: ("origin" | "carrier" | "domesticCarrier")[]; dropped: ("origin" | "carrier" | "domesticCarrier")[]; windowDays: number | null; n: number };
  total: TransitStats | null;
  from: string | null;
  likely: string | null;
  to: string | null;
  confidence: Confidence | null;
  histogram: { days: number; count: number }[];
  segments: { key: SegmentKey; label: string; n: number; stats: RangeStats | null }[];
};

const same = (a: string | null, b: string | null | undefined) => !b || carrierKey(a) === carrierKey(b);

type Filter = "origin" | "carrier" | "domesticCarrier";

function pick(samples: Sample[], input: EstimateInput, nowMs: number) {
  const want: Filter[] = (["origin", "carrier", "domesticCarrier"] as Filter[]).filter((k) => Boolean(input[k]?.trim()));
  // 放宽顺序：先不管国内段，再不管起运仓，再不管国际段承运商。
  const levels: Filter[][] = [];
  const order: Filter[] = ["domesticCarrier", "origin", "carrier"];
  let cur = [...want];
  levels.push(cur);
  for (const drop of order) {
    if (!cur.includes(drop)) continue;
    cur = cur.filter((k) => k !== drop);
    levels.push(cur);
  }
  // 同一条线路比「最近」更要紧：先在同条件下放到全部时间，再放宽条件。
  const recent = samples.filter((s) => nowMs - s.endAt <= WINDOW_DAYS * DAY);
  for (const used of levels) {
    for (const windowDays of [WINDOW_DAYS, null] as const) {
      const pool = windowDays == null ? samples : recent;
      const hit = pool.filter((s) => used.every((k) => same(s[k], input[k])));
      if (hit.length >= MIN_SAMPLES) {
        return { hit, used, dropped: want.filter((k) => !used.includes(k)), windowDays };
      }
    }
  }
  return { hit: [] as Sample[], used: [] as Filter[], dropped: want, windowDays: null };
}

export function confidenceOf(total: TransitStats): Confidence {
  if (total.n >= 30 && total.p75 - total.p25 <= 3) return "good";
  if (total.n >= 10 && total.p75 - total.p25 <= 6) return "fair";
  return "rough";
}

const addDays = (day: string, n: number) => {
  const t = Date.parse(`${day}T00:00:00Z`) + n * DAY;
  return new Date(t).toISOString().slice(0, 10);
};

export function estimateFromSamples(samples: Sample[], input: EstimateInput, nowMs = Date.now()): EstimateResult {
  const shipDate = /^\d{4}-\d{2}-\d{2}$/.test(input.shipDate || "") ? input.shipDate! : shanghaiDay(nowMs);
  const clean = {
    origin: input.origin?.trim() || null,
    carrier: input.carrier?.trim() || null,
    domesticCarrier: input.domesticCarrier?.trim() || null,
    shipDate,
  };
  const { hit, used, dropped, windowDays } = pick(samples, clean, nowMs);
  const total = statsOf(hit.map((s) => s.total));
  const counts = new Map<number, number>();
  for (const s of hit) {
    const d = Math.max(1, Math.ceil(s.total - 1e-9));
    counts.set(d, (counts.get(d) || 0) + 1);
  }
  const histogram = [...counts.entries()].sort((a, b) => a[0] - b[0]).map(([days, count]) => ({ days, count }));
  const segments = SEGMENTS.map(({ key, label }) => {
    const vals = hit.map((s) => s.segments[key]).filter((v): v is number => v != null);
    return { key, label, n: vals.length, stats: segmentStats(vals) };
  });
  return {
    ok: true,
    input: clean,
    basis: { used, dropped, windowDays, n: hit.length },
    total,
    from: total ? addDays(shipDate, total.p25) : null,
    likely: total ? addDays(shipDate, total.p50) : null,
    to: total ? addDays(shipDate, total.p75) : null,
    confidence: total ? confidenceOf(total) : null,
    histogram,
    segments,
  };
}

export async function estimateDelivery(db: AppDb, input: EstimateInput, nowMs = Date.now()) {
  return estimateFromSamples(await deliverySamples(db), input, nowMs);
}

export type EstimatorOptions = {
  ok: true;
  origins: { value: string; n: number }[];
  carriers: { value: string; n: number }[];
  domesticCarriers: { value: string; n: number }[];
  samples: number;
  recentSamples: number;
};

function tally(values: (string | null)[]) {
  const m = new Map<string, { value: string; n: number }>();
  for (const v of values) {
    if (!v) continue;
    const k = carrierKey(v);
    const cur = m.get(k);
    if (cur) cur.n += 1;
    else m.set(k, { value: v, n: 1 });
  }
  return [...m.values()].sort((a, b) => b.n - a.n || a.value.localeCompare(b.value, "zh"));
}

/** 下拉框的选项：样本里出现过的起运仓 / 承运商（按票数排）。 */
export async function estimatorOptions(db: AppDb, nowMs = Date.now()): Promise<EstimatorOptions> {
  const samples = await deliverySamples(db);
  return {
    ok: true,
    origins: tally(samples.map((s) => s.origin)),
    carriers: tally(samples.map((s) => s.carrier)),
    domesticCarriers: tally(samples.map((s) => s.domesticCarrier)),
    samples: samples.length,
    recentSamples: samples.filter((s) => nowMs - s.endAt <= WINDOW_DAYS * DAY).length,
  };
}

async function packageEvents(db: AppDb, packageId: string): Promise<TrackEvent[]> {
  const found = await rows(
    db,
    sql`SELECT floor(extract(epoch FROM e.occurred_at) * 1000) AS t, e.summary AS s, l.seq AS l
        FROM events e LEFT JOIN package_legs l ON l.id = e.package_leg_id
        WHERE e.object_type = 'package' AND e.object_id = ${packageId}
        ORDER BY e.occurred_at`,
  );
  return found.map((r) => ({ at: Number(r.t), summary: String(r.s || ""), legSeq: r.l == null ? null : Number(r.l) }));
}

/** 国际段承运商：多段的取第 1 段，否则包裹上的。 */
export async function intlCarrierOf(db: AppDb, packageId: string, pkgCarrier: string | null): Promise<string | null> {
  const legs = await db.select({ seq: packageLegs.seq, carrier: packageLegs.carrier }).from(packageLegs).where(eq(packageLegs.packageId, packageId));
  if (legs.length > 1) {
    const first = [...legs].sort((a, b) => a.seq - b.seq)[0]!;
    if (first.carrier?.trim()) return carrierName(first.carrier);
  }
  return carrierName(pkgCarrier) || null;
}

export type EstimatorDefaults = {
  ok: true;
  packageId: string;
  orderId: string | null;
  rowVersion: number | null;
  label: string;
  origin: string | null;
  carrier: string | null;
  domesticCarrier: string | null;
  shipDate: string;
  delivered: boolean;
};

/** 选了一个订单（包裹）：把它的起运仓、承运商、发货日期填好。 */
export async function estimatorDefaults(db: AppDb, packageId: string, nowMs = Date.now()): Promise<EstimatorDefaults | null> {
  const [pkg] = await db.select().from(packages).where(eq(packages.id, packageId));
  if (!pkg) return null;
  const [link] = await db
    .select({ order: orders })
    .from(orderPackages)
    .innerJoin(orders, eq(orders.id, orderPackages.orderId))
    .where(eq(orderPackages.packageId, packageId))
    .limit(1);
  const order = link?.order || null;
  const evs = await packageEvents(db, packageId);
  const nameOf = await originNamer(db);
  const first = evs[0]?.at;
  return {
    ok: true,
    packageId,
    orderId: order?.id || null,
    rowVersion: order?.rowVersion ?? null,
    label: [platformName(order?.platform), order?.orderNo || pkg.trackingNo].filter(Boolean).join(" · ") || pkg.trackingNo || "包裹",
    carrier: await intlCarrierOf(db, packageId, pkg.carrier),
    ...nameOf(packageId),
    shipDate: shanghaiDay(first ?? nowMs),
    delivered: pkg.stage === "delivered",
  };
}

export type PhaseView = {
  key: PhaseKey;
  label: string;
  status: "done" | "current" | "todo";
  /** 这一段通常要几天（同承运商已签收的；不够用全部） */
  days: RangeStats | null;
  /** 当前段已经走了几天 */
  usedDays: number | null;
};

/**
 * 运单详情「预计送达」卡片的三大段：入仓 / 国际与清关 / 国内派送。
 * 只给看得出走转运的包裹（到过仓或有多段）；直邮的返回 null。
 */
export async function packagePhases(db: AppDb, packageId: string, carrier: string | null, nowMs = Date.now()): Promise<PhaseView[] | null> {
  const evs = await packageEvents(db, packageId);
  if (!evs.length) return null;
  const m: Milestones = findMilestones(evs, { delivered: false });
  const legs = new Set(evs.map((e) => e.legSeq).filter((s) => s != null));
  if (m.warehouseIn == null && legs.size < 2) return null;
  const samples = await deliverySamples(db);
  const byCarrier = carrier ? samples.filter((s) => same(s.carrier, carrier)) : [];
  const pool = byCarrier.length >= MIN_SAMPLES ? byCarrier : samples;
  const now = currentPhase(m);
  const order: PhaseKey[] = ["warehouse", "intl", "domestic"];
  const startOf: Record<PhaseKey, number | null> = { warehouse: m.start, intl: m.depart ?? m.customsStart, domestic: m.customsDone };
  return PHASES.map((p) => {
    const vals = pool
      .map((s) => (p.segments.every((k) => s.segments[k] != null) ? p.segments.reduce((sum, k) => sum + s.segments[k]!, 0) : null))
      .filter((v): v is number => v != null);
    const status = order.indexOf(p.key) < order.indexOf(now) ? "done" : p.key === now ? "current" : "todo";
    const st = startOf[p.key];
    return {
      key: p.key,
      label: p.label,
      status,
      days: segmentStats(vals),
      usedDays: status === "current" && st != null ? Math.max(0, Math.floor((nowMs - st) / DAY)) : null,
    };
  });
}

export { quantileDays };
