/**
 * v2.31.0 运单详情 · 导出轨迹：把这一单的物流节点存成 CSV（Excel 能直接打开，带 BOM）。
 */
import type { ApiTimelineEvent } from "./orderTimeline.ts";

const cell = (v: unknown) => {
  const s = v == null ? "" : String(v);
  // 防表格公式注入：= + - @ 开头的前面加 '
  const safe = /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
  return /[",\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
};

function beijing(v: ApiTimelineEvent["occurredAt"]): string {
  if (!v) return "";
  const t = new Date(v).getTime();
  if (!Number.isFinite(t)) return "";
  return new Intl.DateTimeFormat("zh-CN", {
    timeZone: "Asia/Shanghai",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  })
    .format(t)
    .replace(/\//g, "-");
}

export function trackCsv(meta: { name: string; trackingNo: string; carrier: string }, events: ApiTimelineEvent[]): string {
  const lines = [
    ["商品", "单号", "承运商"].map(cell).join(","),
    [meta.name, meta.trackingNo, meta.carrier].map(cell).join(","),
    "",
    ["时间（北京）", "物流动态"].map(cell).join(","),
    ...events.map((e) => [beijing(e.occurredAt), e.summary || e.rawText || ""].map(cell).join(",")),
  ];
  return "﻿" + lines.join("\r\n") + "\r\n";
}

export function trackFileName(trackingNo: string): string {
  const safe = (trackingNo || "运单").replace(/[^\w.-]+/g, "_").slice(0, 60);
  return `轨迹-${safe}.csv`;
}

export function downloadText(name: string, text: string, type = "text/csv;charset=utf-8") {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
