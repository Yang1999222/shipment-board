/**
 * v2.42.0 清单表格（Stitch v1.7.1 `ui_2.md`）：可选列、两段单号、当前页多选。
 * 纯函数，组件在 components/LedgerTable.tsx。
 */
import { homeColumnForShipment } from "./homePipeline.ts";
import type { Shipment } from "../types.ts";

export type LedgerColumnId = "intl" | "cn" | "stage" | "latest" | "eventAt" | "eta" | "remark" | "cost";

export const LEDGER_COLUMNS: { id: LedgerColumnId; label: string; defaultOn: boolean }[] = [
  { id: "intl", label: "国际段单号", defaultOn: true },
  { id: "cn", label: "国内段单号", defaultOn: true },
  { id: "stage", label: "当前阶段", defaultOn: true },
  { id: "latest", label: "核实与更新", defaultOn: true },
  { id: "cost", label: "成本", defaultOn: true },
  { id: "eventAt", label: "物流时间", defaultOn: false },
  { id: "eta", label: "预计送达", defaultOn: false },
  { id: "remark", label: "备注", defaultOn: false },
];

export const LEDGER_COLUMNS_KEY = "wuliu-ledger-cols-v1";

type Store = Pick<Storage, "getItem" | "setItem">;

function store(): Store | null {
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    return null;
  }
}

/** 显示哪些可选列（按 LEDGER_COLUMNS 的顺序）。没存过或存坏了用默认。 */
export function readLedgerColumns(s: Store | null = store()): LedgerColumnId[] {
  const defaults = LEDGER_COLUMNS.filter((c) => c.defaultOn).map((c) => c.id);
  try {
    const raw = s?.getItem(LEDGER_COLUMNS_KEY);
    if (!raw) return defaults;
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return defaults;
    const want = new Set(parsed.filter((x): x is string => typeof x === "string"));
    return LEDGER_COLUMNS.filter((c) => want.has(c.id)).map((c) => c.id);
  } catch {
    return defaults;
  }
}

export function writeLedgerColumns(ids: LedgerColumnId[], s: Store | null = store()): void {
  try {
    s?.setItem(LEDGER_COLUMNS_KEY, JSON.stringify(ids));
  } catch {
    /* 存不了就只在这次有效 */
  }
}

export function toggleLedgerColumn(ids: LedgerColumnId[], id: LedgerColumnId): LedgerColumnId[] {
  const on = new Set(ids);
  if (on.has(id)) on.delete(id);
  else on.add(id);
  return LEDGER_COLUMNS.filter((c) => on.has(c.id)).map((c) => c.id);
}

/** 国际段 / 国内段单号：不逐行查分段，按看板列粗分。"" 表示没有。 */
export function trackLegs(s: Shipment): { intl: string; domestic: string; domesticVerified: boolean } {
  const track = String(s.trackingNo || "").trim();
  if (!track) return { intl: "", domestic: "", domesticVerified: false };
  if (homeColumnForShipment(s) === "domestic") {
    const verified = /已核实|核实通过|国内段/.test(String(s.latest || "")) || s.status === "待取件";
    return { intl: "", domestic: track, domesticVerified: verified };
  }
  return { intl: track, domestic: "", domesticVerified: false };
}

/** 行的身份：选择、焦点恢复都用它。 */
export function anchorOf(s: Shipment): string {
  return s.pageId || s.id;
}

/** 批量复制：所选运单的国际段单号，去重，一行一个；没有国际段的跳过。 */
export function intlNumbersOf(shipments: Shipment[]): string[] {
  const seen = new Set<string>();
  for (const s of shipments) {
    const n = trackLegs(s).intl;
    if (n) seen.add(n);
  }
  return [...seen];
}

/** 表头复选框：当前页全选 → 全不选；否则补齐当前页。 */
export function toggleAllOnPage(selected: ReadonlySet<string>, pageIds: string[]): Set<string> {
  const allOn = pageIds.length > 0 && pageIds.every((id) => selected.has(id));
  return allOn ? new Set() : new Set(pageIds);
}

export function pageSelectionState(selected: ReadonlySet<string>, pageIds: string[]): "none" | "some" | "all" {
  const n = pageIds.filter((id) => selected.has(id)).length;
  if (n === 0) return "none";
  return n === pageIds.length ? "all" : "some";
}
