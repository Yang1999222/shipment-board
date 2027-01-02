/**
 * v2.28.0 添加包裹 · 复用商品信息：常用商品、历史商品、按商品名找。
 * 只复用商品图、商品名称、采购来源、仓库；物流单号和转运商不复用。
 */
import { boardFetch } from "./boardFetch.ts";
import { dayInYear, shanghaiMinute } from "./shanghaiTime.ts";

export type ReuseProduct = {
  key: string;
  name: string;
  platform: string | null;
  forwarder: string | null;
  warehouse: string | null;
  imageId: string | null;
  lastUsedAt: string;
  uses: number;
};
export type ReusePreset = ReuseProduct & { id: string };
export type ReuseView = { ok: true; presets: ReusePreset[]; history: ReuseProduct[]; max: number };

export const PRODUCT_REUSE_KEY = ["product-presets"] as const;
export const MAX_SUGGESTIONS = 5;

export async function fetchProductReuse(): Promise<ReuseView> {
  const res = await boardFetch("/api/product-presets", { cache: "no-store" });
  if (!res.ok) throw new Error(`读取常用商品失败：HTTP ${res.status}`);
  return (await res.json()) as ReuseView;
}

export async function removePreset(id: string): Promise<void> {
  const res = await boardFetch(`/api/product-presets/${encodeURIComponent(id)}`, { method: "DELETE" });
  if (!res.ok && res.status !== 404) throw new Error(`删除失败：HTTP ${res.status}`);
}

export function nameKey(name: string): string {
  return name.normalize("NFKC").trim().replace(/\s+/g, " ").toLowerCase();
}

/**
 * 商品名找历史商品：名字开头对上的排前，其次是包含；同一档里最近用过的在前（history 本来就按最近排）。
 * 每个词都要对上（「索尼 耳机」）。名字已经和某条完全一样时不再提示。
 */
export function matchProducts(history: ReuseProduct[], query: string, limit = MAX_SUGGESTIONS): { items: ReuseProduct[]; total: number } {
  const q = nameKey(query);
  if (!q) return { items: [], total: 0 };
  const words = q.split(" ");
  const starts: ReuseProduct[] = [];
  const contains: ReuseProduct[] = [];
  for (const h of history) {
    if (h.key === q) continue;
    if (!words.every((w) => h.key.includes(w))) continue;
    (h.key.startsWith(words[0]!) ? starts : contains).push(h);
  }
  const all = [...starts, ...contains];
  return { items: all.slice(0, limit), total: all.length };
}

/** 「美国亚马逊 · Buy&Ship 日本仓 · 上次 12-03 使用 · 已用 3 次」 */
export function productMeta(p: ReuseProduct, forwarderName: (id: string) => string, nowMs = Date.now()): string {
  const used = dayInYear(shanghaiMinute(Date.parse(p.lastUsedAt)), nowMs);
  const day = used && `上次 ${used} 使用`;
  const fw = p.forwarder ? [forwarderName(p.forwarder), p.warehouse].filter(Boolean).join(" ") : p.warehouse;
  return [p.platform, fw, day, p.uses > 1 ? `已用 ${p.uses} 次` : ""].filter(Boolean).join(" · ");
}

/** 把查询词在名字里标出来（第一个词的第一处） */
export function markName(name: string, query: string): { text: string; hit: boolean }[] {
  const w = nameKey(query).split(" ")[0];
  if (!w) return [{ text: name, hit: false }];
  const i = name.toLowerCase().indexOf(w);
  if (i < 0) return [{ text: name, hit: false }];
  return [
    { text: name.slice(0, i), hit: false },
    { text: name.slice(i, i + w.length), hit: true },
    { text: name.slice(i + w.length), hit: false },
  ].filter((p) => p.text);
}
