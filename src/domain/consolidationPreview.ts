/**
 * v2.35.0 我的转运 · 合箱预览（Stitch）：只是在本地核对能不能合箱、重量合计、
 * 最早的免费存放截止日，不下单、不调用转运商接口。
 *
 * 能合箱 = 同一家转运商、同一个仓库、都已入仓，并且至少 2 票。
 * 免费期截止 = 入仓日 + 仓库的免费存放天数（「转运仓库」里设的）。日期按上海时间。
 */

export const CONSOLIDATE_MIN = 2;

export type PreviewParcel = {
  id: string;
  forwarder: string;
  forwarderName: string;
  /** Matched warehouse (code / name / freeDays) or null when the text matches none. */
  warehouse: { id: string; code: string; name: string; freeDays: number } | null;
  /** What the package records as its warehouse, even when it matches none. */
  warehouseText: string | null;
  atWarehouse: boolean;
  weightKg: number | null;
  /** ISO time; null = unknown. */
  inboundAt: string | null;
};

export type ParcelDeadline = { day: string; daysLeft: number } | null;

export type PreviewIssue = { id: string; reason: string };

export type ConsolidationPreview = {
  ok: boolean;
  /** The line under 「待合箱包裹明细」. */
  guard: string;
  count: number;
  /** Sum of the known weights; missing = how many have none. */
  weightKg: number;
  weightMissing: number;
  /** Forwarder · warehouse of the group (from the first parcel). */
  head: { forwarderName: string; warehouseName: string; warehouseCode: string | null } | null;
  earliest: (ParcelDeadline & { id: string }) | null;
  deadlines: Record<string, ParcelDeadline>;
  issues: PreviewIssue[];
};

const DAY = 86_400_000;
const OFFSET = 8 * 3_600_000;

function shDay(ms: number): string {
  return new Date(ms + OFFSET).toISOString().slice(0, 10);
}

function dayMs(day: string): number {
  return Date.parse(`${day}T00:00:00Z`);
}

export function addDays(day: string, n: number): string {
  return new Date(dayMs(day) + n * DAY).toISOString().slice(0, 10);
}

/** Free storage ends on inbound day + freeDays; daysLeft counts from today (negative = overdue). */
export function freeDeadline(p: Pick<PreviewParcel, "inboundAt" | "warehouse">, nowMs: number): ParcelDeadline {
  if (!p.inboundAt || !p.warehouse) return null;
  const t = Date.parse(p.inboundAt);
  if (!Number.isFinite(t)) return null;
  const day = addDays(shDay(t), p.warehouse.freeDays);
  return { day, daysLeft: Math.round((dayMs(day) - dayMs(shDay(nowMs))) / DAY) };
}

function whKey(p: PreviewParcel): string {
  return p.warehouse ? `id:${p.warehouse.id}` : `text:${(p.warehouseText || "").trim().toLowerCase()}`;
}

export function buildPreview(parcels: PreviewParcel[], nowMs: number): ConsolidationPreview {
  const deadlines: Record<string, ParcelDeadline> = {};
  for (const p of parcels) deadlines[p.id] = freeDeadline(p, nowMs);
  const issues: PreviewIssue[] = [];
  const first = parcels[0];

  for (const p of parcels) {
    if (!p.atWarehouse) issues.push({ id: p.id, reason: "还没入仓" });
    if (!p.warehouse && !(p.warehouseText || "").trim()) issues.push({ id: p.id, reason: "没记在哪个仓库" });
  }
  if (first) {
    for (const p of parcels.slice(1)) {
      if (p.forwarder !== first.forwarder) issues.push({ id: p.id, reason: `转运商不同（${p.forwarderName}）` });
      else if ((p.warehouse || p.warehouseText) && (first.warehouse || first.warehouseText) && whKey(p) !== whKey(first)) {
        issues.push({ id: p.id, reason: `不在同一个仓库（${p.warehouse?.name || p.warehouseText}）` });
      }
    }
  }

  let weightKg = 0;
  let weightMissing = 0;
  for (const p of parcels) {
    if (p.weightKg != null && Number.isFinite(p.weightKg)) weightKg += p.weightKg;
    else weightMissing += 1;
  }

  let earliest: ConsolidationPreview["earliest"] = null;
  for (const p of parcels) {
    const d = deadlines[p.id];
    if (d && (!earliest || d.day < earliest.day)) earliest = { ...d, id: p.id };
  }

  const tooFew = parcels.length < CONSOLIDATE_MIN;
  const ok = !tooFew && issues.length === 0;
  const guard = tooFew
    ? `合箱至少需要 ${CONSOLIDATE_MIN} 票同仓已入仓包裹（请返回列表补充选择）`
    : issues.length
      ? `有 ${new Set(issues.map((i) => i.id)).size} 票不满足合箱条件，移除或返回列表重新选择`
      : "满足合箱条件（同转运商、同仓库、已入仓且不少于 2 票）";

  return {
    ok,
    guard,
    count: parcels.length,
    weightKg: Math.round(weightKg * 1000) / 1000,
    weightMissing,
    head: first
      ? {
          forwarderName: first.forwarderName,
          warehouseName: first.warehouse?.name || first.warehouseText || "未记仓库",
          warehouseCode: first.warehouse?.code || null,
        }
      : null,
    earliest,
    deadlines,
    issues,
  };
}

/**
 * v2.43.0 勾选条上的「合箱预览」能不能点（Stitch `ui_3.md` 第二节 4）：
 * 同转运商、同仓库、都「已入仓」、至少 2 票。不行时给一句原因，按这个顺序只报第一条：
 * 票数不够 → 含没入仓的（列出它们的阶段）→ 跨转运商 → 没记仓库 → 跨仓库。
 */
export function consolidateGate(
  parcels: (Pick<PreviewParcel, "forwarder" | "forwarderName" | "warehouse" | "warehouseText" | "atWarehouse"> & {
    stageLabel: string;
  })[],
): { ok: boolean; reason: string } {
  if (parcels.length < CONSOLIDATE_MIN) {
    return { ok: false, reason: `合箱至少要 ${CONSOLIDATE_MIN} 票（已选 ${parcels.length} 票）` };
  }
  const notIn = [...new Set(parcels.filter((p) => !p.atWarehouse).map((p) => p.stageLabel))];
  if (notIn.length) return { ok: false, reason: `仅「已入仓」包裹可合箱（当前含：${notIn.join("、")}）` };
  const fwd = [...new Set(parcels.map((p) => p.forwarderName))];
  if (fwd.length > 1) return { ok: false, reason: `跨转运商不能合箱（${fwd.join("、")}）` };
  if (parcels.some((p) => !p.warehouse && !(p.warehouseText || "").trim())) {
    return { ok: false, reason: "有包裹没记在哪个仓库，先在行里填上仓库" };
  }
  const key = (p: (typeof parcels)[number]) =>
    p.warehouse ? `id:${p.warehouse.id}` : `text:${(p.warehouseText || "").trim().toLowerCase()}`;
  const names = [...new Set(parcels.map((p) => p.warehouse?.name || (p.warehouseText || "").trim()))];
  if (new Set(parcels.map(key)).size > 1) return { ok: false, reason: `跨仓库不能合箱（${names.join("、")}）` };
  return { ok: true, reason: `可合箱：${fwd[0]} · ${names[0]} · ${parcels.length} 票` };
}

/** 「#SIM-CON-20261214-2」: the n-th simulated sheet of the day. */
export function simSheetId(nowMs: number, n: number): string {
  return `SIM-CON-${shDay(nowMs).replace(/-/g, "")}${n > 1 ? `-${n}` : ""}`;
}

/** 「12-25」. */
export function shortDay(day: string): string {
  return day.slice(5);
}

/** Plain text to paste into a forwarder's site or a chat. */
export function previewText(
  sheet: string,
  rows: { name: string; trackingNo: string | null; weightKg: number | null; deadline: ParcelDeadline }[],
  p: ConsolidationPreview,
): string {
  const lines = [
    `模拟合箱预览单 #${sheet}（未实际下单）`,
    p.head ? `${p.head.forwarderName} · ${p.head.warehouseName}${p.head.warehouseCode ? `（${p.head.warehouseCode}）` : ""}` : "",
    `${p.count} 票 · 重量合计 ${p.weightKg.toFixed(2)} kg${p.weightMissing ? `（${p.weightMissing} 票没填重量）` : ""}${p.earliest ? ` · 最早免费期截止 ${shortDay(p.earliest.day)}` : ""}`,
    ...rows.map(
      (r, i) =>
        `${i + 1}. ${r.name} · ${r.trackingNo || "无单号"} · ${r.weightKg != null ? `${r.weightKg.toFixed(2)} kg` : "重量未填"}${r.deadline ? ` · 免费期至 ${shortDay(r.deadline.day)}` : ""}`,
    ),
  ];
  return lines.filter(Boolean).join("\n");
}
