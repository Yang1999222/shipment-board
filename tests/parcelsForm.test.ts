/** 「包裹和商品」编辑框：实付跟着单价走、挪包裹、只存改了的。数据是编造的。 */
import { describe, expect, it } from "vitest";
import type { ParcelsView } from "../shared/domain/parcels.ts";
import { addParcel, amountGap, bodyOf, dropParcel, formOf, moveAll, placed, pricesMixed, setCount, setNumber, setPrice, takeTotal } from "../src/lib/parcelsForm.ts";

const view = (over: Partial<ParcelsView> = {}): ParcelsView => ({
  orderId: "o",
  rowVersion: 7,
  amount: "400.0000",
  currency: "CNY",
  items: [
    { id: "a", name: "DEMO 录音笔", quantity: 1, unitPrice: "300.0000", cancelled: false },
    { id: "b", name: "DEMO 杯子", quantity: 2, unitPrice: "50.0000", cancelled: false },
  ],
  parcels: [{ id: "p1", trackingNo: "DEMO1", carrier: "ECMS", stage: "in_transit", boxed: false, items: [{ itemId: "a", quantity: 1 }, { itemId: "b", quantity: 2 }] }],
  ...over,
});

describe("包裹和商品的编辑框", () => {
  it("实付本来等于加起来的数：改单价时跟着走；人改过实付就不动它", () => {
    const v = view();
    const f = formOf(v);
    expect(f).toMatchObject({ amount: "400", follow: true, prices: { a: "300", b: "50" } });
    expect(setPrice(v, f, "b", "60").amount).toBe("420");
    const typed = { ...f, amount: "450", follow: false };
    expect(setPrice(v, typed, "b", "60").amount).toBe("450");
    expect(amountGap(v, typed)).toBe(50);
    expect(takeTotal(v, typed)).toMatchObject({ amount: "400", follow: true });
    // 有一样没填：不乱算
    expect(setPrice(v, f, "b", "").amount).toBe("400");
    // 本来就有差额（运费、税）的，不跟
    expect(formOf(view({ amount: "430" })).follow).toBe(false);
    expect(formOf(view({ amount: null })).follow).toBe(true);
  });

  it("没改：不用存", () => {
    const v = view();
    expect(bodyOf(v, formOf(v))).toMatchObject({ ok: true, changed: false });
  });

  it("加第二个包裹、挪一样、拆件数：只带改了的", () => {
    const v = view();
    let f = addParcel(v, formOf(v), "new-1");
    f = moveAll(v, f, "a", "new-1");
    // 改一边，另一边跟着
    f = setCount(v, f, "b", "new-1", 1);
    expect(f.put.b).toEqual({ p1: 1, "new-1": 1 });
    f = setNumber(f, "new-1", "demo 22");
    expect(placed(f, "b")).toBe(2);
    expect(bodyOf(v, f)).toEqual({
      ok: true,
      changed: true,
      body: { expectedVersion: 7, parcels: [{ id: "p1", items: [{ itemId: "b", quantity: 1 }] }, { trackingNo: "DEMO22", carrier: "", items: [{ itemId: "a", quantity: 1 }, { itemId: "b", quantity: 1 }] }] },
    });
    expect(setCount(v, f, "b", "new-1", 9).put.b).toEqual({ p1: 0, "new-1": 2 });
    expect(bodyOf(v, { ...f, put: { ...f.put, b: { p1: 2, "new-1": 1 } } })).toMatchObject({ ok: false, message: expect.stringContaining("一共 2 件") });
    // 不加了：东西回到第一个包裹
    expect(bodyOf(v, dropParcel(f, "new-1"))).toMatchObject({ ok: true, changed: false });
  });

  it("三个包裹：多了从最多的那个里拿，少了写没定，不猜", () => {
    const v = view();
    const f = { ...addParcel(v, addParcel(v, formOf(v), "x"), "y"), put: { b: { p1: 2 } } };
    const g = setCount(v, f, "b", "x", 1);
    expect(g.put.b).toEqual({ p1: 1, x: 1 });
    expect(placed(setCount(v, g, "b", "x", 0), "b")).toBe(1);
  });

  it("还没有包裹的单：加的第一个装着全部；取消了的不算", () => {
    const v = view({ parcels: [], items: [...view().items, { id: "c", name: "DEMO 退掉的", quantity: 1, unitPrice: null, cancelled: true }] });
    const f = addParcel(v, formOf(v), "new-1");
    expect(f.put).toEqual({ a: { "new-1": 1 }, b: { "new-1": 2 } });
  });

  it("改单号：承运商跟着单号认，认不出留着原来的", () => {
    const f = formOf(view());
    expect(setNumber(f, "p1", "1Z999AA10123456784").parcels[0]!.carrier).toBe("UPS");
    expect(setNumber(f, "p1", "??").parcels[0]!.carrier).toBe("ECMS");
  });

  it("有的填了价、有的没填才提醒平均分", () => {
    expect(pricesMixed([{ cancelled: false, price: "1" }, { cancelled: false, price: "" }])).toBe(true);
    expect(pricesMixed([{ cancelled: false, price: null }, { cancelled: false, price: null }])).toBe(false);
    expect(pricesMixed([{ cancelled: false, price: "1" }, { cancelled: true, price: null }])).toBe(false);
  });
});
