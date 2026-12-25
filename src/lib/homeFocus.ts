/**
 * v2.39.0 主界面 · 聚焦跟进（Stitch v1.7.1「主界面 · 聚焦跟进」+「看板列伸缩」）的纯函数：
 * 卡片时间行、预计送达短写、本周预计到达、列的展开 / 收起记忆。
 */
import type { Shipment } from "../types.ts";
import type { HomeColumnId } from "./homePipeline.ts";
import { HOME_COLUMNS, isStaleShipment } from "./homePipeline.ts";
import { formatRelativeZh } from "./relativeTime.ts";
import { shanghaiMinute } from "./shanghaiTime.ts";
import { isShipmentDone } from "./shipmentDone.ts";
import { lightPackageOf } from "./shipmentLight.ts";
import { quietSince } from "../../shared/domain/packageLight.ts";

const DAY_MS = 86_400_000;
const SHANGHAI_MS = 8 * 3_600_000;

/** ["最后轨迹 12-11 08:40", "5 小时前"]；没有时间时 ["暂无轨迹时间", ""]。 */
export function lastTrackParts(eventAt: string | null | undefined, nowMs = Date.now()): [string, string] {
  const ms = Date.parse(eventAt || "");
  if (!Number.isFinite(ms)) return ["暂无轨迹时间", ""];
  const abs = shanghaiMinute(ms).slice(5); // MM-DD HH:mm
  return [`最后轨迹 ${abs}`, formatRelativeZh(eventAt, nowMs)];
}

/** "最后轨迹 12-11 08:40 · 5 小时前"；没有时间时 "暂无轨迹时间"。 */
export function lastTrackLine(eventAt: string | null | undefined, nowMs = Date.now()): string {
  const [abs, rel] = lastTrackParts(eventAt, nowMs);
  return rel ? `${abs} · ${rel}` : abs;
}

/** "YYYY-MM-DD…" → "MM/DD"；不是日期时 ""。 */
export function etaShort(eta: string | null | undefined): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(eta || "");
  return m ? `${m[2]}/${m[3]}` : "";
}

function etaDay(eta: string | null | undefined): string {
  const m = /^\d{4}-\d{2}-\d{2}/.exec(eta || "");
  return m ? m[0] : "";
}

/** 北京时间的今天和本周日（周一为一周第一天），"YYYY-MM-DD"。 */
export function shanghaiWeek(nowMs = Date.now()): { today: string; sunday: string } {
  const local = new Date(nowMs + SHANGHAI_MS);
  const dow = local.getUTCDay(); // 0 = 周日
  const toSunday = dow === 0 ? 0 : 7 - dow;
  const today = local.toISOString().slice(0, 10);
  const sunday = new Date(nowMs + SHANGHAI_MS + toSunday * DAY_MS).toISOString().slice(0, 10);
  return { today, sunday };
}

/**
 * 本周预计到达：还没签收、预计送达在今天到本周日之间的运单，按日期先后。
 * 走转运的只知道哪天到仓，不算到达。已经过了预计日期还没到的不算（它们在「轨迹停更」或物流动态检测里）。
 */
export function weekArrivals(shipments: Shipment[], nowMs = Date.now()): Shipment[] {
  const { today, sunday } = shanghaiWeek(nowMs);
  const hits: { s: Shipment; day: string }[] = [];
  for (const s of shipments) {
    if (isShipmentDone(s) || s.etaAt === "warehouse") continue;
    const day = etaDay(s.eta);
    if (day && day >= today && day <= sunday) hits.push({ s, day });
  }
  hits.sort((a, b) => a.day.localeCompare(b.day));
  return hits.map((h) => h.s);
}

/** 主界面上停更的运单（停更最久的在前；换过单号的从换的那一刻算）。 */
export function staleShipments(shipments: Shipment[], nowMs = Date.now()): Shipment[] {
  return shipments
    .filter((s) => isStaleShipment(s, nowMs))
    .map((s) => ({ s, since: quietSince(lightPackageOf(s), nowMs) ?? 0 }))
    .sort((a, b) => a.since - b.since)
    .map((x) => x.s);
}

/* ---- 列的展开 / 收起（localStorage） ---- */

export const HOME_COLS_KEY = "wuliu-home-cols-v1";

/** 用户点过的列：true = 收起，false = 展开。没点过的列按「空列收起」。 */
export type ColumnPrefs = Partial<Record<HomeColumnId, boolean>>;

export function readColumnPrefs(storage: Pick<Storage, "getItem"> | null = safeStorage()): ColumnPrefs {
  try {
    const raw = storage?.getItem(HOME_COLS_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object") return {};
    const out: ColumnPrefs = {};
    for (const c of HOME_COLUMNS) {
      const v = (parsed as Record<string, unknown>)[c.id];
      if (typeof v === "boolean") out[c.id] = v;
    }
    return out;
  } catch {
    return {};
  }
}

export function writeColumnPrefs(prefs: ColumnPrefs, storage: Pick<Storage, "setItem"> | null = safeStorage()) {
  try {
    storage?.setItem(HOME_COLS_KEY, JSON.stringify(prefs));
  } catch {
    /* private mode / quota: just not remembered */
  }
}

function safeStorage(): Storage | null {
  try {
    return typeof window === "undefined" ? null : window.localStorage;
  } catch {
    return null;
  }
}

/** 这一列现在是否收起：点过就按点的，没点过空列收起。 */
export function isColumnCollapsed(id: HomeColumnId, count: number, prefs: ColumnPrefs): boolean {
  const v = prefs[id];
  return typeof v === "boolean" ? v : count === 0;
}

/** 「全部展开」：每列都记成展开。 */
export function expandAll(): ColumnPrefs {
  const out: ColumnPrefs = {};
  for (const c of HOME_COLUMNS) out[c.id] = false;
  return out;
}
