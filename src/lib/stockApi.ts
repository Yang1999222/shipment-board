/** v3 进销存接口（类型在 shared/contracts/stock.ts）。所有查询的 key 都以 TRADE_KEY 开头，改完一次全刷新。 */
import type {
  BatchSellBody, BatchSellFail, BoardToday, ListUnitsBody, ListUnitsResult, MailFix, MailFixLook, OrderCosts, PatchSaleBody, ReturnBody, SalesChannelView, SalesPage, SalesSummary, SaleView, SellBody, StockPage, StockQuery, StockUnitDetail, StockUnitView, UnpricedOrders,
} from "../../shared/contracts/stock.ts";
import type { RefundHint } from "../../shared/contracts/refundMail.ts";
import type { RefundView } from "../../shared/domain/refund.ts";
import { boardFetch } from "./boardFetch.ts";
import { markFreshPage } from "./freshPage.ts";

export const TRADE_KEY = ["trade"] as const;
export const stockKey = (q: StockQuery) => [...TRADE_KEY, "stock", q] as const;
export const unitKey = (id: string) => [...TRADE_KEY, "unit", id] as const;
export const salesKey = (q: SalesQuery) => [...TRADE_KEY, "sales", q] as const;
export const TODAY_KEY = [...TRADE_KEY, "today"] as const;
export const CHANNELS_KEY = [...TRADE_KEY, "channels"] as const;
export const summaryKey = (year?: number) => [...TRADE_KEY, "summary", year ?? 0] as const;

export type SalesQuery = { q?: string; status?: string; channel?: string; month?: string; page?: number; size?: number };

export async function call<T>(path: string, method = "GET", body?: unknown): Promise<T> {
  const res = await boardFetch(path, { method, cache: "no-store", ...(body === undefined ? {} : { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }) });
  const data = (await res.json().catch(() => null)) as (T & { ok?: boolean; message?: string }) | null;
  if (!res.ok || !data?.ok) throw Object.assign(new Error(data?.message || `没成功（HTTP ${res.status}）`), { status: res.status, body: data });
  return data;
}

function query(q: Record<string, unknown>): string {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(q)) if (v !== undefined && v !== "" && v !== false) p.set(k, v === true ? "1" : String(v));
  const s = p.toString();
  return s ? `?${s}` : "";
}
const enc = encodeURIComponent;

/** 首页「手上所有的货」第一页：main.tsx 一开始就去要，和 HomeToday 用同一个 key */
export const HOME_STOCK: StockQuery = { status: "instock", page: 1, size: 20 };
export const fetchStock = (q: StockQuery) => call<StockPage>(`/api/stock${query(q)}`);
export const fetchUnit = (id: string) => call<StockUnitDetail>(`/api/stock/units/${enc(id)}`);
/** 同一单里的几件，照给的先后。有一件不在了就报错，不悄悄少一件 */
export async function fetchUnits(ids: readonly string[]): Promise<StockUnitView[]> {
  const first = (await fetchUnit(ids[0]!)).unit;
  if (ids.length === 1) return [first];
  const all = new Map([[first.id, first]]);
  for (let page = 1, pages = 1; page <= pages; page++) {
    const r = await fetchStock({ order: first.orderId, status: "all", page, size: 200 });
    pages = Math.ceil(r.total / r.size);
    for (const u of r.units) all.set(u.id, u);
  }
  const units = ids.flatMap((id) => all.get(id) ?? []);
  if (units.length < ids.length) throw new Error("有件已经不在库存里了，刷新后再点。");
  return units;
}
/** 商家退款（v3.13.0）：这一单记过的，和记一笔 */
export const refundsKey = (orderId: string) => [...TRADE_KEY, "refunds", orderId] as const;
export const fetchRefunds = (orderId: string) => call<{ refunds: RefundView[]; /** 退款信里写着、还没记的 */ mails: RefundHint[] }>(`/api/stock/refunds/${enc(orderId)}`);
export const REFUND_MAILS_KEY = [...TRADE_KEY, "refund-mails"] as const;
export const fetchRefundMails = () => call<{ items: RefundHint[] }>("/api/tidy/refund-mails").then((r) => r.items);
/** 退款信里的钱不用记（skip），或者撤销 */
export const skipRefundMails = (mailIds: string[], skip: boolean) => call<{ ok: true }>("/api/tidy/refund-mails", "POST", { mailIds, skip });
export const addRefund = (orderId: string, body: { amount: string; currency: string; paidDay: string; note: string; unitIds: string[]; back: boolean; /** 照着哪几封退款信记的 */ mailIds?: string[] }) =>
  call<{ ids: string[]; /** 一起出库的几件 */ out: string[] }>(`/api/stock/refunds/${enc(orderId)}`, "POST", body);
/** 删掉一笔退款；刚记完就撤销的带上 out，那几件一起放回库存。一次请求做完，断网也不会只删一半。 */
export const removeRefund = (orderId: string, ids: string[], out: string[] = []) => call<{ ok: true }>(`/api/stock/refunds/${enc(orderId)}/remove`, "POST", { ids, out });
export const restoreRefund = (orderId: string, ids: string[]) => call<{ ok: true }>(`/api/stock/refunds/${enc(orderId)}/restore`, "POST", { ids });
export const ORDER_COSTS_KEY = [...TRADE_KEY, "order-costs"] as const;
export const fetchOrderCosts = () => call<{ orders: OrderCosts }>("/api/stock/order-costs").then((r) => r.orders);
export const MAIL_CHECK_KEY = [...TRADE_KEY, "mail-check"] as const;
/** 单上同名的几行加起来比信里多：说不准是记重了还是分开买的，写清楚让人看 */
export function lookText(l: MailFixLook, named: boolean): string {
  return `${named ? `「${l.name.slice(0, 20)}」` : ""}信里 ${l.said} 件，单上${l.rows === 2 ? "两" : ` ${l.rows} `}行共 ${l.have} 件，看一眼是不是同一样`;
}
export const fetchMailFixes = () => call<{ fixes: MailFix[] }>("/api/stock/mail-check").then((r) => r.fixes);
/** 按邮件改（apply），或以后不再提示（keep）。 */
export const resolveMailFixes = (body: { apply: string[] } | { keep: string[] }) => call<{ changed: number }>("/api/stock/mail-check", "POST", body);
export type StockSettings = { realizeDays: number; unsoldDays: number };
export const fetchStockSettings = () => call<StockSettings>("/api/stock/settings");
export const saveStockSettings = (body: StockSettings) => call<StockSettings>("/api/stock/settings", "PUT", body);
export const fetchToday = () => call<BoardToday>("/api/board/today");
export const fetchChannels = () => call<{ channels: SalesChannelView[] }>("/api/sales-channels").then((r) => r.channels);
export const listUnits = (body: ListUnitsBody) => call<ListUnitsResult>("/api/stock/list", "POST", body);
export const unlistUnits = (unitIds: string[]) => call<{ changed: number }>("/api/stock/unlist", "POST", { unitIds });
export const checkUnits = (unitIds: string[], state: "need" | "done") => call<{ changed: number }>("/api/stock/check", "POST", { unitIds, state });
export const writeOffUnits = (unitIds: string[], reason: string, note: string) => call<{ changed: number }>("/api/stock/write-off", "POST", { unitIds, reason, note });
export const restoreUnits = (unitIds: string[]) => call<{ changed: number }>("/api/stock/restore", "POST", { unitIds });
export const receivePackages = (packageIds: string[]) => call<{ changed: number }>("/api/stock/receive", "POST", { packageIds });
export const UNPRICED_KEY = [...TRADE_KEY, "unpriced"] as const;
export const fetchUnpriced = () => call<UnpricedOrders>("/api/stock/unpriced");
export const fillOrderDays = (items: { orderNo: string; day: string }[]) => call<{ changed: number }>("/api/stock/order-days", "POST", { items });
export const fillOrderCosts = (items: { orderId: string; amount: string; currency: string }[]) => call<{ changed: number }>("/api/stock/order-cost", "POST", { items });

export const fetchSales = (q: SalesQuery) => call<SalesPage>(`/api/sales${query(q)}`);
export const fetchSummary = (year?: number) => call<SalesSummary>(`/api/sales/summary${query({ year })}`);
export const fetchSale = (id: string) => call<{ sale: SaleView }>(`/api/sales/${enc(id)}`).then((r) => r.sale);
export const sellUnits = (body: SellBody) => call<{ sale: SaleView }>("/api/sales", "POST", body).then((r) => r.sale);
/** 没卖出、没出库的件，全部页都读回来（「分别卖出」用）。 */
export const SELLABLE_KEY = [...TRADE_KEY, "sellable"] as const;
export async function fetchSellable(): Promise<StockUnitView[]> {
  const all = new Map<string, StockUnitView>();
  for (let page = 1, pages = 1; page <= pages; page++) {
    const r = await fetchStock({ status: "instock", page, size: 200 });
    pages = Math.ceil(r.total / r.size);
    for (const u of r.units) if (!u.surplus) all.set(u.id, u);
  }
  return [...all.values()];
}
/** 一次记一批；失败时错误里带着是哪一件（batchFail）。 */
export const sellBatch = (body: BatchSellBody) => call<{ sales: SaleView[] }>("/api/sales/batch", "POST", body).then((r) => r.sales);
export const batchFail = (e: unknown) => ((e as { body?: BatchSellFail | null }).body ?? null);
export const patchSale = (id: string, body: PatchSaleBody) => call<{ sale: SaleView }>(`/api/sales/${enc(id)}`, "PATCH", body).then((r) => r.sale);
export const shipSale = (id: string, body: { shippingFee: string; shippedDay?: string }) => call<{ sale: SaleView }>(`/api/sales/${enc(id)}/ship`, "POST", body).then((r) => r.sale);
export const cancelSale = (id: string) => call<{ sale: SaleView }>(`/api/sales/${enc(id)}/cancel`, "POST", {}).then((r) => r.sale);
export const returnSale = (id: string, body: ReturnBody) => call<{ sale: SaleView }>(`/api/sales/${enc(id)}/return`, "POST", body).then((r) => r.sale);
export const realizeSale = (id: string) => call<{ sale: SaleView }>(`/api/sales/${enc(id)}/realize`, "POST", {}).then((r) => r.sale);

/** 从首页跳到库存 / 卖出页时带过去的筛选；取一次就清掉。 */
let stockPreset: StockQuery | null = null;
let salesPreset: SalesQuery | null = null;
export function presetStock(q: StockQuery) {
  stockPreset = q;
  markFreshPage("stock");
}
export function presetSales(q: SalesQuery) {
  salesPreset = q;
  markFreshPage("sales");
}
export function takeStockPreset(): StockQuery | null {
  const q = stockPreset;
  stockPreset = null;
  return q;
}
export function takeSalesPreset(): SalesQuery | null {
  const q = salesPreset;
  salesPreset = null;
  return q;
}
