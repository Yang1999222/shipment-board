/**
 * v2.37.0 标签与分类（Stitch「设置 · 标签与分类」）：页面和服务端共用的规则。
 *
 * 标签 = 名字 + 颜色。颜色只存色板里的名字（不存色值），深浅主题各自配色（index.css）。
 * 名字去掉首尾空格、全角转半角、连续空格合成一个；比较重名时不分大小写。
 */

export const TAG_COLORS = [
  { key: "slate", label: "灰" },
  { key: "teal", label: "青" },
  { key: "blue", label: "蓝" },
  { key: "violet", label: "紫" },
  { key: "pink", label: "粉" },
  { key: "red", label: "红" },
  { key: "orange", label: "橙" },
  { key: "amber", label: "黄" },
  { key: "green", label: "绿" },
] as const;

export type TagColor = (typeof TAG_COLORS)[number]["key"];

export const TAG_NAME_MAX = 20;
/** 最多建这么多个标签 */
export const TAG_MAX = 60;
/** 一单最多打这么多个 */
export const ORDER_TAG_MAX = 8;
/** 批量打标签一次最多这么多单 */
export const TAG_APPLY_MAX = 500;

export function isTagColor(v: unknown): v is TagColor {
  return typeof v === "string" && TAG_COLORS.some((c) => c.key === v);
}

export function normalizeTagName(name: string): string {
  return name.normalize("NFKC").trim().replace(/\s+/g, " ");
}

export function tagNameKey(name: string): string {
  return normalizeTagName(name).toLowerCase();
}

/** 名字有问题时返回原因，没问题返回 null。 */
export function tagNameProblem(raw: unknown): string | null {
  if (typeof raw !== "string") return "请填写标签名";
  const name = normalizeTagName(raw);
  if (!name) return "请填写标签名";
  if ([...name].length > TAG_NAME_MAX) return `标签名最多 ${TAG_NAME_MAX} 个字`;
  if (/[<>]/.test(name) || [...name].some((ch) => ch.charCodeAt(0) < 0x20 || ch.charCodeAt(0) === 0x7f)) {
    return "标签名不能有尖括号或控制字符";
  }
  return null;
}

/**
 * 新建标签不选颜色时自动给的：色板里（跳过灰色）还没人用的第一个；
 * 都用过了就挑用得最少的（一样少取靠前的）。
 */
export function nextTagColor(usedColors: readonly string[]): TagColor {
  const palette = TAG_COLORS.filter((c) => c.key !== "slate").map((c) => c.key);
  const uses = new Map<string, number>(palette.map((k) => [k, 0]));
  for (const c of usedColors) if (uses.has(c)) uses.set(c, uses.get(c)! + 1);
  let best = palette[0]!;
  for (const k of palette) if (uses.get(k)! < uses.get(best)!) best = k;
  return best;
}
