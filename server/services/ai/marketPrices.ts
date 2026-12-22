/** v3 市场价（需求 R5.6）：你在平台上看到的价格，手动记一条。不自动抓取。 */
import { eq } from "drizzle-orm";
import type { MarketPriceBody, MarketPriceView } from "../../../shared/contracts/aiStock.ts";
import { parseCostAmount } from "../../../shared/domain/costs.ts";
import { cleanMarketUrl, marketSource } from "../../../shared/domain/marketSearch.ts";
import { nameKey, skuKey } from "../../../shared/domain/stock.ts";
import type { AppDb } from "../../db/client.ts";
import { auditLogs, listings, marketPrices } from "../../db/schema.ts";
import { currentActor } from "../../identity.ts";
import { loadFxIndex, normalizeCurrency, shanghaiDay } from "../fxRates.ts";
import { marketById, marketView } from "./stockData.ts";

type Fail = { ok: false; status: number; message: string };
const bad = (message: string, status = 400): Fail => ({ ok: false, status, message });

export async function addMarketPrice(db: AppDb, body: Partial<Record<keyof MarketPriceBody, unknown>>, now = new Date()): Promise<{ ok: true; price: MarketPriceView } | Fail> {
  const title = typeof body.title === "string" ? body.title.replace(/\s+/g, " ").trim() : "";
  if (!title || title.length > 500) return bad("请填写商品名（最多 500 字）");
  const source = marketSource(body.source);
  if (!source) return bad("请选择在哪个平台看到的");
  const amount = parseCostAmount(body.price);
  if ("error" in amount) return bad(amount.error.replace("金额", "价格"));
  if (!/^\d+(\.\d{1,2})?$/.test(amount.value)) return bad("价格最多两位小数");
  const currency = normalizeCurrency(typeof body.currency === "string" && body.currency ? body.currency : source.currency);
  if (!currency) return bad("请选择币种");
  let url: string | null = null;
  if (body.url != null && body.url !== "") {
    url = typeof body.url === "string" ? cleanMarketUrl(source.id, body.url) : null;
    if (!url) return bad(`网址要是${source.name}（${source.domain}）的 https 地址，也可以不填`);
  }
  let at = now;
  if (body.day != null && body.day !== "") {
    const day = String(body.day);
    const t = /^\d{4}-\d{2}-\d{2}$/.test(day) ? Date.parse(`${day}T12:00:00+08:00`) : Number.NaN;
    if (!Number.isFinite(t) || shanghaiDay(new Date(t)) !== day) return bad("日期不对");
    if (day > shanghaiDay(now)) return bad("日期不能晚于今天");
    // 补记以前的：日期换掉、钟点照现在的，同一天记两条时还分得出先后（定价只看最近一条）
    if (day !== shanghaiDay(now)) at = new Date(now.getTime() - Math.round((Date.parse(shanghaiDay(now)) - Date.parse(day)) / 86_400_000) * 86_400_000);
  }
  const sku = typeof body.sku === "string" ? skuKey(body.sku) : "";
  const [listing] = sku ? await db.select({ id: listings.id }).from(listings).where(eq(listings.skuCode, sku)) : [];
  const actor = currentActor();
  const row = await db.transaction(async (tx) => {
    const [r] = await tx.insert(marketPrices).values({ title, titleKey: nameKey(title), listingId: listing?.id ?? null, source: source.id, price: amount.value, currency, url, observedAt: at, createdBy: actor }).returning();
    await tx.insert(auditLogs).values({ actor, action: "market_price.add", objectType: "market_price", objectId: r!.id, summary: `记市场价：${source.name} ${amount.value} ${currency}`, diff: { title: title.slice(0, 120) } });
    return r!;
  });
  return { ok: true, price: marketView(row, await loadFxIndex(db)) };
}

export async function deleteMarketPrice(db: AppDb, id: string): Promise<{ ok: true } | Fail> {
  const row = await marketById(db, id);
  if (!row) return bad("这条已经不在了", 404);
  await db.transaction(async (tx) => {
    await tx.delete(marketPrices).where(eq(marketPrices.id, id));
    await tx.insert(auditLogs).values({ actor: currentActor(), action: "market_price.delete", objectType: "market_price", objectId: id, summary: `删市场价：${marketSource(row.source)?.name ?? row.source} ${Number(row.price)} ${row.currency}`, diff: { title: row.title.slice(0, 120), price: row.price, currency: row.currency, source: row.source, observedAt: row.observedAt.toISOString() } });
  });
  return { ok: true };
}
