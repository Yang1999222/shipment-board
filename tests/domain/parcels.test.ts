/** 一单几个包裹：存之前的核对。数据是编的。 */
import { describe, expect, it } from "vitest";
import { checkParcels, linesTotal, priceText } from "../../shared/domain/parcels.ts";

const items = [{ id: "a", name: "DEMO 录音笔", quantity: 1 }, { id: "b", name: "DEMO 麦克风", quantity: 3 }];
const ok = (input: Parameters<typeof checkParcels>[0]) => {
  const r = checkParcels(input, items, [{ id: "p1" }, { id: "p2" }]);
  if (!r.ok) throw new Error(r.message);
  return r.value;
};
const why = (input: Parameters<typeof checkParcels>[0]) => {
  const r = checkParcels(input, items, [{ id: "p1" }, { id: "p2" }]);
  return r.ok ? "过了" : r.message;
};

describe("checkParcels", () => {
  it("单号去空格、转大写；0 件的去掉，同一样写两行的合成一行", () => {
    expect(ok({ parcels: [{ id: "p1", items: [{ itemId: "a", quantity: 1 }, { itemId: "b", quantity: 0 }] }, { trackingNo: " demo 01 ", carrier: " UPS ", items: [{ itemId: "b", quantity: 1 }, { itemId: "b", quantity: 2 }] }] }).parcels).toEqual([
      { id: "p1", items: [{ itemId: "a", quantity: 1 }] },
      { trackingNo: "DEMO01", carrier: "UPS", items: [{ itemId: "b", quantity: 3 }] },
    ]);
  });

  it("还没有单号的包裹能先放着", () => {
    expect(ok({ parcels: [{ trackingNo: "", items: [] }] }).parcels).toEqual([{ trackingNo: "", items: [] }]);
  });

  it("对不上的都说清楚", () => {
    expect(why({ parcels: [{ id: "p9", items: [] }] })).toContain("不在这一单里");
    expect(why({ parcels: [{ id: "p1", items: [] }, { id: "p1", items: [] }] })).toContain("写了两遍");
    expect(why({ parcels: [{ trackingNo: "demo1", items: [] }, { trackingNo: "DEMO1", items: [] }] })).toContain("单号一样");
    expect(why({ parcels: [{ items: [{ itemId: "zz", quantity: 1 }] }] })).toContain("商品已经不在");
    expect(why({ parcels: [{ items: [{ itemId: "b", quantity: 1.5 }] }] })).toContain("件数不对");
    expect(why({ parcels: [{ items: [{ itemId: "b", quantity: 2 }] }, { items: [{ itemId: "b", quantity: 2 }] }] })).toBe("「DEMO 麦克风」一共 3 件，分到包裹里的有 4 件");
    expect(why({ parcels: [], prices: [{ itemId: "a", unitPrice: "一百" }] })).toContain("价格看不出");
    expect(why({ parcels: [], amount: "0" })).toContain("订单实付");
  });

  it("价格和实付：写法不同都认，空的是清空，没带的不动", () => {
    expect(ok({ parcels: [], amount: "¥ 5,200", currency: "jpy", prices: [{ itemId: "a", unitPrice: "3,300" }, { itemId: "b", unitPrice: "" }] })).toEqual({ parcels: [], amount: "5200", currency: "JPY", prices: [{ itemId: "a", unitPrice: "3300" }, { itemId: "b", unitPrice: null }] });
    expect(ok({ parcels: [] })).toEqual({ parcels: [] });
    expect(ok({ parcels: [], amount: null }).amount).toBeNull();
  });
});

it("priceText / linesTotal", () => {
  expect([priceText("12.50"), priceText(""), priceText("-3"), priceText("0")]).toEqual(["12.5", null, undefined, undefined]);
  expect(linesTotal([{ quantity: 1, unitPrice: "19.9" }, { quantity: 3, unitPrice: "0.1" }, { quantity: 1, unitPrice: null, cancelled: true }])).toBe(20.2);
  expect(linesTotal([{ quantity: 1, unitPrice: "19.9" }, { quantity: 1, unitPrice: null }])).toBeNull();
  expect(linesTotal([])).toBeNull();
});
