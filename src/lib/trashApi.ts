/**
 * v2.31.0 删除运单 · 最近删除（server/routes/trash.ts）。
 */
import { boardFetch } from "./boardFetch.ts";
import type { DeletePreview } from "../../shared/domain/deletePreview.ts";
import type { Shipment } from "../types.ts";
import { dayInYear, shanghaiMinute } from "./shanghaiTime.ts";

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

export type DeleteReply = { ok: true; deleted: TrashEntry[]; missing: unknown[] } | { ok: false; message: string };
export type RestoreReply = { ok: true; restored: TrashEntry[]; failed: { id: string; title: string; reason: string }[]; /** 恢复成了，但有一处和删之前不一样 */ notes: { id: string; title: string; note: string }[] };

/** react-query key：设置 · 最近删除。 */
export const TRASH_KEY = ["trash"] as const;
/** 剩余天数 ≤ 这个数标黄。 */
export const TRASH_WARN_DAYS = 7;

async function json<T>(res: Response, what: string): Promise<T> {
  const data = (await res.json().catch(() => null)) as (T & { message?: string }) | null;
  if (!res.ok || !data) throw new Error(data?.message || `${what}失败（HTTP ${res.status}）`);
  return data;
}

export async function deleteShipments(
  items: { orderId: string; packageId: string | null; stageLabel?: string }[],
  withBill: boolean,
): Promise<DeleteReply> {
  const res = await boardFetch("/api/shipments/delete", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ items, withBill }),
  });
  return json<DeleteReply>(res, "删除");
}

/** 能删的那几个（服务端台账里的）：删除和删之前先看一眼用同一份 */
export const deleteTargets = (list: readonly Shipment[]) => list.filter((s) => s.source === "server" && s.serverOrderId).map((s) => ({ orderId: s.serverOrderId!, packageId: s.serverPackageId || null }));

/** 删之前先看一眼：是不是整单都删、包裹上记着多少钱 */
export async function previewDelete(list: readonly Shipment[]): Promise<DeletePreview> {
  const res = await boardFetch("/api/shipments/delete/preview", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ items: deleteTargets(list) }) });
  return (await json<{ preview: DeletePreview }>(res, "查看")).preview;
}

/** null、"slow" = 还在查；"error" = 没查到，照样能删 */
export type PreviewState = DeletePreview | "slow" | "error" | null;
/**
 * 删除框等这一眼的结果。过了 say 毫秒还没回来就说在等什么；过了 giveUp 毫秒不再等，按没查到算，「删除」放开——
 * 请求没有时限，网断在半路上时按钮会一直灰着。晚到的结果照样用。返回的函数：框关掉了，不再管。
 */
export function watchPreview(asked: Promise<DeletePreview>, on: (v: PreviewState) => void, { say = 500, giveUp = 4000 } = {}): () => void {
  let off = false;
  const late = [setTimeout(() => on("slow"), say), setTimeout(() => on("error"), giveUp)];
  const stop = () => late.forEach(clearTimeout);
  const end = (v: PreviewState) => {
    stop();
    if (!off) on(v);
  };
  void asked.then(end, () => end("error"));
  return () => {
    off = true;
    stop();
  };
}

export async function fetchTrash(): Promise<{ ok: true; days: number; items: TrashEntry[] }> {
  const res = await boardFetch("/api/trash", { cache: "no-store" });
  return json(res, "读取最近删除");
}

export async function restoreTrash(ids: string[]): Promise<RestoreReply> {
  const res = await boardFetch("/api/trash/restore", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ ids }),
  });
  return json<RestoreReply>(res, "恢复");
}

/** 恢复完的提示条怎么写；toRead：里面有要人看完再去核对的。 */
export function restoreText(r: Pick<RestoreReply, "restored" | "failed" | "notes">): { text: string; toRead: boolean } {
  const MAX = 3;
  // 商品名可能很长，别把后面要看的话挤到老远
  const short = (title: string) => (title.length > 24 ? `${title.slice(0, 24)}…` : title);
  const { restored, failed, notes } = r;
  const why = failed[0] ? `${short(failed[0].title)}：${failed[0].reason}` : "";
  if (!restored.length) return { text: `没有恢复。${why}`, toRead: true };
  const head = restored.length === 1 ? `已恢复 ${short(restored[0]!.title)}` : `已恢复 ${restored.length} 个运单`;
  if (!failed.length && !notes.length) return { text: `${head}，已重新开始物流跟踪`, toRead: false };
  const more = notes.slice(MAX);
  const said = [
    head,
    ...(why ? [`${failed.length} 个没有恢复，${why}`] : []),
    ...notes.slice(0, MAX).map((n) => (restored.length === 1 ? n.note : `${short(n.title)}：${n.note}`)),
    ...(more.length ? [`还有 ${more.length} 处也要核对：${[...new Set(more.map((n) => short(n.title)))].slice(0, MAX).join("、")}`] : []),
  ];
  return { text: `${said.join("。")}。`, toRead: true };
}

export async function purgeTrash(ids: string[] | "all"): Promise<{ ok: true; purged: number }> {
  const res = await boardFetch("/api/trash/purge", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(ids === "all" ? { all: true } : { ids }),
  });
  return json(res, "永久删除");
}

/** 只有服务端台账里的卡片能删。 */
export function canDelete(s: Shipment): boolean {
  return s.source === "server" && Boolean(s.serverOrderId);
}

/** 在途（清关、派送、国际运输…）：删除前额外提醒。 */
export function inTransit(s: Shipment): boolean {
  const st = s.packageStage || "";
  return !["delivered", "cancelled", "pending_ship"].includes(st) && !/签收|取消|完成/.test(s.status || "");
}

/** 最近删除的搜索：商品名、单号、平台。 */
export function matchTrash(e: TrashEntry, q: string): boolean {
  const needle = q.trim().toLowerCase();
  if (!needle) return true;
  return [e.title, e.trackingNo, e.platform].some((v) => v && v.toLowerCase().includes(needle));
}

/** 「今天 10:24」/「11-20」，不是今年的带上年份（北京时间）。 */
export function formatDeletedAt(iso: string, nowMs = Date.now()): string {
  const fmt = (ms: number, opts: Intl.DateTimeFormatOptions) =>
    new Intl.DateTimeFormat("zh-CN", { timeZone: "Asia/Shanghai", ...opts }).format(ms);
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return "—";
  const day = (ms: number) => fmt(ms, { year: "numeric", month: "2-digit", day: "2-digit" });
  if (day(t) === day(nowMs)) return `今天 ${fmt(t, { hour: "2-digit", minute: "2-digit", hour12: false })}`;
  if (day(t) === day(nowMs - 86_400_000)) return `昨天 ${fmt(t, { hour: "2-digit", minute: "2-digit", hour12: false })}`;
  return dayInYear(shanghaiMinute(t), nowMs);
}
