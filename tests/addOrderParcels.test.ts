/** 新增订单 · 一单几个包裹（v3.11.0）：草稿、表单里的字怎么变成要存的、「商品加起来」那一行。数据是编的。 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { clearDraft, draftHasContent, emptyDraft, hasDraft, loadDraft, saveDraft } from "../src/lib/addOrderDraft.ts";
import { EMPTY_ITEM, EMPTY_PARCEL, itemsOf, itemTotal, parcelsTotal, readParcels, sameNumberAt, totalNote, withItems, type ItemDraft, type ParcelDraft } from "../src/lib/newParcelForm.ts";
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
const thing = (itemNote: string, qty = "1", price = ""): ItemDraft => ({ itemNote, qty, price });

describe("草稿", () => {
  it("第 2 个包裹和价格都留着，清空后没了", () => {
    const d = { ...emptyDraft("manual"), itemNote: "DEMO 录音笔", manualPrice: "3300", parcels: [box({ trackingNo: "DEMO2", itemNote: "DEMO 麦克风", qty: "2", price: "950" }), box({ carrier: "UPS" })] };
    saveDraft("k", d);
    expect(loadDraft("k")).toEqual(d);
    clearDraft("k");
    expect(hasDraft("k")).toBe(false);
  });

  it("每个包裹里的几样物品都留着", () => {
    const d = { ...emptyDraft("manual"), itemNote: "DEMO 录音笔", moreItems: [thing("DEMO 支架", "2", "150"), EMPTY_ITEM], parcels: [box({ itemNote: "DEMO 麦克风", more: [thing("DEMO 充电线")] })] };
    saveDraft("k", d);
    expect(loadDraft("k")).toEqual(d);
  });

  it("只有第 2 个包裹填了字也算有内容；加了一块没填的不算", () => {
    expect(draftHasContent({ ...emptyDraft("manual"), parcels: [EMPTY_PARCEL] })).toBe(false);
    expect(draftHasContent({ ...emptyDraft("manual"), parcels: [EMPTY_PARCEL, box({ itemNote: "DEMO 麦克风" })] })).toBe(true);
    expect(draftHasContent({ ...emptyDraft("manual"), parcels: [box({ qty: "3" })] })).toBe(true);
    // 删回只剩一样，第 1 样的价格那一格还在
    expect(draftHasContent({ ...emptyDraft("manual"), manualPrice: "5" })).toBe(true);
    expect(draftHasContent({ ...emptyDraft("manual"), moreItems: [EMPTY_ITEM] })).toBe(false);
    expect(draftHasContent({ ...emptyDraft("manual"), moreItems: [EMPTY_ITEM, thing("DEMO 麦克风")] })).toBe(true);
  });

  it("旧版存的草稿没有这几项；坏的包裹丢掉或补成默认的", () => {
    const put = (v: object) => g.window!.sessionStorage.setItem("wuliu-add-order-draft-v1:old", JSON.stringify(v));
    put({ mode: "manual", itemNote: "DEMO 耳机" });
    expect(loadDraft("old")).toMatchObject({ manualPrice: "", moreItems: [], parcels: [] });
    put({ mode: "manual", itemNote: "x", parcels: [null, 3, { itemNote: "DEMO 麦克风", qty: 2 }] });
    expect(loadDraft("old")!.parcels).toEqual([box({ itemNote: "DEMO 麦克风" })]);
    put({ mode: "manual", itemNote: "x", parcels: "bad" });
    expect(loadDraft("old")!.parcels).toEqual([]);
    put({ mode: "manual", itemNote: "x", parcels: Array.from({ length: 40 }, () => ({ itemNote: "y" })) });
    expect(loadDraft("old")!.parcels).toHaveLength(19);
    put({ mode: "manual", itemNote: "x", moreItems: [null, { itemNote: "DEMO 支架", qty: 3 }], parcels: [{ itemNote: "y", more: "bad" }] });
    expect(loadDraft("old")).toMatchObject({ moreItems: [thing("DEMO 支架")], parcels: [box({ itemNote: "y" })] });
    put({ mode: "manual", itemNote: "x", moreItems: Array.from({ length: 80 }, () => ({ itemNote: "y" })) });
    expect(loadDraft("old")!.moreItems).toHaveLength(49);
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

  it("一个包裹几样物品：每样带着自己的件数和价格", () => {
    const one = box({ trackingNo: "DEMO1", itemNote: "DEMO 录音笔", price: "3,300", more: [thing("DEMO 支架", "2", "150"), thing("DEMO 充电线", "", "")] });
    const r = readParcels([one], "JPY");
    if (!r.ok) throw new Error(r.message);
    expect(r.parcels).toEqual([
      {
        trackingNo: "DEMO1",
        carrier: "",
        items: [
          { name: "DEMO 录音笔", quantity: 1, unitPrice: "3300" },
          { name: "DEMO 支架", quantity: 2, unitPrice: "150" },
          { name: "DEMO 充电线", quantity: 1, unitPrice: null },
        ],
      },
    ]);
  });

  it("只有一个包裹时，写错的不说「第 1 个包裹」", () => {
    const why = (more: ItemDraft[]) => {
      const r = readParcels([box({ itemNote: "DEMO 录音笔", more })]);
      return r.ok ? "过了" : r.message;
    };
    expect(why([thing("")])).toBe("这一单还没写物品名称");
    expect(why([thing("DEMO 支架", "0")])).toBe("这一单里「DEMO 支架」的件数不对，请填 1 到 9999 的整数");
    expect(why([thing("DEMO 支架", "1", "abc")])).toContain("这一单里「DEMO 支架」的价格看不出是多少");
  });

  it("删掉第一样，第二样顶上来；全删光留一行空的", () => {
    const p = box({ itemNote: "DEMO 甲", qty: "2", price: "5", more: [thing("DEMO 乙", "3", "7")] });
    expect(itemsOf({ ...p, ...withItems(itemsOf(p).slice(1)) })).toEqual([thing("DEMO 乙", "3", "7")]);
    expect(itemsOf({ ...p, ...withItems([]) })).toEqual([EMPTY_ITEM]);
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

  it("一个包裹几样物品：几样加起来；没填价的写明是第几样", () => {
    const one = (more: ItemDraft[]) => [box({ itemNote: "DEMO 录音笔", price: "3300", more })];
    expect(parcelsTotal(one([thing("DEMO 支架", "2", "150")]))).toBe(3600);
    expect(totalNote(one([thing("DEMO 支架", "2", "150")]), "", "JPY")?.text).toBe("没填整单实付，会按商品加起来的 ¥3,600 存");
    expect(totalNote(one([thing("DEMO 支架"), thing("DEMO 充电线")]), "5000", "JPY")?.text).toBe("第 2、3 样没填价格，成本先按件数平分整单实付");
    expect(totalNote([...one([thing("DEMO 支架")]), box({ price: "1" })], "", "JPY")?.text).toBe("有 1 样没填价格，加不出整单多少钱");
    expect(totalNote(one([thing("DEMO 支架", "1", "abc")]), "5000", "JPY")).toBeNull();
  });

  it("买了几件的写出这一样一共多少；一件的、看不出的不写", () => {
    expect([itemTotal(thing("甲", "3", "1,000")), itemTotal(thing("甲", "1", "1000")), itemTotal(thing("甲", "3", "")), itemTotal(thing("甲", "x", "5"))]).toEqual([3000, null, null, null]);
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

describe("运费（v3.13.0）", () => {
  const read = (parcels: ParcelDraft[], currency = "JPY") => readParcels(parcels, currency);
  const fees = (r: ReturnType<typeof read>) => (r.ok ? r.parcels.map((p) => p.fee ?? null) : r.message);

  it("每个包裹各填各的；币种没选过就跟整单，写着币种的按写的", () => {
    expect(fees(read([box({ itemNote: "DEMO 录音笔", fee: "1,200" }), box({ itemNote: "DEMO 麦克风", fee: "35.5", feeCurrency: "CNY" }), box({ itemNote: "DEMO 支架", fee: "$8" }), box({ itemNote: "DEMO 充电线" })]))).toEqual([
      { amount: "1200", currency: "JPY" },
      { amount: "35.5", currency: "CNY" },
      { amount: "8", currency: "USD" },
      null,
    ]);
  });

  it("填 0 就是没有运费；看不出的、币种对不上的、没币种的不存", () => {
    expect(fees(read([box({ itemNote: "DEMO 录音笔", fee: "0" })]))).toEqual([null]);
    expect(fees(read([box({ itemNote: "DEMO 录音笔", fee: "包邮" })]))).toBe("这一单的运费看不出是多少，请只写一个大于 0 的数字");
    expect(fees(read([box({ itemNote: "DEMO 录音笔", fee: "$8", feeCurrency: "CNY" })]))).toBe("这一单的运费写的是 USD，选的是 CNY");
    expect(fees(read([box({ itemNote: "DEMO 录音笔" }), box({ itemNote: "DEMO 麦克风", fee: "8" })], ""))).toBe("第 2 个包裹的运费还没选币种");
    // 价格里写了币种的，整单就是它
    expect(fees(read([box({ itemNote: "DEMO 录音笔", price: "$12", fee: "8" })], ""))).toEqual([{ amount: "8", currency: "USD" }]);
  });

  it("草稿留着运费；只填了运费也算有内容；运费不进「商品加起来」那一行", () => {
    const d = { ...emptyDraft("manual"), manualFee: "35", manualFeeCurrency: "CNY", parcels: [box({ fee: "8", feeCurrency: "USD" })] };
    saveDraft("k", d);
    expect(loadDraft("k")).toEqual(d);
    expect(draftHasContent({ ...emptyDraft("manual"), manualFee: "35" })).toBe(true);
    expect(draftHasContent({ ...emptyDraft("manual"), parcels: [box({ fee: "8" })] })).toBe(true);
    expect(totalNote([box({ itemNote: "DEMO 录音笔", price: "100", fee: "8" })], "100", "CNY")).toEqual({ warn: false, text: totalNote([box({ itemNote: "DEMO 录音笔", price: "100" })], "100", "CNY")!.text });
  });
});
