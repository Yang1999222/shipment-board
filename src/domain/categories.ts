/**
 * v2.47.0 货物分类（Stitch v1.7.1 `78.md` 第三、四节「货物标签（是什么）」）：一级 / 二级两层。
 * - 一级最多 8 个，各有一种颜色（色板同标签，src/domain/tags.ts）；二级跟着一级的颜色。
 * - 每单只归 1 个二级分类；没有的算「未分类」。
 * - 二级分类可以设关键词，商品名命中就自动归进去（按一级、二级的排序，第一个命中的算）。
 * 页面和服务端共用。
 */
import { matchKeyword } from "./shippingTags.ts";
import { normalizeTagName, tagNameKey } from "./tags.ts";

export const CATEGORY_TOP_MAX = 8;
/** 每个一级下面最多这么多个二级 */
export const CATEGORY_CHILD_MAX = 20;
export const CATEGORY_NAME_MAX = 12;
/** 批量归类一次最多这么多单 */
export const CATEGORY_APPLY_MAX = 500;
/** 筛选：「未分类」 */
export const CATEGORY_FILTER_NONE = "__none";

export const normalizeCategoryName = normalizeTagName;
export const categoryNameKey = tagNameKey;

export function categoryNameProblem(raw: unknown): string | null {
  if (typeof raw !== "string") return "请填写分类名";
  const name = normalizeCategoryName(raw);
  if (!name) return "请填写分类名";
  if ([...name].length > CATEGORY_NAME_MAX) return `分类名最多 ${CATEGORY_NAME_MAX} 个字`;
  if (/[<>›]/.test(name) || [...name].some((ch) => ch.charCodeAt(0) < 0x20 || ch.charCodeAt(0) === 0x7f)) {
    return "分类名不能有尖括号、「›」或控制字符";
  }
  if (name === "未分类") return "「未分类」是保留的名字";
  return null;
}

export type CategoryLike = {
  id: string;
  parentId: string | null;
  name: string;
  /** 一级自己的颜色；二级的在显示时跟一级 */
  color: string;
  sortOrder: number;
  keywords?: string[];
  auto?: boolean;
};

/** 排好序的树：一级按 sortOrder，下面挂各自的二级。 */
export function categoryTree<T extends CategoryLike>(list: readonly T[]): { node: T; children: T[] }[] {
  const by = (a: T, b: T) => a.sortOrder - b.sortOrder || a.name.localeCompare(b.name, "zh");
  const tops = list.filter((c) => !c.parentId).sort(by);
  return tops.map((node) => ({ node, children: list.filter((c) => c.parentId === node.id).sort(by) }));
}

/** 「数码电子 › 耳机音频」 */
export function categoryPath(list: readonly CategoryLike[], id: string | null | undefined): string {
  const c = id ? list.find((x) => x.id === id) : null;
  if (!c) return "";
  const p = c.parentId ? list.find((x) => x.id === c.parentId) : null;
  return p ? `${p.name} › ${c.name}` : c.name;
}

/** 显示颜色：二级用一级的。 */
export function categoryColor(list: readonly CategoryLike[], id: string | null | undefined): string {
  const c = id ? list.find((x) => x.id === id) : null;
  if (!c) return "slate";
  const p = c.parentId ? list.find((x) => x.id === c.parentId) : null;
  return (p || c).color;
}

/** 按关键词挑分类：只看开了自动归类、有关键词的二级，按树的顺序第一个命中的。 */
export function pickCategory<T extends CategoryLike>(texts: readonly string[], list: readonly T[]): T | null {
  for (const { children } of categoryTree(list)) {
    for (const c of children) {
      if (!c.auto || !c.keywords?.length) continue;
      if (matchKeyword(texts, c.keywords)) return c;
    }
  }
  return null;
}

/** 筛选是否命中：「""」全部、「__none」未分类、一级 id（含下面所有二级）、二级 id。 */
export function matchesCategoryFilter(categoryId: string | null | undefined, filter: string, list: readonly CategoryLike[]): boolean {
  if (!filter) return true;
  if (filter === CATEGORY_FILTER_NONE) return !categoryId;
  if (!categoryId) return false;
  if (categoryId === filter) return true;
  return list.find((c) => c.id === categoryId)?.parentId === filter;
}

export type CategoryPreset = { name: string; color: string; children: { name: string; keywords: string[] }[] };

/** 「一键加常用分类」：设计稿里的配色（数码电子青绿、运动健康靛蓝、家居琥珀、玩具玫红、个护紫）。 */
export const CATEGORY_PRESETS: CategoryPreset[] = [
  {
    name: "数码电子",
    color: "teal",
    children: [
      { name: "耳机音频", keywords: ["耳机", "耳塞", "音箱", "音响", "earbuds", "headphone", "earphone", "speaker", "airpods"] },
      { name: "手机配件", keywords: ["充电宝", "充电器", "数据线", "手机壳", "保护膜", "power bank", "charger", "cable"] },
      { name: "智能穿戴", keywords: ["手环", "手表", "智能表", "watch", "band"] },
      { name: "电脑周边", keywords: ["键盘", "鼠标", "硬盘", "显示器", "keyboard", "mouse", "ssd", "monitor"] },
    ],
  },
  {
    name: "运动健康",
    color: "blue",
    children: [
      { name: "运动装备", keywords: ["跑鞋", "瑜伽", "球拍", "护膝", "哑铃", "yoga", "racket"] },
      { name: "营养保健", keywords: ["维生素", "鱼油", "蛋白粉", "益生菌", "vitamin", "protein", "supplement", "omega"] },
    ],
  },
  {
    name: "家居",
    color: "amber",
    children: [
      { name: "厨房用品", keywords: ["锅", "刀具", "水杯", "保温杯", "mug", "kitchen", "pan"] },
      { name: "家居收纳", keywords: ["收纳", "置物", "整理箱", "storage", "organizer"] },
      { name: "滤网耗材", keywords: ["滤网", "滤芯", "filter"] },
    ],
  },
  {
    name: "玩具",
    color: "pink",
    children: [
      { name: "模型手办", keywords: ["手办", "模型", "积木", "figure", "gundam", "lego"] },
      { name: "游戏", keywords: ["游戏机", "卡带", "手柄", "switch", "ps5", "game", "controller"] },
    ],
  },
  {
    name: "个护",
    color: "violet",
    children: [
      { name: "美妆护肤", keywords: ["面霜", "精华", "口红", "香水", "防晒", "serum", "cream", "perfume", "lipstick"] },
      { name: "个人护理", keywords: ["牙刷", "剃须", "洗发", "沐浴", "shampoo", "razor", "toothbrush"] },
    ],
  },
  {
    name: "服饰",
    color: "green",
    children: [
      { name: "服装", keywords: ["外套", "衬衫", "卫衣", "裤", "t恤", "jacket", "shirt", "hoodie"] },
      { name: "鞋包", keywords: ["运动鞋", "靴", "背包", "钱包", "sneaker", "boots", "backpack", "wallet"] },
    ],
  },
];

/** v2.49.0 看板按一级分类分组的一段。id = 一级分类 id；未分类用 CATEGORY_FILTER_NONE。 */
export type CategoryGroup<S> = { id: string; name: string; color: string; items: S[] };

type CategorizedLike = { category?: { id: string; parentId: string | null; name: string; path: string; color: string } | null };

/**
 * 把一列卡片按一级分类分段：顺序跟设置里的分类顺序，没归类的放最后；
 * 空的段不出；段内保持原来的顺序（看板已经按紧急程度排好）。
 */
export function groupByTopCategory<S extends CategorizedLike>(items: readonly S[], list: readonly CategoryLike[]): CategoryGroup<S>[] {
  const order = categoryTree(list).map((t) => t.node);
  const groups = new Map<string, CategoryGroup<S>>();
  const none: S[] = [];
  for (const s of items) {
    const c = s.category;
    if (!c) {
      none.push(s);
      continue;
    }
    const topId = c.parentId || c.id;
    let g = groups.get(topId);
    if (!g) {
      const top = list.find((x) => x.id === topId);
      g = { id: topId, name: top?.name || c.path.split(" › ")[0] || c.name, color: top?.color || c.color, items: [] };
      groups.set(topId, g);
    }
    g.items.push(s);
  }
  const rank = new Map(order.map((c, i) => [c.id, i]));
  const out = [...groups.values()].sort((a, b) => (rank.get(a.id) ?? 999) - (rank.get(b.id) ?? 999) || a.name.localeCompare(b.name, "zh"));
  if (none.length) out.push({ id: CATEGORY_FILTER_NONE, name: "未分类", color: "slate", items: none });
  return out;
}

/** 拖拽排序：把 from 挪到 to 的位置（同一层里的 id 列表），没变化返回 null。 */
export function moveId(ids: readonly string[], from: string, to: string): string[] | null {
  const i = ids.indexOf(from);
  const j = ids.indexOf(to);
  if (i < 0 || j < 0 || i === j) return null;
  const next = ids.slice();
  next.splice(i, 1);
  next.splice(j, 0, from);
  return next;
}
