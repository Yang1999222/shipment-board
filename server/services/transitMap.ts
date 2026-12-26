/**
 * v2.22.0 运输地图（Stitch「运输地图」「运输地图 · 单包裹轨迹」）。
 *
 * 在途包裹（没签收、没取消）各在哪：
 * - 起运地：转运仓（仓库的城市 / 国家 / 名字里认地名）；没有转运仓就用第一条认得出地名的物流。
 * - 当前位置：最近一条认得出地名的物流（src/domain/places.ts，「发往…」后面的不算）。
 * - 目的地：运输段上填的目的地；没有就 null，页面用「收货城市」（默认 = 已签收包裹最后一站最常见的城市）。
 * - 经过的地方：按时间把物流的地名连起来（同一地方连着的合成一个）。
 * 地名表是看板自带的，不连外网；只到城市一级，认不出的包裹列在「位置未知」。
 * 结果按写入计数缓存。
 */
import { sql } from "drizzle-orm";
import type { AppDb } from "../db/client.ts";
import { forwardingWarehouses } from "../db/schema.ts";
import { writeEpoch } from "../db/writeEpoch.ts";
import { eventPlace, placeByKey, placeIn, type Place } from "../../src/domain/places.ts";
import { delivering, findMilestones, type TrackEvent } from "../../src/domain/segments.ts";
import { carrierKey, carrierName } from "../../shared/domain/names.ts";
import { FUTURE_GRACE_MS } from "../../shared/domain/packageLight.ts";
import { shanghaiDay, transitStats } from "./eta.ts";
import { forwarderName, listPackageForwarding } from "./forwarding.ts";
import { isoOf, lastTrack, trackTimes } from "./lastTrack.ts";
import { asFieldLocks } from "./orders/writes.ts";
import { listPackageRoutes } from "./packageRoute.ts";
import { loadCustomPlaces } from "./customPlaces.ts";
import type { CustomPlace } from "../../src/domain/places.ts";

const DAY = 86_400_000;
const RECENT_LIMIT = 6;

type Row = Record<string, unknown>;

async function rows(db: AppDb, q: ReturnType<typeof sql>): Promise<Row[]> {
  const r = (await db.execute(q)) as unknown as { rows?: Row[] } | Row[];
  return Array.isArray(r) ? r : r.rows || [];
}

/** 地图上的状态。待入仓 / 已入仓只给走转运的包裹。 */
export type MapPhase = "inbound" | "warehouse" | "intl" | "customs" | "domestic";

export const MAP_PHASE_LABEL: Record<MapPhase, string> = {
  inbound: "待入仓",
  warehouse: "已入仓",
  intl: "国际运输",
  customs: "清关中",
  domestic: "国内派送",
};

export type MapNode = {
  place: string;
  label: string;
  /** 第一次 / 最后一次在这里的时间（ISO）；起运仓没有物流时 null */
  firstAt: string | null;
  lastAt: string | null;
  /** 在这里的最后一条物流 */
  summary: string | null;
};

export type MapPackage = {
  packageId: string;
  orderId: string | null;
  trackingNo: string | null;
  carrier: string | null;
  stage: string;
  phase: MapPhase;
  forwarded: boolean;
  originName: string | null;
  origin: string | null;
  current: string | null;
  destination: string | null;
  nodes: MapNode[];
  lastEventAt: string | null;
  /** 换上当前单号的时间；没换过、已经查到轨迹的没有 */
  trackingSince: string | null;
  lastSummary: string | null;
  eta: string | null;
  etaFrom: string | null;
  etaTo: string | null;
};

export type MapEvent = { packageId: string; at: string; summary: string; place: string | null };

export type TransitMapView = {
  ok: true;
  packages: MapPackage[];
  recent: MapEvent[];
  todayEvents: number;
  /** 已签收包裹最后一站最常见的城市（中国境内）；没有 null */
  usualDestination: string | null;
  /** v2.23.0 用户加的地名（前端装进地名表，地图才画得出 custom-… 的地点） */
  customPlaces: CustomPlace[];
  /** 地名的坐标在 src/domain/places.ts（前后端同一张表），这里只给 key。 */
  generatedAt: string;
};

type Ev = TrackEvent & { raw: string | null };

function parseEvents(raw: unknown): Ev[] {
  const list = (typeof raw === "string" ? JSON.parse(raw) : raw) as
    | { t: number | string; s: string; r: string | null; l: number | null }[]
    | null;
  return (list || [])
    .map((e) => ({ at: Number(e.t), summary: String(e.s || ""), raw: e.r ?? null, legSeq: e.l == null ? null : Number(e.l) }))
    .filter((e) => Number.isFinite(e.at))
    .sort((a, b) => a.at - b.at);
}

/** 按物流判断地图上的状态。 */
export function mapPhaseOf(evs: TrackEvent[], opts: { forwarded: boolean; stage: string }): MapPhase {
  const last = evs[evs.length - 1];
  if (last && delivering(last.summary)) return "domestic";
  const m = findMilestones(evs, { delivered: false });
  if (m.customsDone != null) return "domestic";
  if (m.customsStart != null) return "customs";
  if (opts.forwarded) {
    if (opts.stage === "at_warehouse") return "warehouse";
    if (m.depart == null) return m.warehouseIn != null ? "warehouse" : "inbound";
  }
  return "intl";
}

/** 物流的地名连成路线：同一地方连着的合成一个节点。 */
export function nodesOf(evs: Ev[], origin: Place | null): MapNode[] {
  const out: MapNode[] = [];
  for (const e of evs) {
    const p = eventPlace(e.summary, e.raw);
    if (!p) continue;
    const at = new Date(e.at).toISOString();
    const prev = out[out.length - 1];
    if (prev && prev.place === p.key) {
      prev.lastAt = at;
      prev.summary = e.summary;
    } else out.push({ place: p.key, label: p.label, firstAt: at, lastAt: at, summary: e.summary });
  }
  if (origin && out[0]?.place !== origin.key) {
    out.unshift({ place: origin.key, label: origin.label, firstAt: null, lastAt: null, summary: null });
  }
  return out;
}

const cache = new WeakMap<object, { epoch: number; day: string; value: Promise<TransitMapView> }>();

export async function transitMap(db: AppDb, nowMs = Date.now()): Promise<TransitMapView> {
  const epoch = writeEpoch(db);
  const day = shanghaiDay(nowMs);
  const hit = cache.get(db);
  if (hit && epoch != null && hit.epoch === epoch && hit.day === day) return hit.value;
  const value = build(db, nowMs);
  if (epoch != null) cache.set(db, { epoch, day, value });
  value.catch(() => cache.delete(db));
  return value;
}

async function build(db: AppDb, nowMs: number): Promise<TransitMapView> {
  const custom = await loadCustomPlaces(db);
  // 只能以 SELECT 开头（server/db/writeEpoch.ts）。
  const active = await rows(
    db,
    sql`SELECT p.id, p.stage, p.tracking_no, p.carrier, p.expected_delivery_date AS pkg_eta,
               o.id AS order_id, o.expected_delivery_date AS order_eta, o.field_locks,
               (SELECT string_agg(l.destination, ' | ' ORDER BY l.seq DESC) FROM package_legs l
                 WHERE l.package_id = p.id AND coalesce(l.destination, '') <> '') AS dest_text,
               (SELECT json_agg(json_build_object('t', floor(extract(epoch FROM e.occurred_at) * 1000),
                                                  's', e.summary, 'r', e.raw_text, 'l', l.seq)
                                ORDER BY e.occurred_at)
                  FROM events e LEFT JOIN package_legs l ON l.id = e.package_leg_id
                 WHERE e.object_type = 'package' AND e.object_id = p.id) AS evs,
               tt.last_at, tt.since, ${lastTrack("summary")} AS last_summary
        FROM packages p ${trackTimes(nowMs)}
        LEFT JOIN LATERAL (
          SELECT o.* FROM order_packages op JOIN orders o ON o.id = op.order_id
          WHERE op.package_id = p.id LIMIT 1
        ) o ON true
        WHERE p.stage NOT IN ('delivered', 'cancelled')`,
  );

  const whs = await db
    .select({ code: forwardingWarehouses.code, name: forwardingWarehouses.name, country: forwardingWarehouses.country, city: forwardingWarehouses.city })
    .from(forwardingWarehouses);
  const whByCode = new Map(whs.map((w) => [w.code.toUpperCase(), w]));
  const fwd = await listPackageForwarding(db);
  const routes = await listPackageRoutes(db, fwd);
  const stats = await transitStats(db);

  const packagesOut: MapPackage[] = [];
  for (const r of active) {
    const id = String(r.id);
    // 时间写在将来的（承运商时区写错、预告）不算走到了那里
    const evs = parseEvents(r.evs).filter((e) => e.at <= nowMs + FUTURE_GRACE_MS);
    const f = fwd.get(id);
    const forwarded = Boolean(f);
    // 起运地：转运仓
    let originName: string | null = null;
    let origin: Place | null = null;
    if (f) {
      const wh = f.warehouse?.trim() ? whByCode.get(f.warehouse.trim().toUpperCase()) : undefined;
      if (wh) {
        originName = wh.name;
        origin = placeIn(wh.city) || placeIn(wh.name) || placeIn(wh.country);
      } else {
        originName = f.warehouse?.trim() || (f.forwarder !== "other" ? forwarderName(f.forwarder) : null);
        origin = placeIn(originName);
      }
    }
    const nodes = nodesOf(evs, origin);
    if (!origin && nodes[0]) origin = placeByKey(nodes[0].place);
    const current = nodes.length ? nodes[nodes.length - 1]!.place : null;
    const destination = placeIn((r.dest_text as string | null) || "")?.key ?? null;

    // 预计送达：和运单详情一样（手动设定 > 系统日期 > 按同承运商估；走转运的系统日期是到仓的，不用）
    const locks = asFieldLocks(r.field_locks as never);
    const manual = Boolean(r.order_id && locks.expectedDeliveryDate?.locked);
    const toDay = (v: unknown) => (v ? String(v instanceof Date ? v.toISOString() : v).slice(0, 10) : null);
    let eta = manual ? toDay(r.order_eta) : routes[id]?.route === "forwarding" ? null : toDay(r.pkg_eta) || toDay(r.order_eta);
    let etaFrom: string | null = null;
    let etaTo: string | null = null;
    if (!eta && evs.length) {
      const key = carrierKey(r.carrier);
      const days = (key && stats.byCarrier.get(key)) || stats.all;
      if (days) {
        const base = evs[0]!.at;
        eta = shanghaiDay(base + days.p50 * DAY);
        etaFrom = shanghaiDay(base + days.p25 * DAY);
        etaTo = shanghaiDay(base + days.p75 * DAY);
      }
    }
    packagesOut.push({
      packageId: id,
      orderId: (r.order_id as string | null) || null,
      trackingNo: (r.tracking_no as string | null) || null,
      carrier: carrierName(r.carrier as string | null) || null,
      stage: String(r.stage),
      phase: mapPhaseOf(evs, { forwarded, stage: String(r.stage) }),
      forwarded,
      originName,
      origin: origin?.key ?? null,
      current,
      destination,
      nodes,
      lastEventAt: isoOf(r.last_at as string | Date | null),
      trackingSince: isoOf(r.since as string | Date | null),
      lastSummary: (r.last_summary as string | null) ?? null,
      eta,
      etaFrom,
      etaTo,
    });
  }

  // 最近的物流（所有没取消的包裹）
  const recentRows = await rows(
    db,
    sql`SELECT e.object_id AS package_id, e.occurred_at, e.summary, e.raw_text
        FROM events e JOIN packages p ON p.id = e.object_id
        WHERE e.object_type = 'package' AND p.stage <> 'cancelled' AND e.occurred_at <= ${new Date(nowMs + 3_600_000)}
        ORDER BY e.occurred_at DESC LIMIT ${RECENT_LIMIT}`,
  );
  const recent: MapEvent[] = recentRows.map((r) => ({
    packageId: String(r.package_id),
    at: new Date(r.occurred_at as string).toISOString(),
    summary: String(r.summary || ""),
    place: eventPlace(r.summary as string, r.raw_text as string | null)?.key ?? null,
  }));

  const dayStart = new Date(`${shanghaiDay(nowMs)}T00:00:00+08:00`);
  const [today] = await rows(
    db,
    sql`SELECT count(*) AS n FROM events e JOIN packages p ON p.id = e.object_id
        WHERE e.object_type = 'package' AND p.stage <> 'cancelled' AND e.occurred_at >= ${dayStart}`,
  );

  // 常用收货城市：已签收包裹最后一条物流的地名（只算中国境内、城市一级）
  const lastRows = await rows(
    db,
    sql`SELECT DISTINCT ON (e.object_id) e.summary, e.raw_text
        FROM events e JOIN packages p ON p.id = e.object_id
        WHERE e.object_type = 'package' AND p.stage = 'delivered'
        ORDER BY e.object_id, e.occurred_at DESC`,
  );
  const tally = new Map<string, { place: Place; n: number }>();
  for (const r of lastRows) {
    const p = placeIn(String(r.summary || "")) || placeIn(String(r.raw_text || ""));
    if (!p || p.country !== "CN" || p.tier !== 0) continue;
    const t = tally.get(p.key) || { place: p, n: 0 };
    t.n++;
    tally.set(p.key, t);
  }
  const usual = [...tally.values()].sort((a, b) => b.n - a.n)[0]?.place || null;
  return {
    ok: true,
    packages: packagesOut,
    recent,
    todayEvents: Number(today?.n || 0),
    usualDestination: usual?.key ?? null,
    customPlaces: custom,
    generatedAt: new Date(nowMs).toISOString(),
  };
}
