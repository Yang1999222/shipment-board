/** v3 P5 选品、压货、定价、市场价的规则（R5.2–R5.6）。金额都是分，全是编造的数字。 */
import { describe, expect, it } from "vitest";
import { cleanMarketUrl, MARKET_SOURCES, marketSearchUrl } from "../../shared/domain/marketSearch.ts";
import { breakEvenPrice, median, priceAdvice, profitBy, unsoldAdvice, unsoldConclusion, unsoldHeadline, adviceForProduct, type InsightData, type InsightSale, type InsightUnit, type PriceInput, type UnsoldAdvice } from "../../shared/domain/stockInsights.ts";
import { feeFromRate } from "../../shared/domain/costing.ts";

const unit = (id: string, name: string, total: string | null, more: Partial<InsightUnit> = {}): InsightUnit => ({
  id, name, brand: null, category: null, sku: null, listingId: null, saleState: "sold", place: "inhand", surplus: false, receivedAt: "2026-12-01T02:00:00Z", listedAt: null, listedDays: null, unsoldLimit: 30, unsold: false, listPrice: null, channelIds: [],
  cost: { item: total, fees: "0.00", total, approx: false, feesByCount: false }, ...more,
});
const brand = (name: string) => ({ brand: { id: name, name, source: "auto" as const } });
const sale = (id: string, unitIds: string[], price: number, more: Partial<InsightSale> = {}): InsightSale => ({ id, unitIds, price, status: "realized", soldDay: "2026-12-11", platformFee: 0, shippingFee: 0, shipped: true, channelId: "x", channelName: "闲鱼", ...more });
const data = (units: InsightUnit[], sales: InsightSale[]): InsightData => ({ units, byId: new Map(units.map((u) => [u.id, u])), sales });

describe("选品：按品牌 / 商品 / 渠道汇总", () => {
  const units = [
    unit("a1", "DEMO 杯", "100.00", { ...brand("Acme"), listedAt: "2026-12-06T02:00:00Z" }), unit("a2", "DEMO 杯", "33.33", brand("Acme")), unit("b1", "DEMO 灯", "66.67", brand("Birch")),
    unit("b2", "DEMO 灯", null, brand("Birch")), unit("c1", "DEMO 伞", "50.00"), unit("d1", "DEMO 尺", "10.00", brand("Birch")),
  ];
  const d = data(units, [
    sale("s1", ["a1"], 15_000, { platformFee: 90, shippingFee: 800 }),
    sale("s2", ["a2", "b1"], 20_001, { status: "expected" }),
    sale("s3", ["b2"], 9_900),
    sale("s4", ["c1"], 8_000, { status: "returned", platformFee: 100, shippingFee: 900 }),
    sale("s5", ["d1"], 5_000, { status: "cancelled" }),
  ]);

  it("组合按成本拆、合计相等；没填成本单独数；退货不算收入；取消的不算", () => {
    for (const dim of ["brand", "product", "channel", "category"] as const) {
      const r = profitBy(d, dim);
      expect(r.rows.reduce((a, x) => a + x.revenue, 0)).toBe(r.total.revenue);
      expect(r.rows.reduce((a, x) => a + (x.profit ?? 0), 0)).toBe(r.total.profit);
    }
    const r = profitBy(d, "brand");
    // s1：15000−90−800−10000 = 4110；s2：20001−10000 = 10001；退货 −1000
    expect(r.total).toMatchObject({ revenue: 35_001, profit: 13_111, expected: 10_001, realized: 3_110, loss: 1_000, sales: 4, pieces: 3, returned: 1, unknown: 1, unknownSales: 1, unknownRevenue: 9_900 });
    const acme = r.rows.find((x) => x.name === "Acme")!;
    const birch = r.rows.find((x) => x.name === "Birch")!;
    expect(acme.revenue + birch.revenue).toBe(35_001);
    expect(acme).toMatchObject({ pieces: 2, combined: true, few: true, saleIds: ["s1", "s2"], profit: 4_110 + 3_333 });
    expect(birch).toMatchObject({ pieces: 1, unknown: 1, combined: true, saleIds: ["s2", "s3"] });
    expect(r.rows.find((x) => x.key === "none")).toMatchObject({ name: "没认出品牌", revenue: 0, profit: -1_000, margin: null, returned: 1 });
    // 渠道不拆，不标含组合
    expect(profitBy(d, "channel").rows[0]).toMatchObject({ name: "闲鱼", combined: false });
  });

  it("全都没填成本：利润是不知道，不是 0，排在最后", () => {
    const r = profitBy(data([unit("n", "DEMO 新", null)], [sale("s", ["n"], 5_000)]), "product");
    expect(r.rows[0]).toMatchObject({ profit: null, margin: null, pieces: 0, unknown: 1 });
    expect(r.total).toMatchObject({ revenue: 0, profit: 0 });
  });

  it("平均卖出天数从上架算，没上架过从到手算；日期范围含两头", () => {
    expect(profitBy(d, "product", { from: "2026-12-11", to: "2026-12-11" }).total.sales).toBe(4);
    expect(profitBy(d, "product", { from: "2026-12-12" }).total.sales).toBe(0);
    // 12-06 上架 → 5 天；12-01 到手 → 10 天
    expect(profitBy(d, "product").rows.find((x) => x.name === "DEMO 杯")!.avgDays).toBe(7.5);
  });
});

describe("定价", () => {
  const base: PriceInput = { costs: [10_000], history: [], market: [], listedDays: null, limit: 30, feeRate: 1.6, shipping: 1_000, today: "2026-12-22" };
  it("保本价含手续费和运费：再少一分就亏", () => {
    for (const [cost, rate, ship] of [[10_000, 1.6, 1_000], [3_333, 0.6, 0], [1, 5, 799], [99_999, 12.5, 2_300]] as const) {
      const p = breakEvenPrice(cost, rate, ship)!;
      expect(p - feeFromRate(p, rate) - ship - cost).toBeGreaterThanOrEqual(0);
      expect(p - 1 - feeFromRate(p - 1, rate) - ship - cost).toBeLessThan(0);
    }
    expect(breakEvenPrice(100, 100, 0)).toBeNull();
    expect(median([3, 1, 2])).toBe(2);
    expect(median([])).toBeNull();
  });

  it("没填运费的卖出（导入的存成 0）不当成不花钱；有填过的才拿来预估", () => {
    const us = [unit("o1", "DEMO 杯", "40.00"), unit("o2", "DEMO 杯", "40.00"), unit("o3", "DEMO 杯", "40.00", { saleState: "listed" })];
    const opts = { market: [], rates: new Map([["x", 0]]), today: "2026-12-20" };
    const none = adviceForProduct(data(us, [sale("t1", ["o1"], 9_000)]), us, opts);
    expect([none.shipping, none.missing.join().includes("没算运费")]).toEqual([null, true]);
    const some = adviceForProduct(data(us, [sale("t1", ["o1"], 9_000), sale("t2", ["o2"], 9_000, { shippingFee: 800 })]), us, opts);
    expect([some.shipping, some.breakEven]).toEqual([800, 4_800]);
  });

  it("没成本或没参考：给不出，写明为什么", () => {
    expect(priceAdvice({ ...base, costs: [null], history: [{ saleId: "s", price: 1, day: "2026-12-01" }] })).toMatchObject({ low: null, high: null, breakEven: null, missing: ["没填成本，算不出保本价，也给不出建议价"] });
    expect(priceAdvice({ ...base, costs: [-5000] }).reasons.join()).toContain("成本 −¥50.00");
    const no = priceAdvice(base);
    expect(no).toMatchObject({ low: null, high: null });
    expect(no.breakEven).toBeGreaterThan(11_000);
    expect(no.missing.join()).toContain("给不出建议价");
    expect(priceAdvice({ ...base, feeRate: null, shipping: null }).missing.join()).toMatch(/没算手续费.*没算运费/);
  });

  it("以前卖价和市场价之间；亚马逊只列出不当卖价；太旧的不用", () => {
    const a = priceAdvice({
      ...base, history: [{ saleId: "s2", price: 16_000, day: "2026-12-10" }, { saleId: "s1", price: 14_000, day: "2026-11-10" }],
      market: [
        { id: "m1", source: "xianyu", sourceName: "闲鱼", kind: "sell", cents: 18_000, day: "2026-12-20" },
        { id: "m2", source: "taobao", sourceName: "淘宝", kind: "sell", cents: 90_000, day: "2026-08-01" },
        { id: "m3", source: "amazon_jp", sourceName: "亚马逊日本", kind: "buy", cents: 9_000, day: "2026-12-20" },
      ],
    });
    expect(a).toMatchObject({ low: 15_000, high: 18_000, belowBreakEven: false, saleIds: ["s2", "s1"], marketIds: ["m1", "m3"] });
    expect(a.reasons.join()).toContain("不当卖价参考");
  });

  it("低于保本就明说；压得久往下让；低的一头抬到保本价", () => {
    const h = [{ saleId: "s", price: 8_000, day: "2026-12-10" }];
    const low = priceAdvice({ ...base, history: h });
    expect(low.belowBreakEven).toBe(true);
    expect(low.reasons.join()).toContain("会亏");
    const mid = priceAdvice({ ...base, history: [{ ...h[0]!, price: 11_500 }] });
    expect(mid.low).toBe(mid.breakEven);
    const old = priceAdvice({ ...base, history: [{ ...h[0]!, price: 30_000 }], listedDays: 61 });
    expect(old.high).toBe(28_400); // 30000 × 1.05 × 0.9 = 28350，取整到元
  });
});

describe("压货", () => {
  const u = (id: string, days: number, cost: string | null, price: string | null, more: Partial<InsightUnit> = {}) => unit(id, `DEMO ${id}`, cost, { saleState: "listed", listedDays: days, unsold: days > 30, listPrice: price, ...more });
  const run = (units: InsightUnit[], sales: InsightSale[] = []) => {
    const d = data(units, sales);
    return unsoldAdvice(d, (x) => adviceForProduct(d, [x], { market: [], rates: new Map([["x", 0]]), today: "2026-12-22" }));
  };
  it("超过上限降价、超过两倍清货；最低降到保本，清货才许亏而且明说亏多少", () => {
    const [clear, cut, floor] = run([u("降", 31, "50.00", "200.00"), u("清", 61, "190.00", "200.00"), u("底", 31, "195.00", "200.00"), u("新", 30, "1.00", "2.00")]);
    expect(clear).toMatchObject({ name: "DEMO 清", action: "clear", target: 16_000, loss: 3_000 });
    expect(clear!.conclusion).toContain("卖一件亏 ¥30.00");
    expect([cut!.name, floor!.name].sort()).toEqual(["DEMO 底", "DEMO 降"].sort());
    const by = (n: string) => [cut!, floor!].find((x) => x.name === n)!;
    expect(by("DEMO 降")).toMatchObject({ action: "cut", target: 18_000, loss: null, conclusion: "建议降价到 ¥180.00" });
    expect(by("DEMO 底")).toMatchObject({ target: 19_500, loss: null });
  });
  it("挂牌价已经不高于参考价下限：先别降；高一点的最多降到参考价；到清货线的照样清货、写明亏多少", () => {
    // 参考价：以前卖 ¥320 和 ¥350 的中间价 335 ±5%，再让 5%（清货线让 10%）
    const at = (days: number, cost: string, price: string | null) => {
      const units = [u("壶", days, cost, price), unit("旧1", "DEMO 壶", "1.00"), unit("旧2", "DEMO 壶", "1.00")];
      const d = data(units, [sale("s1", ["旧1"], 32_000), sale("s2", ["旧2"], 35_000)]);
      const advice = adviceForProduct(d, units, { market: [], rates: new Map([["x", 0]]), today: "2026-12-22" });
      return { advice, row: unsoldAdvice(d, () => advice)[0]! };
    };
    const { advice, row } = at(45, "200.00", "150.00");
    expect([advice.low, advice.high]).toEqual([30_200, 33_400]);
    expect(row).toMatchObject({ action: "hold", target: null, ref: 30_200, loss: 5_000 });
    expect(row.conclusion).toBe("价格已经偏低：挂牌 ¥150.00，比参考价 ¥302.00 低，先别降，换渠道或重拍图片再试；按挂牌价卖一件亏 ¥50.00");
    expect(row.reasons.join()).not.toMatch(/降|清货/);
    expect(at(45, "100.00", "150.00").row.conclusion).not.toContain("亏");
    // 正好等于下限也不降；高一分就能降，但不低于下限
    expect(at(45, "100.00", "302.00").row).toMatchObject({ action: "hold", conclusion: expect.stringContaining("已经是参考价 ¥302.00 的最低") });
    expect(at(45, "100.00", "302.01").row).toMatchObject({ action: "cut", target: 30_200 });
    expect(at(45, "100.00", "400.00").row).toMatchObject({ action: "cut", target: 33_400 });
    expect(at(45, "100.00", null).row).toMatchObject({ action: "cut", target: 33_400 });
    // 清货：参考价下限和挂牌价八折里低的那个
    const clear = at(61, "200.00", "150.00").row;
    expect(clear).toMatchObject({ action: "clear", target: 12_000, loss: 8_000, conclusion: "建议清货到 ¥120.00，低于保本价，卖一件亏 ¥80.00" });
    expect(at(61, "100.00", "900.00").row).toMatchObject({ action: "clear", target: 28_600, loss: null });
    // 不让发金额时只说做法
    const say = (r: UnsoldAdvice) => unsoldConclusion({ action: r.action, target: r.target == null ? null : "x", listPrice: "x", ref: "y", loss: r.loss == null ? null : "x" }, false);
    expect([say(row), say(clear)]).toEqual(["价格已经偏低，先别降，换渠道或重拍图片再试；按挂牌价卖会亏", "建议清货，会亏"]);
    expect([row, clear].map((r) => unsoldHeadline({ action: r.action, target: r.target == null ? null : "1234.50" }))).toEqual(["价格已经偏低", "清货 ¥1,234.50"]);
  });
  it("没有参考价：和以前一样按挂牌价打折，最低到保本", () => {
    expect(run([u("甲", 45, "200.00", "150.00")])[0]).toMatchObject({ action: "cut", target: 13_500, ref: null, loss: 6_500 });
    expect(run([u("甲", 45, "200.00", null)])[0]).toMatchObject({ action: "cut", target: null, conclusion: "建议降价，但给不出价" });
  });
  it("自己没填成本、同款填过：能给价，但写明用的是同款的成本；都没填才给不出", () => {
    const units = [u("甲", 40, null, "100.00", { name: "DEMO 同款" }), unit("乙", "DEMO 同款", "50.00", { saleState: "unlisted" }), u("丙", 40, null, "100.00")];
    const d = data(units, []);
    const rows = unsoldAdvice(d, (x) => adviceForProduct(d, units.filter((y) => y.name === x.name), { market: [], rates: new Map([["x", 0]]), today: "2026-12-20" }));
    const [same, none] = [rows.find((r) => r.name === "DEMO 同款")!, rows.find((r) => r.name === "DEMO 丙")!];
    expect([same.cost, same.breakEven, same.target]).toEqual([null, 5_000, 9_000]);
    expect(same.reasons.join()).toContain("这件没填成本，按同款填过的成本 ¥50.00 算");
    expect([none.breakEven, none.target]).toEqual([null, null]);
    expect(none.reasons.join()).toContain("没填成本，先补上成本才能给价");
  });
  it("没填成本给不出价；同一个商家编码合成一条", () => {
    expect(run([u("无", 40, null, "10.00")])[0]).toMatchObject({ target: null, cost: null });
    const r = run([u("甲", 40, "10.00", "90.00", { listingId: "L" }), u("乙", 50, "12.00", "90.00", { listingId: "L" })]);
    expect(r).toHaveLength(1);
    expect(r[0]).toMatchObject({ unitIds: ["甲", "乙"], listedDays: 50, cost: 1_200 });
  });
});

describe("市场价的网址", () => {
  it("搜索页只会是名单里的网站，商品名编码进参数，太长截断", () => {
    for (const s of MARKET_SOURCES) {
      const url = new URL(marketSearchUrl(s.id, "DEMO 杯&q=x #1 ../")!);
      expect(url.protocol).toBe("https:");
      expect(url.hostname === s.domain || url.hostname.endsWith(`.${s.domain}`)).toBe(true);
      expect(url.searchParams.get(s.param)).toBe("DEMO 杯&q=x #1 ../");
      expect([...url.searchParams]).toHaveLength(1);
    }
    expect(new URL(marketSearchUrl("jd", "长".repeat(300))!).searchParams.get("keyword")).toHaveLength(80);
    expect(marketSearchUrl("jd", " \u0000 ")).toBeNull();
    expect(marketSearchUrl("evil" as never, "x")).toBeNull();
  });
  it("贴回来的网址只收这个平台的 https", () => {
    expect(cleanMarketUrl("taobao", "https://item.taobao.com/item.htm?id=1")).toContain("item.taobao.com");
    expect(cleanMarketUrl("taobao", "https://detail.tmall.com/item.htm?id=1")).toContain("detail.tmall.com"); // 淘宝搜出来的常是天猫
    for (const bad of ["http://item.taobao.com/1", "https://taobao.com.example.com/", "https://eviltaobao.com/", "https://a@taobao.com/", "https://taobao.com:8443/", "javascript:alert(1)", "https://jd.com/1"]) expect(cleanMarketUrl("taobao", bad), bad).toBeNull();
  });
});
