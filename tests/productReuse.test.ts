/** v2.28.0 添加包裹 · 复用商品信息：按商品名找历史商品、说明文字、标出查询词。 */
import { describe, expect, it } from "vitest";
import { markName, matchProducts, nameKey, productMeta, type ReuseProduct } from "../src/lib/productReuse.ts";

const p = (name: string, extra: Partial<ReuseProduct> = {}): ReuseProduct => ({
  key: nameKey(name),
  name,
  platform: null,
  forwarder: null,
  warehouse: null,
  imageId: null,
  lastUsedAt: "2026-12-03T08:00:00Z",
  uses: 1,
  ...extra,
});

describe("matchProducts", () => {
  const history = [p("Demo 降噪耳机 WH-1000"), p("Acme 索尼手柄"), p("索尼降噪耳机"), p("Kindle 阅读器")];

  it("开头对上的排前，其次包含；保持原来的最近顺序", () => {
    expect(matchProducts(history, "索尼").items.map((x) => x.name)).toEqual(["索尼降噪耳机", "Acme 索尼手柄"]);
    expect(matchProducts(history, "降噪").items.map((x) => x.name)).toEqual(["Demo 降噪耳机 WH-1000", "索尼降噪耳机"]);
  });

  it("每个词都要对上；不分大小写；空查询没有结果", () => {
    expect(matchProducts(history, "demo 耳机").items.map((x) => x.name)).toEqual(["Demo 降噪耳机 WH-1000"]);
    expect(matchProducts(history, "KINDLE").total).toBe(1);
    expect(matchProducts(history, "  ").items).toEqual([]);
  });

  it("名字已经和某条完全一样时不再提示那一条；最多返回 limit 条但 total 是全部", () => {
    expect(matchProducts(history, "索尼降噪耳机").items).toEqual([]);
    const many = Array.from({ length: 9 }, (_, i) => p(`Demo ${i}`));
    const r = matchProducts(many, "demo", 5);
    expect(r.items).toHaveLength(5);
    expect(r.total).toBe(9);
  });
});

describe("productMeta / markName", () => {
  it("来源 · 转运商 仓库 · 上次日期 · 次数", () => {
    const fw = (id: string) => ({ buyandship: "Buy&Ship" })[id] || id;
    const d = new Date("2026-12-03T08:00:00Z");
    const day = `${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
    expect(productMeta(p("x", { platform: "日本亚马逊", forwarder: "buyandship", warehouse: "日本仓", uses: 3 }), fw)).toBe(
      `日本亚马逊 · Buy&Ship 日本仓 · 上次 ${day} 使用 · 已用 3 次`,
    );
    expect(productMeta(p("x"), fw)).toBe(`上次 ${day} 使用`);
  });

  it("标出第一个词", () => {
    expect(markName("Acme 索尼手柄", "索尼")).toEqual([
      { text: "Acme ", hit: false },
      { text: "索尼", hit: true },
      { text: "手柄", hit: false },
    ]);
    expect(markName("Kindle", "acme")).toEqual([{ text: "Kindle", hit: false }]);
  });
});
