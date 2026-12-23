/**
 * v2.44.0 转运标签（Stitch v1.7.1 `78.md` 第三、四节）：「怎么运」的属性，一票可以有好几个。
 * 页面和服务端共用：常用的 6 个预设、关键词怎么拆和比、合箱冲突。
 *
 * 预设只是给标签加了一个固定的 key 和图标；名字、颜色、关键词都还能改。
 * 关键词命中订单里的商品名（不分大小写、全角半角）就自动打上（标签开了「自动识别」才打）。
 */

export type ShippingPresetKey = "battery" | "fragile" | "reinforce" | "liquid" | "consolidate" | "insured";

export const SHIPPING_PRESETS: {
  key: ShippingPresetKey;
  name: string;
  icon: string;
  color: string;
  keywords: string[];
  hint: string;
}[] = [
  {
    key: "battery",
    name: "带电",
    icon: "⚡",
    color: "amber",
    keywords: ["电池", "充电宝", "移动电源", "锂电", "蓝牙耳机", "battery", "power bank"],
    hint: "含电池或内置锂电，部分线路不收",
  },
  { key: "fragile", name: "易碎", icon: "✧", color: "pink", keywords: ["玻璃", "陶瓷", "瓷器", "镜子", "glass", "ceramic"], hint: "需要加泡沫、气泡膜" },
  { key: "reinforce", name: "需加固", icon: "▣", color: "orange", keywords: [], hint: "入仓后请仓库加固包装" },
  {
    key: "liquid",
    name: "液体",
    icon: "≋",
    color: "blue",
    keywords: ["香水", "精华液", "乳液", "化妆水", "洗发水", "沐浴露", "喷雾", "墨水", "perfume", "lotion"],
    hint: "液体、膏体，部分线路限量",
  },
  { key: "consolidate", name: "需合箱", icon: "⊞", color: "violet", keywords: [], hint: "和同仓的其他包裹一起发" },
  { key: "insured", name: "已保价", icon: "◈", color: "green", keywords: [], hint: "这票买了保价" },
];

export function presetOf(key: string | null | undefined) {
  return key ? SHIPPING_PRESETS.find((p) => p.key === key) ?? null : null;
}

export const KEYWORD_MAX = 30;
export const KEYWORD_LEN_MAX = 20;

/** 「电池、充电宝, battery」→ ["电池","充电宝","battery"]：去空、去重、最多 30 个、每个最多 20 字。 */
export function parseKeywords(raw: unknown, max = KEYWORD_MAX): string[] {
  const parts = Array.isArray(raw) ? raw.map(String) : typeof raw === "string" ? raw.split(/[,，、;；\n]+/) : [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const p of parts) {
    const k = p.normalize("NFKC").trim().replace(/\s+/g, " ");
    if (!k || [...k].length > KEYWORD_LEN_MAX) continue;
    const key = k.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(k);
    if (out.length >= max) break;
  }
  return out;
}

function norm(s: string): string {
  return s.normalize("NFKC").toLowerCase();
}

/** 商品名里命中的第一个关键词；没有返回 null。 */
export function matchKeyword(texts: readonly string[], keywords: readonly string[]): string | null {
  if (!keywords.length) return null;
  const hay = texts.map(norm).join("\n");
  for (const k of keywords) if (k && hay.includes(norm(k))) return k;
  return null;
}

/** 合箱冲突：同一箱里同时有这几种（按预设 key）。 */
const CONFLICTS: { keys: [ShippingPresetKey, ShippingPresetKey]; message: string }[] = [
  {
    keys: ["liquid", "battery"],
    message: "同一箱里既有「液体」又有「带电」：航空线路可能拒收或退件，建议拆开分寄",
  },
];

/** 每票包裹的预设 key 列表 → 冲突提示（没有冲突返回空数组）。 */
export function shippingConflicts(parcels: readonly (readonly (string | null | undefined)[])[]): string[] {
  const has = new Set(parcels.flat().filter(Boolean) as string[]);
  return CONFLICTS.filter((c) => c.keys.every((k) => has.has(k))).map((c) => c.message);
}
