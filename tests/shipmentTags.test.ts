/** v2.37.0 标签与分类：名字规则、挂到运单上、筛选选项、搜索能搜到标签名。 */
import { describe, expect, it } from "vitest";
import type { Shipment } from "../src/types.ts";
import { nextTagColor, normalizeTagName, tagNameKey, tagNameProblem, TAG_NAME_MAX } from "../src/domain/tags.ts";
import { attachTags, matchesTagFilter, tagOptions, tagText, TAG_FILTER_NONE } from "../src/lib/shipmentTags.ts";
import { globalSearch } from "../src/lib/globalSearch.ts";
import { splitByOwnFields } from "../src/lib/boardSearch.ts";

const s = (id: string, f: Partial<Shipment>): Shipment =>
  ({ id, pageId: id, name: "", item: "", platform: "", trackingNo: "", orderId: "", carrier: "", note: "", latest: "", status: "", ...f }) as unknown as Shipment;

const TAGS = [
  { id: "t-gift", name: "送礼", color: "pink", sortOrder: 1 },
  { id: "t-resale", name: "待转卖", color: "amber", sortOrder: 2 },
  { id: "t-self", name: "自用", color: "teal", sortOrder: 3 },
];

describe("名字规则", () => {
  it("cleans and compares names", () => {
    expect(normalizeTagName("  ＡＣＭＥ   转卖 ")).toBe("ACME 转卖");
    expect(tagNameKey("Acme 转卖")).toBe(tagNameKey(" acme  转卖"));
    expect(tagNameProblem("自用")).toBeNull();
    expect(tagNameProblem("   ")).toBe("请填写标签名");
    expect(tagNameProblem(3)).toBe("请填写标签名");
    expect(tagNameProblem("一".repeat(TAG_NAME_MAX + 1))).toContain(String(TAG_NAME_MAX));
    expect(tagNameProblem("a<b")).not.toBeNull();
    expect(tagNameProblem("a\u0007b")).not.toBeNull();
  });

  it("picks a colour nobody uses yet, skipping grey", () => {
    expect(nextTagColor([])).toBe("teal");
    expect(nextTagColor(["teal", "pink"])).toBe("blue");
    expect(nextTagColor(["pink", "slate"])).toBe("teal");
    const all = ["teal", "blue", "violet", "pink", "red", "orange", "amber", "green"];
    expect(nextTagColor([...all, "teal"])).toBe("blue");
  });
});

describe("挂到运单上", () => {
  const list = [
    s("a", { name: "Acme 降噪耳机", tagIds: ["t-gift", "t-gone"] }),
    s("b", { name: "Acme 键盘", tagIds: ["t-resale"] }),
    s("c", { name: "Demo 行李箱" }),
    s("d", { name: "Acme 耳机 第二票", tagIds: ["t-gift"] }),
  ];
  const tagged = attachTags(list, TAGS);

  it("resolves names and colours, drops deleted tags, keeps untagged objects as-is", () => {
    expect(tagged[0]!.tags).toEqual([{ id: "t-gift", name: "送礼", color: "pink", preset: null, icon: null }]);
    expect(tagged[2]).toBe(list[2]);
    expect(attachTags(list, [])).toBe(list);
    expect(tagText(tagged[1]!)).toBe("待转卖");
  });

  it("lists filter options in tag order with counts, plus untagged", () => {
    const { options, none } = tagOptions(tagged, TAGS);
    expect(options.map((o) => [o.name, o.count])).toEqual([
      ["送礼", 2],
      ["待转卖", 1],
    ]);
    expect(none).toBe(1);
    expect(tagOptions(tagged, TAGS, "t-self").options.map((o) => o.id)).toContain("t-self");
  });

  it("filters by tag or by no tag", () => {
    expect(tagged.filter((x) => matchesTagFilter(x, "t-gift")).map((x) => x.id)).toEqual(["a", "d"]);
    expect(tagged.filter((x) => matchesTagFilter(x, TAG_FILTER_NONE)).map((x) => x.id)).toEqual(["c"]);
    expect(tagged.filter((x) => matchesTagFilter(x, "")).length).toBe(4);
  });

  it("is searchable by tag name in 清单 and in global search", () => {
    expect(splitByOwnFields(tagged, "待转卖").own.map((x) => x.id)).toEqual(["b"]);
    const hits = globalSearch("送礼", tagged).shipments;
    expect(hits.map((h) => h.shipment.id).sort()).toEqual(["a", "d"]);
    expect(hits.every((h) => h.rank === 4)).toBe(true);
  });
});
