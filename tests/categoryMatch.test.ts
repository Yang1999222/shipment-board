/** 按商品名认分类：四种语言的预设、适用机型不算、紧挨着看最后一个、认不准就空着（商品名全部编造）。 */
import { describe, expect, it } from "vitest";
import { CATEGORY_PRESETS, SERIES_KEYS } from "../src/domain/categoryPresets.ts";
import { CATEGORY_CHILD_MAX, CATEGORY_KEYWORD_MAX, categoryNameProblem, categoryPicker, planPresets, type CategoryLike } from "../src/domain/categories.ts";
import { categoryChunks, matchText } from "../src/domain/categoryMatch.ts";
import { KEYWORD_LEN_MAX, parseKeywords } from "../src/domain/shippingTags.ts";
import { readStarterOff, shouldOfferStarter, turnStarterOff, turnStarterOn } from "../src/lib/categoryStarter.ts";

const pick = categoryPicker(planPresets([]).list);
const of = (...names: string[]) => pick(names)?.name ?? null;

describe("预设按商品名归类", () => {
  it.each([
    // 中文
    ["Acme 主动降噪耳机 黑色", "耳机音频"],
    ["Demo 便携充电宝 10000mAh", "手机配件"],
    ["Demo 不锈钢保温杯 500ml", "厨房用品"],
    ["Demo 大容量保温杯家用", "厨房用品"],
    // 日文
    ["【Amazon.co.jp限定】Demo ワイヤレスイヤホン Bluetooth 5.3 ノイズキャンセリング ブラック", "耳机音频"],
    ["Demo ステンレス マグボトル 500ml 真空断熱", "厨房用品"],
    ["Demo 日焼け止め ジェル SPF50+ 70g", "美妆护肤"],
    ["[デモ] スニーカー ランニング メンズ 26.5cm", "鞋包"],
    ["Demo ﾜｲﾔﾚｽﾏｲｸ 2個セット", "麦克风录音"],
    // 德文：变音符号、复合词、复数
    ["Demo Bluetooth-Kopfhörer mit Ladecase, 40 Std. Akku", "耳机音频"],
    ["Demo Sportkopfhörer kabellos", "耳机音频"],
    ["Demo Akku-Staubsauger 2in1", "家用电器"],
    ["Demo Elektrische Zahnbürsten, 2 Stück", "个人护理"],
    // 英文
    ["Acme Wireless Earbuds, Charging Case, 30h Playtime", "耳机音频"],
    ["Demo Heart Rate Monitor Chest Strap", "健康仪器"],
    ["Demo 27 inch Monitor 144Hz", "电脑周边"],
  ])("%s → %s", (name, want) => {
    expect(of(name)).toBe(want);
  });

  it("适用机型、附带的东西不算这件货", () => {
    expect(of("Demo Charger for Smartwatch and Headphones")).toBe("手机配件");
    expect(of("Demo Ladegerät für Kamera")).toBe("手机配件");
    expect(of("Demo ミラーレスカメラ用 バッテリー")).toBeNull();
    expect(of("Demo Switch 2 対応 コントローラー")).toBe("游戏");
    expect(of("Demo 掃除機用フィルター 2枚")).toBe("滤网耗材");
    expect(of("Demo 适用于相机的充电器")).toBe("手机配件");
    expect(of("Demo Spielzeug mit Kamera")).toBe("毛绒益智玩具");
    expect(of("Demo スマートウォッチ マイク内蔵")).toBe("智能穿戴");
    // 只有适用机型，没说是什么
    expect(of("Demo Aufsatz für Zahnbürste")).toBeNull();
    expect(of("Demo Set for PS5")).toBeNull();
  });

  it("几个词紧挨着看最后一个；后面跟着不认识的配件就空着", () => {
    expect(of("Demo 耳机收纳盒")).toBe("家居收纳");
    expect(of("Demo Mouse Pad XL")).toBe("电脑周边");
    expect(of("Demo Headphone Stand")).toBeNull();
    // 「充電式」说的是供电方式，不是配件
    expect(of("Demo LED ランタン 充電式")).toBe("户外骑行");
    expect(of("Demo 台灯 充电式")).toBe("家纺灯具");
    expect(of("Demo カメラケース")).toBeNull();
    expect(of("Demo カメラ バッテリー")).toBeNull();
    expect(of("Demo カメラ ABC-1 バッテリー")).toBeNull();
    expect(of("Demo Camera X100 Battery")).toBeNull();
    expect(of("Demo Kopfhörerständer Holz")).toBeNull();
  });

  it("系列名：没写品类词也认得出；配件、替换件和适用机型不算", () => {
    expect(of("Demo Apple Watch Series 99")).toBe("智能穿戴");
    expect(of("Demo Lego Technic 00000")).toBe("模型手办");
    expect(of("Demo PS5 Headset")).toBe("耳机音频");
    expect(of("Demo Kindle Paperwhite ケース")).toBeNull();
    expect(of("Demo GoPro Hero 99 Akku")).toBeNull();
    expect(of("Demo Roomba 000 交換ブラシ")).toBeNull();
    expect(of("Demo Hülle für Galaxy Tab")).toBeNull();
    expect(of("Demo AirPods + Lego City")).toBeNull();
    // 后面列的是支持的设备
    expect(of("Demo Capture X1, 4K, PS5")).toBeNull();
    expect(of("Demo X1 PS5 Xbox Series")).toBeNull();
    expect(of("Demo Nintendo Switch 2")).toBe("游戏");
    // 光有牌子不算；「高达」多半是「最高到」
    expect(of("Sony DEMO-1")).toBeNull();
    expect(of("Demo 高达 500W")).toBeNull();
  });

  it("各类的系列名一样多，看不出偏哪一类", () => {
    const n = CATEGORY_PRESETS.flatMap((p) => p.children.map((c) => c.keywords.filter((k) => SERIES_KEYS.has(matchText(k))).length));
    expect(new Set(n)).toEqual(new Set([7]));
  });

  it("英文按整词比，不从别的词里认出来", () => {
    expect(of("Panasonic DEMO-100")).toBeNull();
    expect(of("Demo Applicable Husband Gamer Towelette")).toBeNull();
    expect(of("Demo Resistance Band")).toBe("运动装备");
    expect(of("Demo Handschuhe Winter")).toBe("服装");
  });

  it("一单几件：一样的归进去，不一样的空着，认不出的那件不影响", () => {
    expect(of("Demo 耳机", "Demo headphones")).toBe("耳机音频");
    expect(of("Demo 耳机", "Demo 神秘物品")).toBe("耳机音频");
    expect(of("Demo 耳机", "Demo 口红")).toBeNull();
    expect(of("")).toBeNull();
  });

  it("很长的商品名也很快", () => {
    const t = Date.now();
    for (const x of ["a ", "a- ", "用", "ア", "for ", "mit für ", "1 2/"]) categoryChunks(x.repeat(4000));
    expect(Date.now() - t).toBeLessThan(1500);
  });
});

describe("预设本身", () => {
  it("名字、个数、关键词都合规，同一个词只在一个分类里", () => {
    const owner = new Map<string, string>();
    for (const p of CATEGORY_PRESETS) {
      expect(categoryNameProblem(p.name)).toBeNull();
      expect(p.children.length).toBeLessThanOrEqual(CATEGORY_CHILD_MAX);
      for (const c of p.children) {
        expect(categoryNameProblem(c.name)).toBeNull();
        expect(c.keywords.filter((k) => [...k].length > KEYWORD_LEN_MAX)).toEqual([]);
        // 在设置页原样存一次不能少词
        expect(parseKeywords(c.keywords.join("、"), CATEGORY_KEYWORD_MAX)).toEqual(c.keywords);
        for (const k of c.keywords) {
          const key = matchText(k);
          expect([k, owner.get(key) ?? c.name]).toEqual([k, c.name]);
          owner.set(key, c.name);
          expect([k, of(`Demo ${k}`)]).toEqual([k, c.name]);
        }
      }
    }
  });
});

describe("planPresets", () => {
  const mine: CategoryLike[] = [
    { id: "t", parentId: null, name: "数码电子", color: "red", sortOrder: 5 },
    { id: "a", parentId: "t", name: "耳机音频", color: "slate", sortOrder: 1, keywords: ["我的词", "耳机"], auto: false },
  ];
  it("同名的不动；要补关键词时才补，原来的词留在前面，自动开关不变", () => {
    const plain = planPresets(mine);
    expect(plain.list.find((c) => c.id === "a")).toMatchObject({ keywords: ["我的词", "耳机"], auto: false, isNew: false });
    expect(plain.list.find((c) => c.id === "t")!.color).toBe("red");
    expect(plain.keywords).toBeGreaterThan(0);
    const more = planPresets(mine, true).list.find((c) => c.id === "a")!;
    expect(more.keywords.slice(0, 2)).toEqual(["我的词", "耳机"]);
    expect(more.keywords.length).toBe(2 + plain.keywords);
    expect(more.auto).toBe(false);
    expect(mine[1]!.keywords).toEqual(["我的词", "耳机"]);
    // 补完就没有要补的了
    expect(planPresets(planPresets(mine, true).list, true)).toMatchObject({ added: 0, keywords: 0 });
  });
});

describe("提示条", () => {
  const data = (total: number, n: number) => ({ total, uncategorized: total, categories: Array.from({ length: n }, () => ({}) as never) });
  it("有单、没分类、没关过才出；关掉以后一直不出", () => {
    expect(shouldOfferStarter(undefined, false)).toBe(false);
    expect(shouldOfferStarter(data(0, 0), false)).toBe(false);
    expect(shouldOfferStarter(data(3, 1), false)).toBe(false);
    expect(shouldOfferStarter(data(3, 0), false)).toBe(true);
    expect(shouldOfferStarter(data(3, 0), true)).toBe(false);
    const m = new Map<string, string>();
    const s = { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), removeItem: (k: string) => void m.delete(k) };
    expect(readStarterOff(s)).toBe(false);
    turnStarterOff(s);
    expect(m.size).toBe(1);
    expect(readStarterOff(s)).toBe(true);
    // 从「数据整理」点进来，重新给看
    turnStarterOn(s);
    expect(m.size).toBe(0);
    expect(readStarterOff(s)).toBe(false);
  });
});
