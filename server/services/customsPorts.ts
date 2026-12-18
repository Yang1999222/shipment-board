/**
 * v2.46.0 各口岸清关用时（运单详情「当前焦点状态」卡拿来比）：
 * 扫最近 365 天有物流的包裹，用 `src/domain/detailFocus.ts` 的 `customsWindow` 找清关开始 / 放行和口岸，
 * 每个口岸取最近 30 票算中位数和 75 分位。按写入计数缓存。
 */
import { sql } from "drizzle-orm";
import type { AppDb } from "../db/client.ts";
import { writeEpoch } from "../db/writeEpoch.ts";
import { customsWindow, portStatsFrom, type FocusEvent, type PortSample, type PortStat } from "../../src/domain/detailFocus.ts";
import type { CustomPlace } from "../../src/domain/places.ts";
import { loadCustomPlaces } from "./customPlaces.ts";

type Row = Record<string, unknown>;
const HOUR = 3_600_000;

export type CustomsPortsView = { ok: true; ports: Record<string, PortStat>; samples: number; customPlaces: CustomPlace[] };

const cache = new WeakMap<object, { epoch: number; value: Promise<CustomsPortsView> }>();

export async function customsPorts(db: AppDb, nowMs = Date.now()): Promise<CustomsPortsView> {
  const epoch = writeEpoch(db);
  const hit = cache.get(db);
  if (hit && epoch != null && hit.epoch === epoch) return hit.value;
  const value = (async (): Promise<CustomsPortsView> => {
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
    const by = new Map<string, { delivered: boolean; evs: FocusEvent[] }>();
    for (const row of rows) {
      const id = String(row.pid);
      const at = new Date(row.at as string).getTime();
      if (!Number.isFinite(at)) continue;
      const g = by.get(id) || { delivered: row.stage === "delivered", evs: [] };
      g.evs.push({ at, summary: String(row.summary || ""), raw: (row.raw as string | null) ?? null });
      by.set(id, g);
    }
    const samples: PortSample[] = [];
    for (const g of by.values()) {
      const w = customsWindow(g.evs, { delivered: g.delivered });
      if (!w || w.done == null || !w.port) continue;
      samples.push({ port: w.port.key, label: w.port.label, doneAt: w.done, hours: (w.done - w.start) / HOUR });
    }
    return { ok: true, ports: portStatsFrom(samples), samples: samples.length, customPlaces };
  })();
  if (epoch != null) cache.set(db, { epoch, value });
  value.catch(() => cache.delete(db));
  return value;
}
