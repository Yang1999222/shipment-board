/** v3 P5 AI 的接口：小结、选品和压货建议、市场价和定价（server/routes/aiStock.ts）。 */
import type { MarketPriceBody, MarketPricePage, MarketPriceView, StockInsights, SummariesLatest, SummaryKind, SummaryView } from "../../shared/contracts/aiStock.ts";
import type { ProfitDim } from "../../shared/domain/stockInsights.ts";
import { boardFetch } from "./boardFetch.ts";
import { TRADE_KEY } from "./stockApi.ts";

export const SUMMARIES_KEY = ["ai-summaries"] as const;
// 挂在 TRADE_KEY 下面：卖出、改价之后跟着刷新
export const insightsKey = (dim: ProfitDim, from: string | null, to: string | null) => [...TRADE_KEY, "ai-insights", dim, from, to] as const;
export const MARKET_KEY = [...TRADE_KEY, "market"] as const;
export const marketKey = (title: string, sku: string | null) => [...MARKET_KEY, title, sku] as const;

async function call<T>(path: string, method = "GET", body?: unknown): Promise<T> {
  const res = await boardFetch(path, { method, cache: "no-store", ...(body === undefined ? {} : { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }) });
  const data = (await res.json().catch(() => null)) as (T & { ok?: boolean; message?: string }) | null;
  if (!res.ok || !data?.ok) throw new Error(data?.message || `没成功（HTTP ${res.status}）`);
  return data;
}
const query = (q: Record<string, string | null | undefined>) => new URLSearchParams(Object.entries(q).filter((e): e is [string, string] => Boolean(e[1]))).toString();

export const fetchSummaries = () => call<SummariesLatest>("/api/ai/summaries/latest");
export const regenerateSummary = (kind: SummaryKind) => call<{ summary: SummaryView }>("/api/ai/summaries/regenerate", "POST", { kind }).then((r) => r.summary);
export const fetchInsights = (dim: ProfitDim, from: string | null, to: string | null) => call<StockInsights>(`/api/ai/insights?${query({ dim, from, to })}`);
export const fetchMarket = (title: string, sku: string | null) => call<MarketPricePage>(`/api/market-prices?${query({ title, sku })}`);
export const addMarketPrice = (body: MarketPriceBody) => call<{ price: MarketPriceView }>("/api/market-prices", "POST", body);
export const deleteMarketPrice = (id: string) => call<object>(`/api/market-prices/${encodeURIComponent(id)}`, "DELETE");
