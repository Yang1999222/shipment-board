/**
 * v3 P5 AI：小结、选品和压货建议、市场价、定价。都带成本和利润，一条都不标 helper（帮手 403）。
 *
 *   GET    /api/ai/summaries/latest          最近的每日、每周小结
 *   POST   /api/ai/summaries/regenerate      {kind: "daily" | "weekly"} 重写现在这一份
 *   GET    /api/ai/insights?dim&from&to      选品（按品牌 / 分类 / 商品 / 渠道）+ 压货建议
 *   GET    /api/market-prices?title&sku      记过的市场价 + 定价建议
 *   POST   /api/market-prices                MarketPriceBody
 *   DELETE /api/market-prices/:id
 */
import { isProfitDim } from "../../shared/domain/stockInsights.ts";
import type { MarketPricePage } from "../../shared/contracts/aiStock.ts";
import { readBody, send } from "../http/respond.ts";
import type { Route } from "../http/router.ts";
import { currentActor } from "../identity.ts";
import { checkRateLimit } from "../rateLimit.ts";
import { addMarketPrice, deleteMarketPrice } from "../services/ai/marketPrices.ts";
import { adviceView, insightData, marketHistory, pricer, stockInsights, unsoldView } from "../services/ai/stockData.ts";
import { latestSummaries, regenerateSummary } from "../services/ai/summary.ts";
import { loadStock } from "../services/stock/view.ts";
import { isUuid } from "../services/trash.ts";

const DAY = /^\d{4}-\d{2}-\d{2}$/;

export const aiStockRoutes: Route[] = [
  { method: "GET", pattern: "/api/ai/summaries/latest", handle: async ({ res, db }) => send(res, 200, await latestSummaries(db)) },
  {
    method: "POST",
    pattern: "/api/ai/summaries/regenerate",
    handle: async ({ req, res, db }) => {
      const { kind } = ((await readBody(req)) || {}) as { kind?: unknown };
      if (kind !== "daily" && kind !== "weekly") return send(res, 400, { ok: false, message: "要说明是每日还是每周" });
      const limit = checkRateLimit("ai_call", currentActor());
      if (!limit.ok) {
        res.setHeader("Retry-After", String(limit.retryAfterSec));
        return send(res, 429, { ok: false, code: "rate_limited", message: limit.message });
      }
      send(res, 200, { ok: true, summary: await regenerateSummary(db, kind) });
    },
  },
  {
    method: "GET",
    pattern: "/api/ai/insights",
    handle: async ({ res, db, url }) => {
      const dim = url.searchParams.get("dim") ?? "brand";
      const day = (k: string) => url.searchParams.get(k) || null;
      const [from, to] = [day("from"), day("to")];
      if (!isProfitDim(dim) || [from, to].some((d) => d && !DAY.test(d))) return send(res, 400, { ok: false, message: "分组或日期不对" });
      send(res, 200, await stockInsights(db, await loadStock(db), { dim, from, to }));
    },
  },
  {
    method: "GET",
    pattern: "/api/market-prices",
    handle: async ({ res, db, url }) => {
      const title = (url.searchParams.get("title") ?? "").trim().slice(0, 500);
      const sku = url.searchParams.get("sku")?.slice(0, 60) || null;
      if (!title && !sku) return send(res, 400, { ok: false, message: "缺商品名" });
      const data = insightData(await loadStock(db));
      const { rows, same } = await marketHistory(db, data, { title, sku });
      const price = await pricer(db, data);
      send(res, 200, { ok: true, prices: rows, advice: adviceView(price.forUnits(same, title)), unsold: price.unsoldOf(same, sku).map(unsoldView), pieces: same.length } satisfies MarketPricePage);
    },
  },
  {
    method: "POST",
    pattern: "/api/market-prices",
    handle: async ({ req, res, db }) => {
      const r = await addMarketPrice(db, ((await readBody(req)) || {}) as Record<string, unknown>);
      send(res, r.ok ? 200 : r.status, r);
    },
  },
  {
    method: "DELETE",
    pattern: /^\/api\/market-prices\/([^/]+)$/,
    handle: async ({ res, db, match }) => {
      const r = isUuid(match[1]!) ? await deleteMarketPrice(db, match[1]!) : ({ ok: false, status: 404, message: "这条已经不在了" } as const);
      send(res, r.ok ? 200 : r.status, r);
    },
  },
];
