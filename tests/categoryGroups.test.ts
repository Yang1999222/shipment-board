/** v2.49.0 看板按一级分类分组、拖拽排序（编造的数据）。 */
import { describe, expect, it } from "vitest";
import { CATEGORY_FILTER_NONE, groupByTopCategory, moveId, type CategoryLike } from "../src/domain/categories.ts";

const list: CategoryLike[] = [
  { id: "toy", parentId: null, name: "玩具", color: "pink", sortOrder: 2 },
  { id: "dig", parentId: null, name: "数码电子", color: "teal", sortOrder: 1 },
  { id: "ear", parentId: "dig", name: "耳机音频", color: "teal", sortOrder: 1 },
  { id: "pad", parentId: "dig", name: "游戏外设", color: "teal", sortOrder: 2 },
  { id: "lego", parentId: "toy", name: "积木", color: "pink", sortOrder: 1 },
];
const cat = (id: string) => {
  const c = list.find((x) => x.id === id)!;
  return { id, parentId: c.parentId, name: c.name, path: c.name, color: c.color };
};
const card = (name: string, catId?: string) => ({ name, category: catId ? cat(catId) : undefined });

describe("groupByTopCategory", () => {
  it("groups by top level in settings order, uncategorized last, order kept inside", () => {
    const g = groupByTopCategory(
      [card("Demo 积木城堡", "lego"), card("Demo 杂物 A"), card("Acme 耳机", "ear"), card("Demo 手柄", "pad"), card("Acme 顶层", "dig")],
      list,
    );
    expect(g.map((x) => [x.name, x.items.map((i) => i.name)])).toEqual([
      ["数码电子", ["Acme 耳机", "Demo 手柄", "Acme 顶层"]],
      ["玩具", ["Demo 积木城堡"]],
      ["未分类", ["Demo 杂物 A"]],
    ]);
    expect(g[0]!.color).toBe("teal");
    expect(g[2]!.id).toBe(CATEGORY_FILTER_NONE);
  });

  it("skips empty groups and survives a category missing from the list", () => {
    expect(groupByTopCategory([card("Demo 杂物 A")], list).map((x) => x.name)).toEqual(["未分类"]);
    const ghost = { name: "Acme X", category: { id: "gone", parentId: "old", name: "旧二级", path: "旧一级 › 旧二级", color: "amber" } };
    expect(groupByTopCategory([ghost], list)).toEqual([{ id: "old", name: "旧一级", color: "amber", items: [ghost] }]);
    expect(groupByTopCategory([], list)).toEqual([]);
  });
});

describe("moveId", () => {
  it("moves an id to the target's place", () => {
    expect(moveId(["a", "b", "c", "d"], "a", "c")).toEqual(["b", "c", "a", "d"]);
    expect(moveId(["a", "b", "c", "d"], "d", "b")).toEqual(["a", "d", "b", "c"]);
    expect(moveId(["a", "b"], "a", "a")).toBeNull();
    expect(moveId(["a", "b"], "x", "a")).toBeNull();
  });
});
