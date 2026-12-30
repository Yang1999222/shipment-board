/**
 * v2.46.0 各口岸清关用时（运单详情「当前焦点状态」卡拿来比）：
 * 扫最近 365 天有物流的包裹，用 `src/domain/detailFocus.ts` 的 `customsWindow` 找清关开始 / 放行和口岸，
 * 每个口岸取最近 30 票算中位数和 75 分位。包裹、轨迹、地名、寄去哪个转运仓没变，同一天就用上次的。
 */
import { sql } from "drizzle-orm";
import type { AppDb } from "../db/client.ts";
import { keep } from "../db/keep.ts";
import { forwardingWarehouses } from "../db/schema.ts";
import { matchWarehouse } from "../../shared/domain/warehouseMatch.ts";
import { customsWindow, portStatsFrom, type FocusEvent, type PortSample, type PortStat, type WarehouseTrip } from "../../src/domain/detailFocus.ts";
import { countryIn, type CustomPlace } from "../../src/domain/places.ts";
import { loadCustomPlaces } from "./customPlaces.ts";
import { FORWARDING_TABLES, listPackageForwarding } from "./forwarding.ts";
import { shanghaiDay } from "./fxRates.ts";
import { inboundDays } from "./inboundDay.ts";
import { listPackageRoutes } from "./packageRoute.ts";

type Row = Record<string, unknown>;
const HOUR = 3_600_000;

export type CustomsPortsView = {
  ok: true;
  ports: Record<string, PortStat>;
  samples: number;
  customPlaces: CustomPlace[];
  /** 还没签收的包裹里，寄去国外转运仓的 */
  trips: Record<string, WarehouseTrip>;
};

/** 多读了一张就要加进来。 */
export const PORT_TABLES = ["events", "packages", "custom_places"];
export const TRIP_TABLES = [...FORWARDING_TABLES, "forwarding_warehouses", "package_inbound", "custom_places"];

/** 走转运、仓库在国外的包裹。没写哪个仓、认不出在哪国的不列。 */
export const tripsAbroad = (db: AppDb): Promise<Map<string, WarehouseTrip>> =>
  keep(db, "trips_abroad", TRIP_TABLES, async () => {
    await loadCustomPlaces(db);
    const { code, name, country, city } = forwardingWarehouses;
    const warehouses = await db.select({ code, name, country, city }).from(forwardingWarehouses);
    const fwd = await listPackageForwarding(db);
    const routes = await listPackageRoutes(db, fwd);
    const arrived = await inboundDays(db);
    const out = new Map<string, WarehouseTrip>();
    for (const [id, f] of fwd) {
      const w = matchWarehouse(f.warehouse, warehouses);
      const at = w ? (countryIn(w.country) ?? countryIn(w.city)) : countryIn(f.warehouse);
      if (!at || at === "CN" || routes[id]?.route !== "forwarding") continue;
      const day = arrived.get(id);
      out.set(id, { country: at, until: day ? Date.parse(`${day}T23:59:59+08:00`) : null });
    }
    return out;
  });

export async function customsPorts(db: AppDb, nowMs = Date.now()): Promise<CustomsPortsView> {
  const abroad = await tripsAbroad(db);
  return keep(db, "customs_ports", PORT_TABLES, async (): Promise<CustomsPortsView> => {
    const customPlaces = await loadCustomPlaces(db);
    const since = new Date(nowMs - 365 * 24 * HOUR);
    const r = (await db.execute(sql`
      SELECT e.object_id AS pid, p.stage, e.occurred_at AS at, e.summary, e.raw_text AS raw
      FROM events e
      JOIN packages p ON p.id = e.object_id
      WHERE e.object_type = 'package'
        AND e.object_id IN (SELECT object_id FROM events WHERE object_type = 'package' AND occurred_at >= ${since})
      ORDER BY e.object_id, e.occurred_at`)) as unknown as { rows?: Row[] } | Row[];
    const rows = Array.isArray(r) ? r : r.rows || [];
    const by = new Map<string, { stage: string; evs: FocusEvent[] }>();
    for (const row of rows) {
      const id = String(row.pid);
      const at = new Date(row.at as string).getTime();
      if (!Number.isFinite(at)) continue;
      const g = by.get(id) || { stage: String(row.stage), evs: [] };
      g.evs.push({ at, summary: String(row.summary || ""), raw: (row.raw as string | null) ?? null });
      by.set(id, g);
    }
    const samples: PortSample[] = [];
    const trips: CustomsPortsView["trips"] = {};
    for (const [id, g] of by) {
      const trip = abroad.get(id);
      if (trip && g.stage !== "delivered" && g.stage !== "cancelled") trips[id] = trip;
      const w = customsWindow(g.evs, { delivered: g.stage === "delivered", trip });
      if (!w || w.done == null || !w.port) continue;
      samples.push({ port: w.port.key, label: w.port.label, doneAt: w.done, hours: (w.done - w.start) / HOUR });
    }
    return { ok: true, ports: portStatsFrom(samples), samples: samples.length, customPlaces, trips };
  }, `${shanghaiDay(new Date(nowMs))} ${JSON.stringify([...abroad])}`);
}
