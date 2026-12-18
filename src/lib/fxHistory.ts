/**
 * 汇率计算器的计算历史（v1.9.0）：每次按「=」/ 回车记一条，存在这台浏览器的
 * localStorage 里（和计算器的币种偏好一样，不上服务端、不进备份）。
 * 点一条可以把算式、币种、折扣恢复回计算器。
 */
import type { Adjustment } from "../fx/core/pricing/index.ts";

export const HISTORY_KEY = "fx.history.v1";
export const HISTORY_MAX = 50;

export type FxHistoryEntry = {
  id: string;
  /** ISO 时间 */
  at: string;
  /** 按「=」前的算式，原样（含 × ÷ −） */
  expr: string;
  /** 原币种 */
  from: string;
  /** 当时加的折扣 / 税 */
  adjustments: Adjustment[];
  /** 「9折 → 加10%税」这样的说明 */
  steps: string[];
  /** 算式结果（未算折扣）与折扣后的金额，原币，十进制字符串 */
  entered: string;
  final: string;
  /** 当时按当时汇率折合的人民币（原币就是人民币时不记） */
  cny?: string;
};

function isAdjustment(x: unknown): x is Adjustment {
  if (!x || typeof x !== "object") return false;
  const a = x as Record<string, unknown>;
  if (a.kind === "discount") return typeof a.factor === "string";
  if (a.kind === "addTax") return typeof a.rate === "string";
  if (a.kind === "taxRefund") return typeof a.rate === "string" && typeof a.region === "string";
  return false;
}

function isEntry(x: unknown): x is FxHistoryEntry {
  if (!x || typeof x !== "object") return false;
  const e = x as Record<string, unknown>;
  return (
    typeof e.id === "string" &&
    typeof e.at === "string" &&
    typeof e.expr === "string" &&
    typeof e.from === "string" &&
    typeof e.entered === "string" &&
    typeof e.final === "string" &&
    Array.isArray(e.adjustments) &&
    e.adjustments.every(isAdjustment) &&
    Array.isArray(e.steps) &&
    e.steps.every((s) => typeof s === "string") &&
    (e.cny === undefined || typeof e.cny === "string")
  );
}

/** 读历史；坏数据（手改过、旧格式）直接丢掉，不让页面出错。 */
export function parseHistory(raw: string | null): FxHistoryEntry[] {
  if (!raw) return [];
  try {
    const list = JSON.parse(raw) as unknown;
    return Array.isArray(list) ? list.filter(isEntry).slice(0, HISTORY_MAX) : [];
  } catch {
    return [];
  }
}

function sameCalc(a: FxHistoryEntry, b: Omit<FxHistoryEntry, "id" | "at">): boolean {
  return a.from === b.from && a.final === b.final && JSON.stringify(a.adjustments) === JSON.stringify(b.adjustments);
}

/**
 * 加一条到最前面，最多留 HISTORY_MAX 条。
 * 和最近一条算的是同一个结果（比如连按两次「=」，第二次算式已经是上次的结果）就不重复记。
 */
export function addHistory(
  list: FxHistoryEntry[],
  entry: Omit<FxHistoryEntry, "id" | "at">,
  now: Date = new Date(),
): FxHistoryEntry[] {
  if (list[0] && sameCalc(list[0], entry)) return list;
  const id = `${now.getTime().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  return [{ ...entry, id, at: now.toISOString() }, ...list].slice(0, HISTORY_MAX);
}

export function removeHistory(list: FxHistoryEntry[], id: string): FxHistoryEntry[] {
  return list.filter((e) => e.id !== id);
}

/** 「今天 14:05」「昨天 09:30」「12/3 18:00」「2025/12/3」 */
export function historyTime(iso: string, now: Date = new Date()): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const hm = `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
  const day = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const diff = Math.round((day(now) - day(d)) / 86_400_000);
  if (diff === 0) return `今天 ${hm}`;
  if (diff === 1) return `昨天 ${hm}`;
  if (d.getFullYear() === now.getFullYear()) return `${d.getMonth() + 1}/${d.getDate()} ${hm}`;
  return `${d.getFullYear()}/${d.getMonth() + 1}/${d.getDate()}`;
}
