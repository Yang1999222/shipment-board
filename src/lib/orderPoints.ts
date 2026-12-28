/**
 * 订单详情 · 金额与积分（v2.17.0，Stitch「订单详情 · 日本亚马逊积分」）。
 * orders.amount 一直是实付（已扣积分）；积分 1 pt = 1 日元，只在日元订单里折算抵扣金额。
 */
import { AMAZON_SITES, siteFromPlatform } from "../../shared/domain/amazonSite.ts";
import { parseAmountText } from "../domain/orderInput.ts";
import { boardSend } from "./boardFetch.ts";
import type { ApiOrder } from "./ordersApi.ts";
import { money } from "./orderDrawer.ts";

export type PointsStatus = "pending" | "received" | "revoked";

export const POINTS_STATUS_OPTIONS: { id: PointsStatus | ""; label: string }[] = [
  { id: "pending", label: "待到账" },
  { id: "received", label: "已到账" },
  { id: "revoked", label: "已撤销" },
  { id: "", label: "未记录" },
];

export const pointsStatusLabel = (s: PointsStatus | null | undefined) => POINTS_STATUS_OPTIONS.find((o) => o.id === (s || ""))?.label || "未记录";

/** 常用积分的平台（没记积分时也显示「金额与积分」里的积分行，提醒可以记）。 */
export function isPointsPlatform(platform: string | null | undefined): boolean {
  return /日本亚马逊|amazon\.co\.jp|日亚|楽天|乐天|rakuten|yahoo.*(ショッピング|shopping)|雅虎/i.test(platform || "");
}

/** 1 pt 值多少（订单币种）：只有日元订单是 1；别的币种不折算。 */
export function pointValue(currency: string | null | undefined): number | null {
  return (currency || "").toUpperCase() === "JPY" ? 1 : null;
}

export type PointsView = {
  paid: string;
  /** 抵扣前应付：填了用填的；没填但用了积分（日元单）就是实付 + 积分 */
  pre: string;
  preIsEstimate: boolean;
  usedText: string;
  earned: number | null;
  status: PointsStatus | null;
  /** 填了抵扣前应付时：实付 + 积分抵扣 和它对不上的差额（正 = 实付偏少） */
  mismatch: string;
  /** 有没有记过任何积分信息 */
  hasPoints: boolean;
};

/** 打开表单时先选好的币种：订单登记过的；没登记就看是哪个亚马逊站；都看不出就空着让人选（v3.13.0） */
export function startCurrency(order: Pick<ApiOrder, "currency" | "platform">): string {
  const site = siteFromPlatform(order.platform || "");
  return (order.currency || "").toUpperCase() || (site ? AMAZON_SITES[site].currency : "");
}

/** 填的实付：看不出是多少、有数字没选币种的不存。changed 为 null = 金额和币种都没动，不用存。 */
export function readPaid(
  order: Pick<ApiOrder, "amount" | "currency">,
  text: string,
  currency: string,
): { changed: { amount: string | null; currency: string | null } | null } | { error: string } {
  const typed = text.trim() ? parseAmountText(text) : null;
  if (text.trim() && !typed) return { error: "实付金额看不出是多少，请只写一个数字" };
  if (typed && !currency) return { error: "请选择实付金额的币种" };
  const had = order.amount != null && order.amount !== "" ? Number(order.amount) : null;
  const now = typed ? Number(typed.amount) : null;
  // 没有金额时，光是替人先选好的币种不算改动
  if (had === now && (now == null || (order.currency || "").toUpperCase() === currency)) return { changed: null };
  return { changed: { amount: typed?.amount ?? null, currency: currency || null } };
}

type Line = { quantity: number; unitPrice?: string | null; cancelled?: boolean };

/** 商品行合计（单价 × 数量，取消的不算；有一行没单价就算不出，返回 ""）。 */
export function itemsTotal(items: Line[], currency: string | null | undefined): string {
  const live = items.filter((i) => !i.cancelled);
  if (!live.length || live.some((i) => i.unitPrice == null || i.unitPrice === "" || !Number.isFinite(Number(i.unitPrice)))) return "";
  const sum = live.reduce((acc, i) => acc + Number(i.unitPrice) * (i.quantity || 1), 0);
  return money(String(Math.round(sum * 10000) / 10000), currency);
}

export function pointsView(order: Pick<ApiOrder, "amount" | "currency" | "pointsUsed" | "pointsEarned" | "pointsStatus" | "preDiscountAmount">): PointsView {
  const cur = order.currency;
  const per = pointValue(cur);
  const used = order.pointsUsed ?? null;
  const paidN = order.amount != null && order.amount !== "" ? Number(order.amount) : null;
  const deduction = used != null && per != null ? used * per : null;
  let pre = "";
  let preIsEstimate = false;
  let mismatch = "";
  if (order.preDiscountAmount != null && order.preDiscountAmount !== "") {
    pre = money(order.preDiscountAmount, cur);
    if (paidN != null && Number.isFinite(paidN)) {
      const diff = Number(order.preDiscountAmount) - paidN - (deduction ?? 0);
      if (Math.abs(diff) >= 0.005) mismatch = money(String(Math.round(diff * 100) / 100), cur);
    }
  } else if (deduction && paidN != null && Number.isFinite(paidN)) {
    pre = money(String(paidN + deduction), cur);
    preIsEstimate = true;
  }
  const usedText =
    used == null ? "" : `${used.toLocaleString("en-US")} pt${deduction != null ? `（抵扣 ${money(String(deduction), cur)}）` : ""}`;
  return {
    paid: money(order.amount, cur),
    pre,
    preIsEstimate,
    usedText,
    earned: order.pointsEarned ?? null,
    status: order.pointsStatus ?? null,
    mismatch,
    hasPoints: used != null || order.pointsEarned != null || Boolean(order.pointsStatus) || Boolean(order.preDiscountAmount),
  };
}

export async function saveOrderPoints(
  orderId: string,
  body: { pointsUsed: string; pointsEarned: string; pointsStatus: PointsStatus | ""; preDiscountAmount: string },
): Promise<{ ok: boolean; message?: string; field?: string }> {
  const res = await boardSend(`/api/orders/${encodeURIComponent(orderId)}/points`, {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  const json = (await res.json().catch(() => ({}))) as { message?: string; field?: string };
  return { ok: res.ok, message: json.message || (res.ok ? undefined : `服务端返回 ${res.status}`), field: json.field };
}
