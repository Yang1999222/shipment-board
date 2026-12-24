/**
 * v2.47.0 货物分类（Stitch v1.7.1 `78.md` 第三、四节「货物标签（是什么）」）：一级 / 二级两层。
 * - 一级最多 8 个，各有一种颜色（色板同标签，src/domain/tags.ts）；二级跟着一级的颜色。
 * - 每单只归 1 个二级分类；没有的算「未分类」。
 * - 二级分类可以设关键词，商品名命中就自动归进去（怎么算命中见 categoryMatch.ts）。
 * 页面和服务端共用。
 */
import { categoryMatcher } from "./categoryMatch.ts";
import { CATEGORY_PRESETS, SERIES_KEYS, type CategoryPreset } from "./categoryPresets.ts";
import { normalizeTagName, tagNameKey } from "./tags.ts";

export const CATEGORY_TOP_MAX = 8;
/** 每个一级下面最多这么多个二级 */
export const CATEGORY_CHILD_MAX = 20;
export const CATEGORY_NAME_MAX = 12;
/** 一个二级最多这么多关键词（预设要放四种语言） */
export const CATEGORY_KEYWORD_MAX = 80;
/** 批量归类一次最多这么多单 */
export const CATEGORY_APPLY_MAX = 500;
/** 筛选：「未分类」 */
export const CATEGORY_FILTER_NONE = "__none";
/** 筛选：「待分类」，从「去分类」点进来才有（算不算见 waitsForCategory） */
export const CATEGORY_FILTER_TODO = "__todo";

const CANCELLED = /已取消|cancel/i;

/**
 * 这一单还等着归类吗：没有分类、没取消，也不是人设成未分类的（leftOut）。
 * 服务端数个数、清单筛「待分类」都用它，两边才对得上。
 */
export function waitsForCategory(order: { id: string; categoryId?: string | null; status?: string | null }, leftOut: ReadonlySet<string>): boolean {
  return !order.categoryId && !CANCELLED.test(order.status || "") && !leftOut.has(order.id);
}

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

/** 按关键词认分类（规则见 categoryMatch.ts）：只看开了自动归类、有关键词的二级。认很多单时先建一次再用。 */
export function categoryPicker<T extends CategoryLike>(list: readonly T[]): (names: readonly string[]) => T | null {
  const leaves = categoryTree(list).flatMap((t) => t.children);
  return categoryMatcher(leaves.filter((c) => c.auto && c.keywords?.length).map((c) => ({ owner: c, keywords: c.keywords! })), SERIES_KEYS);
}

export function pickCategory<T extends CategoryLike>(names: readonly string[], list: readonly T[]): T | null {
  return categoryPicker(list)(names);
}

/** 筛选是否命中：「""」全部、「__none」未分类、一级 id（含下面所有二级）、二级 id。 */
export function matchesCategoryFilter(categoryId: string | null | undefined, filter: string, list: readonly CategoryLike[]): boolean {
  if (!filter) return true;
  if (filter === CATEGORY_FILTER_NONE) return !categoryId;
  if (!categoryId) return false;
  if (categoryId === filter) return true;
  return list.find((c) => c.id === categoryId)?.parentId === filter;
}

export { CATEGORY_PRESETS, type CategoryPreset };

/** 新建的分类先用这个前缀的临时 id，写库时换成真的。 */
export const PLAN_NEW = "new:";
export type PlannedCategory = CategoryLike & { keywords: string[]; auto: boolean; isNew: boolean; /** 补给已有分类的关键词 */ newKeywords: string[] };
export type PresetPlan = {
  /** 加完以后的整棵树 */
  list: PlannedCategory[];
  added: number;
  /** 一级满了没加上的个数 */
  skipped: number;
  /** 同名分类里还缺的预设关键词个数（withKeywords 时会补上） */
  keywords: number;
};

/**
 * 加常用分类会变成什么样（只算，不写库）：预览和真正写入都用它，所以看到的和加上的一样。
 * 同名的已经有就不动它的颜色和自动开关；withKeywords 才给它补预设里新增的关键词，原来的词都留着。
 */
export function planPresets(current: readonly CategoryLike[], withKeywords = false): PresetPlan {
  const list: PlannedCategory[] = current.map((c) => ({ ...c, keywords: [...(c.keywords ?? [])], auto: Boolean(c.auto), isNew: false, newKeywords: [] }));
  const plan: PresetPlan = { list, added: 0, skipped: 0, keywords: 0 };
  const under = (parentId: string | null) => list.filter((c) => (c.parentId ?? null) === parentId);
  const sortAfter = (xs: readonly CategoryLike[]) => Math.max(0, ...xs.map((x) => x.sortOrder)) + 1;
  const add = (c: Omit<PlannedCategory, "id" | "isNew" | "newKeywords">): PlannedCategory => {
    plan.added += 1;
    const row = { ...c, id: `${PLAN_NEW}${plan.added}`, isNew: true, newKeywords: [] };
    list.push(row);
    return row;
  };
  for (const p of CATEGORY_PRESETS) {
    const tops = under(null);
    let top = tops.find((t) => categoryNameKey(t.name) === categoryNameKey(p.name));
    if (!top) {
      if (tops.length >= CATEGORY_TOP_MAX) {
        plan.skipped += 1;
        continue;
      }
      top = add({ parentId: null, name: p.name, color: p.color, sortOrder: sortAfter(tops), keywords: [], auto: false });
    }
    for (const c of p.children) {
      const kids = under(top.id);
      const same = kids.find((k) => categoryNameKey(k.name) === categoryNameKey(c.name));
      if (same) {
        const have = new Set(same.keywords.map((k) => k.toLowerCase()));
        const fresh = c.keywords.filter((k) => !have.has(k.toLowerCase())).slice(0, Math.max(0, CATEGORY_KEYWORD_MAX - have.size));
        plan.keywords += fresh.length;
        if (withKeywords && fresh.length) {
          same.newKeywords = fresh;
          same.keywords = [...same.keywords, ...fresh];
        }
      } else if (kids.length < CATEGORY_CHILD_MAX) {
        add({ parentId: top.id, name: c.name, color: "slate", sortOrder: sortAfter(kids), keywords: [...c.keywords], auto: true });
      }
    }
  }
  return plan;
}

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
