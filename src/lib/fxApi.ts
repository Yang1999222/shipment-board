/**
 * 汇率 + 账单 API (server/routes/fx.ts). Rates are fetched by the server;
 * the page never calls an exchange-rate site itself.
 */
import { boardFetch } from "./boardFetch.ts";
import { dayInYear } from "./shanghaiTime.ts";

export type FxRatesView = {
  ok: boolean;
  base: "USD";
  /** rates[X] = X per 1 USD, decimal strings. */
  rates: Record<string, string>;
  /** live = today's quote · cache = an earlier day's · builtin = shipped snapshot */
  source: "live" | "cache" | "builtin";
  day: string;
  fetchedAt: string;
  stale: boolean;
  message?: string;
};

export type CnyValue = {
  cny: string;
  rate: string;
  rateDay: string;
  /** manual = 订单上锁定的汇率（汇率换算页写入，v2.3.0）。 */
  rateSource: "same" | "live" | "history" | "builtin" | "manual";
  exact: boolean;
};

export type BillOrder = {
  id: string;
  orderNo: string | null;
  platform: string;
  title: string;
  status: string;
  day: string;
  /** 没有下单日期，这一天是录入的日子 */
  dayRecorded?: true;
  currency: string | null;
  amount: string | null;
  cny: CnyValue | null;
  skipped?: "no_amount" | "unknown_currency" | "no_rate";
  /** v2.31.0 运单已删除、账单保留 */
  deleted?: true;
};

export type Bill = {
  ok: true;
  year: number;
  years: number[];
  total: {
    cny: string;
    counted: number;
    uncounted: number;
    cancelledExcluded: number;
    approximate: number;
    builtin: number;
  };
  months: { month: string; cny: string; count: number }[];
  byPlatform: { platform: string; cny: string; count: number }[];
  byCurrency: { currency: string; cny: string; count: number; amount: string }[];
  orders: BillOrder[];
  /** v3 这一年付的转运费、税费（按付款日）；不在上面的合计里 */
  fees?: { cny: string; count: number; uncounted: number; /** 商家退款（v3.13.0），按到账日 */ refunds?: { cny: string; count: number; uncounted: number } };
};

async function call<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await boardFetch(path, { cache: "no-store", ...init });
  let data: (T & { ok?: boolean; message?: string }) | null = null;
  try {
    data = await res.json();
  } catch {
    /* non-JSON */
  }
  if (!res.ok || !data) throw new Error(data?.message || `请求失败（HTTP ${res.status}）`);
  return data;
}

export function fetchFxRates() {
  return call<FxRatesView>("/api/fx/rates");
}

/** ok=false with rates still present = refresh failed, old rates kept. */
export function refreshFxRates() {
  return call<FxRatesView>("/api/fx/refresh", { method: "POST" });
}

export function fetchBill(year?: number) {
  return call<Bill>(year ? `/api/bill?year=${year}` : "/api/bill");
}

/** One shared formatter: building an Intl.NumberFormat per call cost ~0.1 ms × every order. */
export const CNY_2DP = new Intl.NumberFormat("zh-CN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

/** ¥1,234.56 */
export function formatCny(value: string | number) {
  const n = Number(value);
  if (!Number.isFinite(n)) return "—";
  return `¥${CNY_2DP.format(n)}`;
}

export const SKIP_LABEL: Record<NonNullable<BillOrder["skipped"]>, string> = {
  no_amount: "没有金额",
  unknown_currency: "币种认不出",
  no_rate: "没有这种币的汇率",
};

/** Which rate converted an amount: "11-03 汇率"（不是今年的带上年份） / "内置汇率" / "手动汇率"; "" for CNY. */
export function rateLabel(v: CnyValue | null | undefined, nowMs = Date.now()): string {
  if (!v || v.rateSource === "same") return "";
  if (v.rateSource === "builtin") return "内置汇率";
  if (v.rateSource === "manual") return "手动汇率";
  return `${dayInYear(v.rateDay, nowMs)} 汇率`;
}

/** The converted line under an order amount: "≈ ¥123.45（11-03 汇率）". */
export function describeCny(v: CnyValue | null | undefined, nowMs = Date.now()): string {
  if (!v || v.rateSource === "same") return "";
  return `≈ ${formatCny(v.cny)}（${rateLabel(v, nowMs)}）`;
}

/** Bill rows → CSV text (UTF-8 BOM so Excel opens Chinese correctly). */
export function billToCsv(bill: Bill): string {
  const esc = (s: unknown) => {
    let t = String(s ?? "");
    // Product names come from mail: a cell starting with = + - @ would run as
    // a formula in Excel (CSV injection). Plain numbers stay numbers.
    if (/^[=+\-@\t\r]/.test(t) && !/^-?\d+(\.\d+)?$/.test(t)) t = `'${t}`;
    return /[",\n\r]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t;
  };
  const head = ["下单日期", "平台", "订单号", "商品", "状态", "币种", "金额", "汇率(人民币/1单位)", "汇率日期", "折合人民币", "未计入原因", "日期说明"];
  const lines = bill.orders.map((o) =>
    [
      o.day,
      o.platform,
      o.orderNo || "",
      o.title,
      o.status,
      o.currency || "",
      o.amount || "",
      o.cny?.rate || "",
      o.cny && o.cny.rateSource !== "same" ? (o.cny.rateSource === "manual" ? "手动" : o.cny.rateDay) : "",
      o.cny?.cny || "",
      o.skipped ? SKIP_LABEL[o.skipped] : "",
      o.dayRecorded ? "没有下单日期，这是录入那天" : "",
    ]
      .map(esc)
      .join(","),
  );
  return `﻿${[head.join(","), ...lines].join("\r\n")}\r\n`;
}
