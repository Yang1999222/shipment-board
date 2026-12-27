/** 新增订单 · 一单几个包裹（v3.11.0）：草稿、表单里的字怎么变成要存的、「商品加起来」那一行。数据是编的。 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { clearDraft, draftHasContent, emptyDraft, hasDraft, loadDraft, saveDraft } from "../src/lib/addOrderDraft.ts";
import { EMPTY_PARCEL, parcelsTotal, readParcels, sameNumberAt, totalNote, type ParcelDraft } from "../src/lib/newParcelForm.ts";
import { confirmedInputToApiBody } from "../src/lib/ordersApi.ts";

class MemStorage {
  m = new Map<string, string>();
  getItem = (k: string) => this.m.get(k) ?? null;
  setItem = (k: string, v: string) => void this.m.set(k, String(v));
  removeItem = (k: string) => void this.m.delete(k);
}
const g = globalThis as unknown as { window?: { sessionStorage: MemStorage } };
let had: unknown;
beforeEach(() => {
  had = g.window;
  g.window = { sessionStorage: new MemStorage() };
});
afterEach(() => {
  g.window = had as typeof g.window;
});

const box = (p: Partial<ParcelDraft>): ParcelDraft => ({ ...EMPTY_PARCEL, ...p });

describe("草稿", () => {
  it("第 2 个包裹和价格都留着，清空后没了", () => {
    const d = { ...emptyDraft("manual"), itemNote: "DEMO 录音笔", manualPrice: "3300", parcels: [box({ trackingNo: "DEMO2", itemNote: "DEMO 麦克风", qty: "2", price: "950" }), box({ carrier: "UPS" })] };
    saveDraft("k", d);
    expect(loadDraft("k")).toEqual(d);
    clearDraft("k");
    expect(hasDraft("k")).toBe(false);
  });

  it("只有第 2 个包裹填了字也算有内容；加了一块没填的不算", () => {
    expect(draftHasContent({ ...emptyDraft("manual"), parcels: [EMPTY_PARCEL] })).toBe(false);
    expect(draftHasContent({ ...emptyDraft("manual"), parcels: [EMPTY_PARCEL, box({ itemNote: "DEMO 麦克风" })] })).toBe(true);
    expect(draftHasContent({ ...emptyDraft("manual"), parcels: [box({ qty: "3" })] })).toBe(true);
    // 删掉第 2 个以后，第 1 个的价格看不见了，不能靠它说「还有没提交的」
    expect(draftHasContent({ ...emptyDraft("manual"), manualPrice: "5" })).toBe(false);
  });

  it("旧版存的草稿没有这几项；坏的包裹丢掉或补成默认的", () => {
    const put = (v: object) => g.window!.sessionStorage.setItem("wuliu-add-order-draft-v1:old", JSON.stringify(v));
    put({ mode: "manual", itemNote: "DEMO 耳机" });
    expect(loadDraft("old")).toMatchObject({ manualPrice: "", parcels: [] });
    put({ mode: "manual", itemNote: "x", parcels: [null, 3, { itemNote: "DEMO 麦克风", qty: 2 }] });
    expect(loadDraft("old")!.parcels).toEqual([box({ itemNote: "DEMO 麦克风" })]);
    put({ mode: "manual", itemNote: "x", parcels: "bad" });
    expect(loadDraft("old")!.parcels).toEqual([]);
    put({ mode: "manual", itemNote: "x", parcels: Array.from({ length: 40 }, () => ({ itemNote: "y" })) });
    expect(loadDraft("old")!.parcels).toHaveLength(19);
  });
});

describe("要存的", () => {
  it("两个包裹：只带 parcels，不带老写法的 items / package", () => {
    const r = readParcels([box({ trackingNo: " demo 1 ", itemNote: " DEMO 录音笔 ", price: "3,300" }), box({ itemNote: "DEMO 麦克风", qty: "", carrier: " UPS " })], "JPY");
    if (!r.ok) throw new Error(r.message);
    expect(r.parcels).toEqual([
      { trackingNo: "DEMO1", carrier: "", items: [{ name: "DEMO 录音笔", quantity: 1, unitPrice: "3300" }] },
      { trackingNo: null, carrier: "UPS", items: [{ name: "DEMO 麦克风", quantity: 1, unitPrice: null }] },
    ]);
    const body = confirmedInputToApiBody({ itemNote: "DEMO 录音笔", trackingNo: "DEMO1", carrier: "UPS", quantity: 1, parcels: [{ trackingNo: "DEMO1", items: [{ name: "DEMO 录音笔" }] }, { items: [{ name: "DEMO 麦克风" }] }] });
    expect([body.items, body.package, body.parcels?.length, body.notes]).toEqual([undefined, undefined, 2, "DEMO 录音笔"]);
  });

  it("一个包裹：还是老写法", () => {
    const body = confirmedInputToApiBody({ itemNote: "DEMO 录音笔", trackingNo: "DEMO1", carrier: "UPS", quantity: 2 });
    expect([body.parcels, body.items, body.package]).toEqual([undefined, [{ name: "DEMO 录音笔", quantity: 2 }], { carrier: "UPS", trackingNo: "DEMO1", stage: undefined }]);
  });

  it("单号一样的指出是和第几个；空的不算一样", () => {
    const list = [box({ trackingNo: "demo 1" }), box({}), box({}), box({ trackingNo: "DEMO1" })];
    expect(list.map((_, i) => sameNumberAt(list, i))).toEqual([-1, -1, -1, 0]);
    const r = readParcels(list.map((p) => ({ ...p, itemNote: "DEMO" })));
    expect(r.ok ? "" : r.message).toBe("第 1 个和第 4 个包裹的单号一样，同一个单号只算一个包裹");
  });

  it("件数写错的说清是第几个", () => {
    const why = (qty: string) => {
      const r = readParcels([box({ itemNote: "DEMO 甲" }), box({ itemNote: "DEMO 乙", qty })]);
      return r.ok ? "过了" : r.message;
    };
    for (const q of ["0", "-1", "1.5", "abc", "10000"]) expect(why(q), q).toContain("第 2 个包裹里「DEMO 乙」的件数不对");
    expect(why(" 3 ")).toBe("过了");
  });
});

describe("商品加起来", () => {
  const list = [box({ price: "3300" }), box({ price: "950", qty: "2" })];
  it("都填了价才加得出", () => {
    expect(parcelsTotal(list)).toBe(5200);
    expect(parcelsTotal([list[0]!, box({})])).toBeNull();
    expect(parcelsTotal([box({ price: "0.1", qty: "3" }), box({ price: "19.9" })])).toBe(20.2);
  });

  it.each([
    ["一样", "5,200", "JPY", "商品加起来 ¥5,200，和整单实付一样", false],
    ["实付少", "5000", "JPY", "商品加起来 ¥5,200，整单实付 ¥5,000，实付少 ¥200。有运费、优惠的话正常，照样能存", true],
    ["实付多", "5200.5", "USD", "商品加起来 $5,200.00，整单实付 $5,200.50，实付多 $0.50。有运费、优惠的话正常，照样能存", true],
    ["没填实付", "", "JPY", "没填整单实付，会按商品加起来的 ¥5,200 存", false],
    ["币种也没选", "", "", "没填整单实付，会按商品加起来的 5,200.00 存（还没选币种）", false],
  ])("%s", (_, amount, currency, text, warn) => {
    expect(totalNote(list, amount, currency)).toEqual({ text, warn });
  });

  it("有没填价的写明是第几个；都没填、写错的不说话", () => {
    const some = [box({ price: "3300" }), box({}), box({})];
    expect(totalNote(some, "5000", "JPY")?.text).toBe("第 2、3 个包裹没填价格，成本先按件数平分整单实付");
    expect(totalNote(some, "", "JPY")?.text).toBe("第 2、3 个包裹没填价格，加不出整单多少钱");
    expect(totalNote([box({}), box({})], "5000", "JPY")).toBeNull();
    expect(totalNote([box({ price: "abc" }), box({ price: "1" })], "", "JPY")).toBeNull();
    expect(totalNote(list, "看不懂", "JPY")).toBeNull();
    expect(totalNote([box({ price: "1", qty: "abc" }), box({ price: "1" })], "", "JPY")).toBeNull();
    expect(totalNote([], "5000", "JPY")).toBeNull();
    // 别的币种的数不能加进来
    expect(totalNote([box({ price: "3300円" }), box({ price: "$950" })], "", "JPY")).toBeNull();
    expect(totalNote([box({ price: "3300円" }), box({ price: "¥1,900" })], "", "JPY")?.text).toContain("¥5,200");
  });
});
