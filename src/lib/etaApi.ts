import { boardFetch, boardSend } from "./boardFetch.ts";
import { overdueDays, overdueText } from "../../shared/domain/arrival.ts";
import type { PortStat, WarehouseTrip } from "../domain/detailFocus.ts";
import { setCustomPlaces, type CustomPlace } from "../domain/places.ts";
import { shanghaiMinute } from "./shanghaiTime.ts";

/** 预计送达（v2.19.0）。和 server/services/eta.ts 的 EtaView 对应。 */
export type EtaEstimate = {
  from: string;
  likely: string;
  to: string;
  days: { n: number; p25: number; p50: number; p75: number };
  basis: "carrier" | "all";
  carrier: string | null;
};

export type EtaView = {
  ok: true;
  packageId: string;
  orderId: string | null;
  rowVersion: number | null;
  eta: string | null;
  manual: boolean;
  systemEta: string | null;
  /** 走转运的：哪天到转运仓；直邮是 null */
  warehouse?: { day: string | null; arrived: boolean } | null;
  delivered: boolean;
  startedAt: string | null;
  usedDays: number | null;
  estimate: EtaEstimate | null;
  /** v2.21.0 走转运、还没签收的包裹：入仓 / 国际与清关 / 国内派送；直邮的 null */
  phases?: EtaPhase[] | null;
};

export type EtaPhase = {
  key: "warehouse" | "intl" | "domestic";
  label: string;
  status: "done" | "current" | "todo";
  days: { n: number; p25: number; p50: number; p75: number } | null;
  usedDays: number | null;
};

/** 「2–3 天」「2 天」「不到 1 天」 */
export function daysRange(d: { p25: number; p75: number } | null): string {
  if (!d) return "";
  if (d.p75 <= 0) return "不到 1 天";
  if (d.p25 === d.p75) return `${d.p25} 天`;
  return `${d.p25}–${d.p75} 天`;
}

/** 三段进度条每段的宽度（按通常天数的中位数分；没有数据的段给一样宽）。 */
export function phaseWidths(phases: EtaPhase[]): number[] {
  const raw = phases.map((p) => Math.max(1, p.days?.p50 ?? 0));
  const known = phases.some((p) => p.days);
  const vals = known ? raw : phases.map(() => 1);
  const sum = vals.reduce((a, b) => a + b, 0);
  return vals.map((v) => Math.round((v / sum) * 1000) / 10);
}

/** 当前段填了多少（0–1）：已用天数 / 通常天数（中位数），最多 0.95，免得看着像走完了。 */
export function phaseFill(p: EtaPhase): number {
  if (p.status === "done") return 1;
  if (p.status === "todo") return 0;
  const typical = p.days?.p50 || 0;
  if (!typical || p.usedDays == null) return 0.5;
  return Math.min(0.95, Math.max(0.05, p.usedDays / typical));
}

/** 剩余时间拆分里的一行。 */
export function phaseRemainText(p: EtaPhase): string {
  if (p.status === "done") return "已完成";
  const usual = daysRange(p.days);
  if (p.status === "current") {
    const used = p.usedDays != null ? `已用 ${p.usedDays} 天` : "进行中";
    return usual ? `${used} / 通常 ${usual}` : used;
  }
  return usual ? `约 ${usual}` : "暂无数据";
}

export const etaKey = (packageId: string) => ["eta", packageId] as const;

export async function fetchPackageEta(packageId: string): Promise<EtaView> {
  const res = await boardFetch(`/api/packages/${encodeURIComponent(packageId)}/eta`, { cache: "no-store" });
  if (!res.ok) throw new Error(`读取预计送达失败：HTTP ${res.status}`);
  return (await res.json()) as EtaView;
}

export async function restoreSystemEta(orderId: string, expectedVersion: number | null): Promise<{ ok: boolean; message?: string }> {
  const res = await boardSend(`/api/orders/${encodeURIComponent(orderId)}/eta/restore`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(expectedVersion == null ? {} : { expectedVersion }),
  });
  const json = (await res.json().catch(() => ({}))) as { ok?: boolean; message?: string };
  return { ok: res.ok && json.ok !== false, message: json.message || (res.ok ? undefined : `服务端返回 ${res.status}`) };
}

/** 「12 月 16 日」；跨年时带年份（今年是哪年按北京时间）。 */
export function dayZh(day: string | null | undefined, nowYear = Number(shanghaiMinute(Date.now()).slice(0, 4))): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(day || "");
  if (!m) return "";
  const md = `${Number(m[2])} 月 ${Number(m[3])} 日`;
  return Number(m[1]) === nowYear ? md : `${m[1]} 年 ${md}`;
}

/** 「系统估算：12 月 13 日 – 12 月 15 日，最可能 12 月 14 日」里逗号后面那句之前的部分。 */
export function estimateRange(e: EtaEstimate, nowYear?: number): string {
  return e.from === e.to ? dayZh(e.likely, nowYear) : `${dayZh(e.from, nowYear)} – ${dayZh(e.to, nowYear)}`;
}

/** 「12 月 13 日 – 12 月 15 日，最可能 12 月 14 日」；三天一样就只写一个日期。 */
export function estimateText(e: EtaEstimate, nowYear?: number): string {
  return e.from === e.to ? dayZh(e.likely, nowYear) : `${estimateRange(e, nowYear)}，最可能 ${dayZh(e.likely, nowYear)}`;
}

/** 估算依据：「按 Acme Express 近 12 票已签收」/「按全部 30 票已签收（这家承运商不够 5 票）」 */
export function estimateBasis(e: EtaEstimate): string {
  return e.basis === "carrier" ? `按 ${e.carrier} 已签收的 ${e.days.n} 票` : `按全部已签收的 ${e.days.n} 票（这家承运商的票数不够）`;
}

/** 「已用 7 天 / 通常 12–14 天」 */
export function usedText(used: number | null, e: EtaEstimate | null): string {
  if (used == null) return "";
  const usual = e ? (e.days.p25 === e.days.p75 ? `${e.days.p50} 天` : `${e.days.p25}–${e.days.p75} 天`) : "";
  return usual ? `已用 ${used} 天 / 通常 ${usual}` : `已用 ${used} 天`;
}

/** 已走的天数占通常最长天数的比例（进度条用，0–1）。 */
export function usedRatio(used: number | null, e: EtaEstimate | null): number {
  if (used == null || !e) return 0;
  return Math.max(0, Math.min(1, used / Math.max(1, e.days.p75)));
}

/** 「预计 12 月 16 日到转运仓」「12 月 12 日已到转运仓」「到转运仓原定 12月10日，已过 3 天」 */
export function warehouseText(w: { day: string | null; arrived: boolean }, today: string): string {
  if (w.arrived) return w.day ? `${dayZh(w.day)}已到转运仓` : "已到转运仓";
  if (!w.day) return "";
  const late = overdueDays(w.day, today);
  return late ? `到转运仓${overdueText(w.day, late)}` : `预计 ${dayZh(w.day)}到转运仓`;
}

/** YYYY-MM-DD 比今天（上海）早吗。 */
export function isPastDay(day: string | null | undefined, todayDay: string): boolean {
  return Boolean(day && day < todayDay);
}

export function shanghaiToday(nowMs = Date.now()): string {
  return new Date(nowMs).toLocaleDateString("en-CA", { timeZone: "Asia/Shanghai" });
}

/** v2.46.0 各口岸清关用时（运单详情「当前焦点状态」）；顺带装上自定义地名，好认出口岸。 */
export type CustomsPortsView = { ok: true; ports: Record<string, PortStat>; samples: number; customPlaces: CustomPlace[]; trips?: Record<string, WarehouseTrip> };
export const CUSTOMS_PORTS_KEY = ["customs-ports"] as const;
export async function fetchCustomsPorts(): Promise<CustomsPortsView> {
  const res = await boardFetch("/api/customs/ports", { cache: "no-store" });
  if (!res.ok) throw new Error(`口岸清关统计读取失败：HTTP ${res.status}`);
  const view = (await res.json()) as CustomsPortsView;
  setCustomPlaces(view.customPlaces || []);
  return view;
}
