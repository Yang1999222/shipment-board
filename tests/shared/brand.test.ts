/** v3 品牌识别（R4.2）和压货天数取哪一个（R4.4）。商品名都是编的。 */
import { describe, expect, it } from "vitest";
import { brandIndex, brandKey, brandNameProblem, categoryBrandPath, guessBrand, parseUnsoldDays, unsoldDaysFor } from "../../shared/domain/brand.ts";

const none = brandIndex([]);
const name = (s: string, index = none) => guessBrand(s, index)?.name ?? null;

describe("从商品名认品牌", () => {
  it.each([
    ["Anker PowerCore 10000 モバイルバッテリー", "Anker"],
    ["ANKER 充电宝 10000mAh", "Anker"],
    ["アンカー モバイルバッテリー 10000", "Anker"],
    ["安克充电宝 20000 毫安", "Anker"],
    ["ソニー(SONY) ワイヤレスイヤホン", "Sony"],
    ["The North Face ジャケット M", "The North Face"],
    ["Western Digital SSD 2TB", "Western Digital"],
    ["Amazon Basics Kabel 2 m", "Amazon Basics"],
    ["Logicool マウス M000", "Logitech"],
    ["De’Longhi コーヒーメーカー", "De'Longhi"],
    ["LOREAL Shampoo 400 ml", "LOREAL"],
    ["L’Oréal Paris Shampoo", "L'Oréal"],
  ])("%s → %s", (title, brand) => expect(name(title)).toBe(brand));

  it("跳过开头的促销括号；服饰的方括号里就是品牌", () => {
    expect(name("【Amazon.co.jp限定】【正規品】Anker 充電器 65W")).toBe("Anker");
    expect(name("Amazon限定 UGREEN 充電器")).toBe("UGREEN");
    expect(name("[アディダス] スニーカー 26.5cm")).toBe("adidas");
    expect(name("[Demo Wear] Tシャツ")).toBeNull();
    expect(name("[Zakka Works] Tシャツ メンズ")).toBe("Zakka Works");
    expect(name("【ソニー公式】ワイヤレスヘッドホン 黒")).toBe("Sony");
    expect(name("★お買い得★ 2 個セット UGREEN ケーブル")).toBe("UGREEN");
  });

  it("适用机型不是品牌", () => {
    expect(name("Case for Apple Watch 45 mm")).toBeNull();
    expect(name("Apple Watch用 バンド 45mm")).toBeNull();
    expect(name("iPhone 15 対応 ケース クリア")).toBeNull();
    expect(name("Nintendo Switch対応 保護フィルム")).toBeNull();
    expect(name("Zorbix Hülle für Samsung Galaxy")).toBe("Zorbix");
    expect(name("Apple Watch Series 9 45 mm")).toBe("Apple");
    expect(name("Compatible with Dyson V8 filter")).toBeNull();
  });

  it("没见过的英文名当新品牌；常用词、型号、单个词不当", () => {
    expect(guessBrand("Zorbix Desk Lamp 40W", none)).toEqual({ id: null, name: "Zorbix", aliases: [], by: "first-word" });
    expect(["Wireless Mouse Black", "USB-C Cable 2 m", "Vitamin C 1000", "S25 Ultra ケース", "2 Stück Tassen", "Zorbix", "", "折りたたみ傘 自動", "Set of 4 mugs"].map((s) => name(s))).toEqual(Array(9).fill(null));
    expect(name("Kitchen Sharp Knife 20 cm")).toBe("Kitchen");
    expect(name("超锋利 Sharp 水果刀")).toBeNull();
  });

  it("用户的品牌、别名优先；说过不是品牌的不再认；自动加的只在开头认", () => {
    const mine = brandIndex([
      { id: "1", name: "安克", aliases: ["Anker"] },
      { id: "2", name: "Kitchen", aliases: [], ignored: true },
      { id: "3", name: "Zorbix", aliases: [], guessed: true },
      { id: "4", name: "Mokuya", aliases: ["もくや"] },
    ]);
    expect(guessBrand("アンカー 充電器", mine)).toMatchObject({ id: "1", name: "安克", by: "known" });
    expect(name("Kitchen Knife 20 cm", mine)).toBeNull();
    expect(guessBrand("ZORBIX Lamp", mine)).toMatchObject({ id: "3" });
    expect(name("折りたたみ Zorbix 型 傘", mine)).toBeNull();
    expect(guessBrand("木の箱 Mokuya 小", mine)).toMatchObject({ id: "4" });
  });
});

describe("品牌名和压货天数", () => {
  it("写法不同算同一个；名字有问题会说", () => {
    expect(new Set(["ANKER", "Ａｎｋｅｒ", " anker "].map(brandKey)).size).toBe(1);
    expect(brandKey("L’Oréal")).toBe(brandKey("L'Oreal"));
    expect(brandKey("ル・クルーゼ")).toBe(brandKey("ルクルーゼ"));
    expect([brandNameProblem(""), brandNameProblem("—"), brandNameProblem("a›b"), brandNameProblem("x".repeat(41)), brandNameProblem("Anker")].map(Boolean)).toEqual([true, true, true, true, false]);
  });

  it("品牌 > 二级分类 > 一级分类 > 全局", () => {
    expect([unsoldDaysFor({ brand: 7, category: 20, parent: 40, global: 30 }), unsoldDaysFor({ brand: null, category: 20, parent: 40, global: 30 }), unsoldDaysFor({ category: null, parent: 40, global: 30 }), unsoldDaysFor({ global: 30 })]).toEqual([7, 20, 40, 30]);
    expect([parseUnsoldDays("14"), parseUnsoldDays(""), parseUnsoldDays(null), parseUnsoldDays(0), parseUnsoldDays("1.5"), parseUnsoldDays(366), parseUnsoldDays("abc")]).toEqual([14, null, null, undefined, undefined, undefined, undefined]);
    expect(categoryBrandPath({ name: "充电器", parentName: "数码" }, { name: "Anker" })).toBe("数码 › 充电器 › Anker");
    expect(categoryBrandPath(null, { name: "Anker" })).toBe("Anker");
  });
});
