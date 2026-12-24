import { describe, expect, it } from "vitest";
import {
  CATEGORY_FILTER_NONE,
  CATEGORY_FILTER_TODO,
  CATEGORY_PRESETS,
  CATEGORY_TOP_MAX,
  categoryColor,
  categoryNameProblem,
  categoryPath,
  categoryTree,
  matchesCategoryFilter,
  pickCategory,
} from "../src/domain/categories.ts";
import { attachCategories, categoryOptions, matchesShipmentCategory, type BoardCategory } from "../src/lib/categoriesApi.ts";
import type { Shipment } from "../src/types.ts";

const cat = (id: string, name: string, parentId: string | null, sortOrder: number, extra: Partial<BoardCategory> = {}): BoardCategory => ({
  id,
  name,
  parentId,
  sortOrder,
  color: parentId ? "slate" : "teal",
  keywords: [],
  auto: false,
  count: 0,
  ...extra,
});

const list: BoardCategory[] = [
  cat("toy", "玩具", null, 2, { color: "pink" }),
  cat("dig", "数码电子", null, 1),
  cat("aud", "耳机音频", "dig", 2, { keywords: ["耳机"], auto: true }),
  cat("pho", "手机配件", "dig", 1, { keywords: ["充电宝", "耳机线"], auto: true }),
  cat("gam", "游戏", "toy", 1, { keywords: ["switch"], auto: false }),
];

const ship = (id: string, categoryId?: string): Shipment => ({ id, categoryId }) as unknown as Shipment;

describe("category domain", () => {
  it("builds the tree in order and writes paths and inherited colours", () => {
    const tree = categoryTree(list);
    expect(tree.map((t) => [t.node.name, t.children.map((c) => c.name)])).toEqual([
      ["数码电子", ["手机配件", "耳机音频"]],
      ["玩具", ["游戏"]],
    ]);
    expect(categoryPath(list, "aud")).toBe("数码电子 › 耳机音频");
    expect(categoryPath(list, "dig")).toBe("数码电子");
    expect(categoryPath(list, "nope")).toBe("");
    expect(categoryColor(list, "gam")).toBe("pink");
  });

  it("picks the first auto sub-category in tree order whose keyword matches", () => {
    // 「耳机线」先命中排在前面的手机配件
    expect(pickCategory(["Acme Type-C 耳机线"], list)?.id).toBe("pho");
    expect(pickCategory(["Acme 降噪耳机"], list)?.id).toBe("aud");
    // 游戏没开自动归类
    expect(pickCategory(["Nintendo Switch"], list)).toBeNull();
  });

  it("filters by top level (incl. children), sub level and 未分类", () => {
    expect(matchesCategoryFilter("aud", "dig", list)).toBe(true);
    expect(matchesCategoryFilter("aud", "aud", list)).toBe(true);
    expect(matchesCategoryFilter("aud", "toy", list)).toBe(false);
    expect(matchesCategoryFilter(null, CATEGORY_FILTER_NONE, list)).toBe(true);
    expect(matchesCategoryFilter("aud", CATEGORY_FILTER_NONE, list)).toBe(false);
    expect(matchesCategoryFilter(null, "", list)).toBe(true);
  });

  it("checks names", () => {
    expect(categoryNameProblem("  ")).toBe("请填写分类名");
    expect(categoryNameProblem("未分类")).toContain("保留");
    expect(categoryNameProblem("a › b")).toContain("›");
    expect(categoryNameProblem("一二三四五六七八九十一二三")).toContain("最多");
    expect(categoryNameProblem("耳机音频")).toBeNull();
  });

  it("ships presets that fit the limits and have unique names", () => {
    expect(CATEGORY_PRESETS.length).toBeLessThanOrEqual(CATEGORY_TOP_MAX);
    const subs = CATEGORY_PRESETS.flatMap((p) => p.children.map((c) => c.name));
    expect(new Set(subs).size).toBe(subs.length);
    for (const p of CATEGORY_PRESETS) for (const c of p.children) expect(c.keywords.length).toBeGreaterThan(0);
  });
});

describe("category client helpers", () => {
  const shipments = attachCategories([ship("a", "aud"), ship("b", "pho"), ship("c"), ship("d", "gone")], list);

  it("attaches name, path and colour; unknown ids stay uncategorised", () => {
    expect(shipments[0]!.category).toEqual({ id: "aud", name: "耳机音频", path: "数码电子 › 耳机音频", color: "teal", parentId: "dig" });
    expect(shipments[2]!.category).toBeUndefined();
    expect(shipments[3]!.category).toBeUndefined();
  });

  it("lists filter options with counts and matches shipments", () => {
    const { options, none } = categoryOptions(shipments, list);
    expect(options.map((o) => [o.label, o.count, o.depth])).toEqual([
      ["数码电子", 2, 0],
      ["手机配件", 1, 1],
      ["耳机音频", 1, 1],
    ]);
    expect(none).toBe(2);
    // 选中的分类就算 0 票也留着
    expect(categoryOptions(shipments, list, "gam").options.map((o) => o.label)).toContain("游戏");
    expect(shipments.filter((s) => matchesShipmentCategory(s, "dig", list)).map((s) => s.id)).toEqual(["a", "b"]);
    expect(shipments.filter((s) => matchesShipmentCategory(s, CATEGORY_FILTER_NONE, list)).map((s) => s.id)).toEqual(["c", "d"]);
  });

  it("待分类：没分类、没取消、也不是人设成未分类的；一单几个包裹算一单", () => {
    const row = (id: string, serverOrderId: string, orderStatus = "运输中", categoryId?: string) => ({ id, serverOrderId, orderStatus, categoryId }) as unknown as Shipment;
    const rows = [row("a1", "a"), row("a2", "a"), row("b", "b", "已取消"), row("c", "c", "Cancelled"), row("d", "d"), row("e", "e", "运输中", "aud")];
    const leftOut = new Set(["d"]);
    expect(rows.filter((s) => matchesShipmentCategory(s, CATEGORY_FILTER_TODO, list, leftOut)).map((s) => s.id)).toEqual(["a1", "a2"]);
    expect(categoryOptions(rows, list, CATEGORY_FILTER_TODO, leftOut).todo).toBe(1);
    // 没选「待分类」时不列出来；「未分类」照旧，取消的、人设的都在
    expect(categoryOptions(rows, list, "", leftOut).todo).toBeNull();
    expect(rows.filter((s) => matchesShipmentCategory(s, CATEGORY_FILTER_NONE, list, leftOut))).toHaveLength(6);
  });
});
