/** v3 市场价（需求 R5.6）：平台名单、一键打开的搜索页、贴回来的网址检查。看板自己不去抓这些网站。 */

export type MarketSource = "amazon_jp" | "amazon_de" | "amazon_uk" | "amazon_us" | "xianyu" | "taobao" | "jd";
type Def = { id: MarketSource; name: string; currency: string; /** sell = 国内卖货平台；buy = 进货的亚马逊 */ kind: "sell" | "buy"; domain: string; /** 搜索结果会跳过去的另一个域名 */ also?: string; search: string; param: string };

export const MARKET_SOURCES: readonly Def[] = [
  { id: "xianyu", name: "闲鱼", currency: "CNY", kind: "sell", domain: "goofish.com", search: "https://www.goofish.com/search", param: "q" },
  { id: "taobao", name: "淘宝", currency: "CNY", kind: "sell", domain: "taobao.com", also: "tmall.com", search: "https://s.taobao.com/search", param: "q" },
  { id: "jd", name: "京东", currency: "CNY", kind: "sell", domain: "jd.com", search: "https://search.jd.com/Search", param: "keyword" },
  { id: "amazon_jp", name: "亚马逊日本", currency: "JPY", kind: "buy", domain: "amazon.co.jp", search: "https://www.amazon.co.jp/s", param: "k" },
  { id: "amazon_de", name: "亚马逊德国", currency: "EUR", kind: "buy", domain: "amazon.de", search: "https://www.amazon.de/s", param: "k" },
  { id: "amazon_uk", name: "亚马逊英国", currency: "GBP", kind: "buy", domain: "amazon.co.uk", search: "https://www.amazon.co.uk/s", param: "k" },
  { id: "amazon_us", name: "亚马逊美国", currency: "USD", kind: "buy", domain: "amazon.com", search: "https://www.amazon.com/s", param: "k" },
];

export const marketSource = (id: unknown): Def | null => MARKET_SOURCES.find((s) => s.id === id) ?? null;

/** 某个平台搜这件商品的网址；没有名字返回 null。 */
export function marketSearchUrl(source: MarketSource, title: string): string | null {
  const s = marketSource(source);
  // 控制字符换成空格，太长的截断：平台的搜索框也只认前面一段
  const q = [...title.replace(/[\p{Cc}\p{Cf}\p{Cs}]/gu, " ").replace(/\s+/g, " ").trim()].slice(0, 80).join("").trim();
  if (!s || !q) return null;
  const u = new URL(s.search);
  u.searchParams.set(s.param, q);
  return u.toString();
}

/** 贴回来的商品网址：只收这个平台自己的 https 地址；不合规返回 null。 */
export function cleanMarketUrl(source: MarketSource, raw: string): string | null {
  const s = marketSource(source);
  if (!s || raw.length > 1000) return null;
  try {
    const u = new URL(raw.trim());
    const host = u.hostname.toLowerCase();
    if (u.protocol !== "https:" || u.username || u.password || u.port || ![s.domain, s.also].some((d) => d && (host === d || host.endsWith(`.${d}`)))) return null;
    return u.toString();
  } catch {
    return null;
  }
}
