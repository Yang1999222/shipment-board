/** 把库存总表那一份数据接到选品、压货、定价的规则上（shared/domain/stockInsights.ts）；数字和库存页、卖出页同一个来源。 */
import { desc, eq, gte, inArray, or } from "drizzle-orm";
import type { MarketPriceView, PriceAdviceView, StockInsights, UnsoldRowView } from "../../../shared/contracts/aiStock.ts";
import { centsText, toCents, type SaleStatus } from "../../../shared/domain/costing.ts";
import { marketSource, type MarketSource } from "../../../shared/domain/marketSearch.ts";
import { nameKey } from "../../../shared/domain/stock.ts";
import { adviceForProduct, MARKET_FRESH_DAYS, profitBy, sameProduct, unsoldAdvice, type InsightData, type InsightUnit, type MarketRef, type PriceAdvice, type ProfitDim, type UnsoldAdvice } from "../../../shared/domain/stockInsights.ts";
import type { AppDb } from "../../db/client.ts";
import { marketPrices, salesChannels } from "../../db/schema.ts";
import { amountToCny, loadFxIndex, shanghaiDay, type FxRow } from "../fxRates.ts";
import type { StockData } from "../stock/view.ts";

export function insightData(data: StockData): InsightData {
  return {
    units: data.units,
    byId: data.byId,
    sales: data.sales.map((s) => ({
      id: s.id, status: s.status as SaleStatus, soldDay: shanghaiDay(s.soldAt), price: toCents(s.price)!, platformFee: toCents(s.platformFee)!, shippingFee: toCents(s.shippingFee)!,
      shipped: Boolean(s.shippedAt), channelId: s.channelId, channelName: s.channelName, unitIds: s.unitIds,
    })),
  };
}

export async function channelRates(db: AppDb): Promise<Map<string, number | null>> {
  const rows = await db.select({ id: salesChannels.id, rate: salesChannels.defaultFeeRate, disabled: salesChannels.disabled }).from(salesChannels);
  return new Map(rows.filter((r) => !r.disabled).map((r) => [r.id, r.rate == null ? null : Number(r.rate)]));
}

export type MarketRow = typeof marketPrices.$inferSelect;

export function marketView(r: MarketRow, fx: FxRow[]): MarketPriceView {
  const day = shanghaiDay(r.observedAt);
  return { id: r.id, title: r.title, source: r.source as MarketSource, sourceName: marketSource(r.source)?.name ?? r.source, price: String(Number(r.price)), currency: r.currency, cny: centsText(toCents(amountToCny(fx, r.price, r.currency, day)?.cny)), url: r.url, day };
}

const refOf = (v: MarketPriceView): MarketRef => ({ id: v.id, source: v.source, sourceName: v.sourceName, kind: marketSource(v.source)?.kind ?? "buy", cents: toCents(v.cny), day: v.day });

/** 一次读好费率、汇率和近期市场价，之后给每一款定价都不用再查库。 */
export async function pricer(db: AppDb, data: InsightData, now = Date.now()) {
  const [rates, fx, rows] = await Promise.all([
    channelRates(db),
    loadFxIndex(db),
    db.select().from(marketPrices).where(gte(marketPrices.observedAt, new Date(now - (MARKET_FRESH_DAYS + 1) * 86_400_000))).orderBy(desc(marketPrices.observedAt)),
  ]);
  const today = shanghaiDay(new Date(now));
  const forUnits = (same: InsightUnit[], title: string): PriceAdvice => {
    const keys = new Set([nameKey(title), ...same.map((u) => nameKey(u.name))]);
    const listings = new Set(same.map((u) => u.listingId).filter(Boolean));
    const market = rows.filter((r) => keys.has(r.titleKey) || (r.listingId && listings.has(r.listingId))).map((r) => refOf(marketView(r, fx)));
    return adviceForProduct(data, same, { market, rates, today });
  };
  const unsold = (): UnsoldAdvice[] => unsoldAdvice(data, (u) => forUnits(sameProduct(data, { title: u.name, sku: u.sku }), u.name));
  return {
    forUnits,
    unsold,
    /** 这一款里压着的几条：从同一份压货建议里挑，不另外算。问的就是那个商家编码的排前面。 */
    unsoldOf: (same: readonly InsightUnit[], sku?: string | null): UnsoldAdvice[] => {
      const ids = new Set(same.map((u) => u.id));
      return unsold().filter((r) => r.unitIds.some((id) => ids.has(id))).sort((a, b) => Number(b.sku === sku) - Number(a.sku === sku));
    },
  };
}

export async function marketHistory(db: AppDb, data: InsightData, q: { title: string; sku?: string | null }): Promise<{ rows: MarketPriceView[]; same: InsightUnit[] }> {
  const same = sameProduct(data, q);
  const listings = [...new Set(same.map((u) => u.listingId).filter((x): x is string => Boolean(x)))];
  const keys = [...new Set([nameKey(q.title), ...same.map((u) => nameKey(u.name))])].filter(Boolean);
  if (!keys.length && !listings.length) return { rows: [], same };
  const [fx, rows] = await Promise.all([
    loadFxIndex(db),
    db.select().from(marketPrices).where(or(inArray(marketPrices.titleKey, keys.length ? keys : [""]), ...(listings.length ? [inArray(marketPrices.listingId, listings)] : []))).orderBy(desc(marketPrices.observedAt), desc(marketPrices.id)).limit(50),
  ]);
  return { rows: rows.map((r) => marketView(r, fx)), same };
}

export const adviceView = (a: PriceAdvice): PriceAdviceView => ({ low: centsText(a.low), high: centsText(a.high), breakEven: centsText(a.breakEven), belowBreakEven: a.belowBreakEven, reasons: a.reasons, missing: a.missing });
export const unsoldView = (u: UnsoldAdvice): UnsoldRowView => ({ unitId: u.unitIds[0]!, name: u.name, sku: u.sku, pieces: u.unitIds.length, listedDays: u.listedDays, limit: u.limit, action: u.action, listPrice: centsText(u.listPrice), cost: centsText(u.cost), target: centsText(u.target), ref: centsText(u.ref), loss: centsText(u.loss), conclusion: u.conclusion, reasons: u.reasons });
export const percent = (m: number | null) => (m == null ? null : Math.round(m * 1000) / 10);

export async function stockInsights(db: AppDb, stock: StockData, q: { dim: ProfitDim; from: string | null; to: string | null }): Promise<StockInsights> {
  const data = insightData(stock);
  const r = profitBy(data, q.dim, q);
  const unsold = (await pricer(db, data)).unsold();
  const t = r.total;
  return {
    ok: true, dim: r.dim, from: r.from, to: r.to,
    rows: r.rows.slice(0, 100).map((x) => ({ key: x.key, name: x.name, revenue: centsText(x.revenue)!, profit: centsText(x.profit), margin: percent(x.margin), pieces: x.pieces, returned: x.returned, unknown: x.unknown, avgDays: x.avgDays, combined: x.combined, few: x.few })),
    total: { revenue: centsText(t.revenue)!, profit: centsText(t.profit)!, sales: t.sales, pieces: t.pieces, returned: t.returned, unknown: t.unknown },
    unsold: unsold.slice(0, 100).map(unsoldView),
  };
}

export const marketById = async (db: AppDb, id: string) => (await db.select().from(marketPrices).where(eq(marketPrices.id, id)))[0] ?? null;
