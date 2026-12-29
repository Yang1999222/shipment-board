/** 「包裹和商品」编辑框：实付跟着单价走、挪包裹、只存改了的。数据是编造的。 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { overShares, type ParcelsView } from "../shared/domain/parcels.ts";
import { trySave } from "../src/lib/parcelsApi.ts";
import { addItem, addParcel, amountGap, bodyOf, canPick, dropItem, dropParcel, formOf, moveAll, placed, pricesMixed, rebase, setCarrier, setCount, setNumber, setPrice, setQuantity, shown, stayingText, takeMailed, takeTotal, type ParcelsForm } from "../src/lib/parcelsForm.ts";

const view = (over: Partial<ParcelsView> = {}): ParcelsView => ({
  orderId: "o",
  rowVersion: 7,
  waiting: 1,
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

  it("「照信分好」：看板里有的照信放，没有的加一个（算已经发了）；信里没写的还没选；没核对完就取消，什么都没动", () => {
    const v = view({ mailed: [{ packageId: "p1", day: "2026-12-20", items: [{ itemId: "a", quantity: 1 }] }, { packageId: null, day: "2026-12-22", items: [{ itemId: "b", quantity: 1 }] }] });
    const f = takeMailed(v, formOf(v), () => "new-1");
    expect(f.put).toEqual({ a: { p1: 1 }, b: { "new-1": 1 } });
    expect(placed(f, "b")).toBe(1);
    expect(bodyOf(v, f)).toEqual({
      ok: true,
      changed: true,
      body: { expectedVersion: 7, parcels: [{ id: "p1", items: [{ itemId: "a", quantity: 1 }] }, { trackingNo: "", carrier: "", shipped: true, items: [{ itemId: "b", quantity: 1 }] }] },
    });
    // 单号对调、挪回来都照常能改
    expect(bodyOf(v, setNumber(f, "new-1", "demo 22"))).toMatchObject({ ok: true, body: { parcels: [{ id: "p1" }, { trackingNo: "DEMO22", shipped: true }] } });
    expect(bodyOf(v, dropParcel(v, f, "new-1"))).toMatchObject({ ok: true, body: { parcels: [{ id: "p1", items: [{ itemId: "a", quantity: 1 }, { itemId: "b", quantity: 1 }] }] } });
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
    expect(bodyOf(v, dropParcel(v, f, "new-1"))).toMatchObject({ ok: true, changed: false });
  });

  it("三个包裹：多了从最多的那个里拿，少了写没定，不猜", () => {
    const v = view();
    const f = { ...addParcel(v, addParcel(v, formOf(v), "x"), "y"), put: { b: { p1: 2 } } };
    const g = setCount(v, f, "b", "x", 1);
    expect(g.put.b).toEqual({ p1: 1, x: 1 });
    expect(placed(setCount(v, g, "b", "x", 0), "b")).toBe(1);
  });

  it("改件数、补一样商品：在哪个包裹跟着算，实付不自己变，只写差多少", () => {
    const v = view();
    let f = setQuantity(formOf(v), "a", "2");
    expect(f.put.a).toEqual({ p1: 2 });
    expect(f.amount).toBe("400");
    expect(amountGap(shown(v, f), f)).toBe(-300);
    f = addItem(addParcel(shown(v, f), f, "box-2"), "new-9");
    expect(f.put["new-9"]).toEqual({ "box-2": 1 });
    f = { ...f, extra: [{ key: "new-9", name: "DEMO 三脚架" }] };
    f = setPrice(shown(v, f), f, "new-9", "100");
    expect(f.amount).toBe("800");
    const b = bodyOf(v, f);
    expect(b).toMatchObject({ ok: true, changed: true, body: { counts: [{ itemId: "a", quantity: 2 }], newItems: [{ key: "new-9", name: "DEMO 三脚架", quantity: 1, unitPrice: "100" }], amount: "800" } });
    expect(b.ok && b.body.parcels[1]!.items).toEqual([{ itemId: "new-9", quantity: 1 }]);
    // 名字和已有的一样、没写名字、件数不对：说清楚
    expect(bodyOf(v, { ...f, extra: [{ key: "new-9", name: "demo 杯子" }] })).toMatchObject({ ok: false, message: expect.stringContaining("已经有了") });
    expect(bodyOf(v, { ...f, extra: [{ key: "new-9", name: " " }] })).toMatchObject({ ok: false, message: expect.stringContaining("还没写名字") });
    expect(bodyOf(v, setQuantity(f, "a", "0"))).toMatchObject({ ok: false, message: expect.stringContaining("件数不对") });
    expect(bodyOf(v, dropItem(v, setQuantity(formOf(v), "a", "1"), "new-9"))).toMatchObject({ ok: true, changed: false });
  });

  it("两个包裹时件数改少：从多的那个里减", () => {
    const v = view();
    const f = setCount(v, addParcel(v, formOf(v), "x"), "b", "x", 1);
    expect(setQuantity(f, "b", "3").put.b).toEqual({ p1: 1, x: 1 });
    expect(setQuantity(f, "a", "4").put.a).toEqual({ p1: 4 });
    expect(setQuantity({ ...f, put: { ...f.put, b: { p1: 3, x: 1 } } }, "b", "2").put.b).toEqual({ p1: 1, x: 1 });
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
    // 写了看不出的（0、乱写），priceText 给的是 undefined
    expect(pricesMixed([{ cancelled: false, price: "1" }, { cancelled: false, price: undefined }])).toBe(true);
  });
});

/** 两个包裹：录音笔在第 1 个，两个杯子在第 2 个 */
const two = (over: Partial<ParcelsView> = {}): ParcelsView => view({
  parcels: [
    { id: "p1", trackingNo: "DEMO1", carrier: "ECMS", stage: "in_transit", boxed: false, items: [{ itemId: "a", quantity: 1 }] },
    { id: "p2", trackingNo: null, carrier: null, stage: "pending_ship", boxed: false, items: [{ itemId: "b", quantity: 2 }] },
  ],
  ...over,
});

describe("承运商跟着单号认", () => {
  it("一个字一个字打，中间认错了的，打完认不出就回到原来的", () => {
    let f = formOf(view());
    for (const t of ["1", "1Z", "1Z999AA10123456784", "1Z999AA10123456784X"]) f = setNumber(f, "p1", t);
    expect(f.parcels[0]!.carrier).toBe("ECMS");
  });
  it("这次自己写了承运商的，再改单号也不换；清空了又跟着认", () => {
    let f = setCarrier(formOf(view()), "p1", "DEMO 专线");
    f = setNumber(f, "p1", "1Z999AA10123456784");
    expect(f.parcels[0]!.carrier).toBe("DEMO 专线");
    f = setNumber(setCarrier(f, "p1", ""), "p1", "1Z999AA10123456785");
    expect(f.parcels[0]!.carrier).toBe("UPS");
  });
});

describe("「不加了」和取消了的包裹", () => {
  it("挪进新包裹的东西，不加了就回到原来那个，不是都进第 1 个", () => {
    const v = two();
    let f = addParcel(v, formOf(v), "n");
    f = moveAll(v, f, "a", "n");
    f = setCount(v, setCount(v, f, "b", "p2", 1), "b", "n", 1);
    expect(bodyOf(v, dropParcel(v, f, "n"))).toMatchObject({ ok: true, changed: false });
  });
  it("本来没定的，不加了还是没定", () => {
    const v = two({ parcels: two().parcels.map((p) => ({ ...p, items: [] })) });
    const f = moveAll(v, addParcel(v, formOf(v), "n"), "a", "n");
    expect(dropParcel(v, f, "n").put.a).toEqual({});
  });
  it("前面的都取消了，重新加一个：东西都在新的里面", () => {
    const v = view({ parcels: [{ ...view().parcels[0]!, stage: "cancelled" }] });
    const f = addParcel(v, formOf(v), "n");
    expect(f.parcels.map((p) => p.off)).toEqual([true, false]);
    expect(f.put).toEqual({ a: { n: 1 }, b: { n: 2 } });
  });
});

describe("分到包裹里的比买的多", () => {
  const over = (parcels: ParcelsView["parcels"], quantity: number) => two({ parcels, items: [{ id: "b", name: "DEMO 杯子", quantity, unitPrice: null, cancelled: false }] });
  const box = (id: string, quantity: number) => ({ ...two().parcels[0]!, id, trackingNo: id, items: [{ itemId: "b", quantity }] });
  it("几个包裹：说多了几件，改好才能存", () => {
    const v = over([box("p1", 2), box("p2", 1)], 2);
    expect(overShares(v.items, v.parcels)).toEqual([{ itemId: "b", quantity: 1 }]);
    const f = formOf(v);
    expect([v.items[0]!.quantity - placed(f, "b"), bodyOf(v, f)]).toEqual([-1, { ok: false, message: expect.stringContaining("一共 2 件，分到包裹里的有 3 件") }]);
    expect(bodyOf(v, setCount(v, f, "b", "p1", 1))).toMatchObject({ ok: true, changed: true });
  });
  it("只有 1 件的：选哪个包裹就只在哪个", () => {
    const v = over([box("p1", 1), box("p2", 1)], 1);
    expect(bodyOf(v, moveAll(v, formOf(v), "b", "p1"))).toMatchObject({ ok: true, changed: true, body: { parcels: [{ items: [{ itemId: "b", quantity: 1 }] }, { items: [] }] } });
  });
  it("只有一个包裹，页面上没地方改：打开就照买的件数，点保存能存好", () => {
    const v = over([box("p1", 3)], 2);
    expect(bodyOf(v, formOf(v))).toMatchObject({ ok: true, changed: true, body: { parcels: [{ items: [{ itemId: "b", quantity: 2 }] }] } });
  });
  it("取消了的不算", () => {
    const v = over([box("p1", 3)], 2);
    expect(overShares(v.items.map((i) => ({ ...i, cancelled: true })), v.parcels)).toEqual([]);
  });
});

describe("币种", () => {
  it("写着「$12」：和这一单不一样的不让存；没币种的跟着记上", () => {
    const v = view();
    expect(bodyOf(v, setPrice(v, formOf(v), "a", "$12"))).toMatchObject({ ok: false, message: expect.stringMatching(/USD.*CNY/) });
    const none = view({ currency: null });
    expect(bodyOf(none, setPrice(none, formOf(none), "a", "$12"))).toMatchObject({ ok: true, body: { currency: "USD", prices: [{ itemId: "a", unitPrice: "12" }] } });
  });
});

describe("没存上以后", () => {
  const edited = (v: ParcelsView): ParcelsForm => {
    let f = addParcel(v, formOf(v), "n");
    f = setCount(v, setCount(v, f, "b", "p2", 1), "b", "n", 1);
    return setPrice(v, f, "a", "310");
  };
  it("别处改了别的：没动过的换成新的，填的都留着", () => {
    const v = two();
    const f = setNumber(edited(v), "n", "DEMO 33");
    const now = two({ rowVersion: 8, items: two().items.map((i) => (i.id === "b" ? { ...i, unitPrice: "55.0000" } : i)), parcels: [{ ...two().parcels[0]!, trackingNo: "DEMO1NEW" }, two().parcels[1]!] });
    const r = rebase(v, f, now);
    expect(r.saved).toBe(false);
    expect(r.form.prices).toEqual({ a: "310", b: "55" });
    expect(r.form.parcels.map((p) => p.trackingNo)).toEqual(["DEMO1NEW", "", "DEMO 33"]);
    expect(r.form.put.b).toEqual({ p2: 1, n: 1 });
    expect(bodyOf(now, r.form)).toMatchObject({ ok: true, changed: true, body: { expectedVersion: 8 } });
  });
  it("别处删了一个包裹、少了一样商品：跟着没有，别的照样能存", () => {
    const v = two();
    const now = two({ rowVersion: 8, items: [two().items[0]!], parcels: [two().parcels[0]!] });
    const r = rebase(v, setNumber(edited(v), "p2", "DEMO9"), now);
    expect(r.form.parcels.map((p) => p.key)).toEqual(["p1", "n"]);
    expect(bodyOf(now, r.form)).toMatchObject({ ok: true, body: { prices: [{ itemId: "a", unitPrice: "310" }] } });
  });
  /** 服务端存好 `edited` 以后的样子；新包裹编号是 p3 */
  const stored = (trackingNo: string | null): ParcelsView => {
    const v = two({ rowVersion: 9, amount: "410.0000", items: two().items.map((i) => (i.id === "a" ? { ...i, unitPrice: "310.0000" } : i)) });
    return { ...v, parcels: [v.parcels[0]!, { ...v.parcels[1]!, items: [{ itemId: "b", quantity: 1 }] }, { ...v.parcels[1]!, id: "p3", trackingNo, carrier: trackingNo && "UPS", items: [{ itemId: "b", quantity: 1 }] }] };
  };
  it.each([["DEMO33"], [null]])("其实存进去了（新包裹的单号 %s）：认得出来，不会再加一个", (no) => {
    const v = two();
    const f = no ? setNumber(edited(v), "n", no) : edited(v);
    expect(rebase(v, f, stored(no))).toMatchObject({ saved: true, form: { parcels: [{ key: "p1" }, { key: "p2" }, { key: "p3" }] } });
  });

  afterEach(() => void vi.unstubAllGlobals());
  /** 依次怎么回应；null = 断网 */
  const net = (...replies: ([number, object] | null)[]) => {
    const fetched = vi.fn(async (_url: string, _init?: RequestInit) => {
      const r = replies.shift();
      if (!r) throw new TypeError("Failed to fetch");
      return new Response(JSON.stringify(r[1]), { status: r[0] });
    });
    vi.stubGlobal("fetch", fetched);
    return fetched;
  };
  const save = async (v: ParcelsView, f: ParcelsForm) => {
    const b = bodyOf(v, f);
    if (!b.ok) throw new Error(b.message);
    return trySave(v, f, b.body);
  };
  it("存的时候断了、其实存进去了：算存好了", async () => {
    const v = two();
    net(null, [200, { ok: true, view: stored(null) }]);
    expect(await save(v, edited(v))).toMatchObject({ done: { view: { rowVersion: 9 } } });
  });
  it("一直连不上：填的还在，说清楚；连上再存一次还是同一份", async () => {
    const v = two();
    const f = edited(v);
    net(null, null);
    expect(await save(v, f)).toEqual({ text: expect.stringContaining("填的都还在"), view: v, form: f });
  });
  it("服务端出错、没存进去：说原因，填的还在", async () => {
    const v = two();
    net([500, { ok: false, message: "服务端内部错误" }], [200, { ok: true, view: v }]);
    const r = await save(v, edited(v));
    expect(r).toMatchObject({ text: expect.stringMatching(/没存上：服务端内部错误.*还在/), form: { prices: { a: "310" }, parcels: [{}, {}, { key: "n" }] } });
  });
  it("别处改过：换成新的一份再存；服务端说不对的，不重新读", async () => {
    const v = two();
    net([409, { ok: false, message: "刚改过" }], [200, { ok: true, view: { ...v, rowVersion: 8 } }]);
    expect(await save(v, edited(v))).toMatchObject({ text: expect.stringContaining("你改的还留着"), view: { rowVersion: 8 } });
    // 删包裹这些不改订单版本号：服务端说改过就是改过
    net([409, { ok: false, message: "刚改过" }], [200, { ok: true, view: { ...v, stamp: "new" } }]);
    expect(await save({ ...v, stamp: "old" }, edited(v))).toMatchObject({ text: expect.stringContaining("别处改过"), view: { stamp: "new" } });
    const asked = net([400, { ok: false, message: "第 1 个包裹的单号太长" }]);
    expect(await save(v, edited(v))).toMatchObject({ text: "第 1 个包裹的单号太长" });
    expect(asked).toHaveBeenCalledTimes(1);
  });
});

describe("件数一个字一个字打", () => {
  const split = (): [ParcelsView, ParcelsForm] => {
    const v = two({ parcels: [{ ...two().parcels[0]!, items: [{ itemId: "a", quantity: 1 }, { itemId: "b", quantity: 1 }] }, { ...two().parcels[1]!, items: [{ itemId: "b", quantity: 1 }] }] });
    return [v, formOf(v)];
  };
  const type = (f: ParcelsForm, id: string, ...texts: string[]) => texts.reduce((x, t) => setQuantity(x, id, t), f);
  it("删空了再打、打到一半是小的数：在哪个包裹还照原来的算", () => {
    const [v, f] = split();
    expect(type(f, "b", "", "3").put.b).toEqual({ p1: 1, p2: 1 });
    expect(type(f, "b", "1", "12").put.b).toEqual({ p1: 1, p2: 1 });
    expect(type(f, "b", "", "2")).toMatchObject({ put: f.put, counts: f.counts });
    expect(type(f, "a", "", "4").put.a).toEqual({ p1: 4 });
    expect(bodyOf(v, type(f, "a", "", "1"))).toMatchObject({ ok: true, changed: false });
    // 中间自己挪过的，照挪过的算
    const g = moveAll(v, type(f, "a", ""), "a", "p2");
    expect(type(g, "a", "2").put.a).toEqual({ p2: 2 });
  });
  it("别的包裹删掉了、有一件没选在哪：加件数不往剩下的包裹里放，减到够了才没有没选的", () => {
    const v = view({ parcels: [{ ...view().parcels[0]!, items: [{ itemId: "a", quantity: 1 }, { itemId: "b", quantity: 1 }] }] });
    expect(type(formOf(v), "b", "", "3").put.b).toEqual({ p1: 1 });
    expect(type(formOf(v), "b", "1").put.b).toEqual({ p1: 1 });
    expect(type(formOf(v), "a", "2").put.a).toEqual({ p1: 2 });
  });
  it("取消了的包裹不参加：件数加减、改一边另一边跟着，都不往里放", () => {
    const v = two({ parcels: [{ ...two().parcels[0]!, items: [{ itemId: "b", quantity: 2 }] }, { ...two().parcels[1]!, stage: "cancelled", items: [{ itemId: "b", quantity: 1 }] }] });
    const f = formOf(v);
    expect(placed(f, "b")).toBe(2);
    expect(setQuantity(f, "b", "4").put.b).toEqual({ p1: 4, p2: 1 });
    expect(setCount(v, f, "b", "p1", 1).put.b).toEqual({ p1: 1, p2: 1 });
    expect(addItem(f, "n").put.n).toEqual({ p1: 1 });
    expect(bodyOf(v, setPrice(v, f, "b", "60"))).toMatchObject({ ok: true, changed: true });
  });
});

describe("补商品又不加了、没存上", () => {
  it("实付跟着新商品加上去的，不加了就退回来；本来空着的还是空着", () => {
    const v = two();
    const add = (f: ParcelsForm) => {
      const g = { ...addItem(f, "n"), extra: [{ key: "n", name: "DEMO 三脚架" }] };
      return setPrice(shown(v, g), g, "n", "100");
    };
    expect(add(formOf(v)).amount).toBe("500");
    expect(bodyOf(v, dropItem(v, add(formOf(v)), "n"))).toMatchObject({ ok: true, changed: false });
    const none = two({ amount: null });
    expect(dropItem(none, add(formOf(none)), "n")).toMatchObject({ amount: "", follow: true });
    // 别的价格也改过的：剩下的加起来
    expect(dropItem(v, setPrice(v, add(formOf(v)), "a", "310"), "n").amount).toBe("410");
    // 人单独写的实付不动
    expect(dropItem(v, { ...add(formOf(v)), amount: "480", follow: false }, "n").amount).toBe("480");
  });

  const added = (v: ParcelsView): ParcelsForm => {
    let f = addItem(setQuantity(formOf(v), "a", "2"), "n");
    f = { ...f, extra: [{ key: "n", name: "DEMO 三脚架" }] };
    return moveAll(shown(v, f), setPrice(shown(v, f), f, "n", "100"), "n", "p1");
  };
  it("别处改过：件数、补的商品、放在哪个包裹都还在", () => {
    const v = two();
    const now = two({ rowVersion: 8, items: two().items.map((i) => (i.id === "b" ? { ...i, quantity: 3 } : i)) });
    const r = rebase(v, added(v), now);
    expect(r).toMatchObject({ saved: false, form: { counts: { a: "2", b: "3", n: "1" }, extra: [{ key: "n", name: "DEMO 三脚架" }], prices: { n: "100" }, put: { a: { p1: 2 }, n: { p1: 1 } } } });
    expect(bodyOf(now, r.form)).toMatchObject({ ok: true, changed: true, body: { counts: [{ itemId: "a", quantity: 2 }], newItems: [{ name: "DEMO 三脚架" }] } });
  });
  it("其实存进去了：认得出补的那样，不会再加一份", () => {
    const v = two();
    const f = added(v);
    const now = two({ rowVersion: 8, amount: f.amount, items: [{ ...two().items[0]!, quantity: 2 }, two().items[1]!, { id: "c", name: "DEMO 三脚架", quantity: 1, unitPrice: "100.0000", cancelled: false }], parcels: [{ ...two().parcels[0]!, items: [{ itemId: "a", quantity: 2 }, { itemId: "c", quantity: 1 }] }, two().parcels[1]!] });
    expect(rebase(v, f, now)).toMatchObject({ saved: true, form: { extra: [] } });
    // 别人也补了同一样、件数不一样：变成改它的件数
    const other = { ...now, items: now.items.map((i) => (i.id === "c" ? { ...i, quantity: 2 } : i)) };
    expect(rebase(v, f, other)).toMatchObject({ saved: false, form: { extra: [], counts: { c: "1" } } });
  });
});

describe("只剩一个包裹、还有货没选在哪", () => {
  /** 杯子原来在的包裹删掉了：录音笔在 p1，2 个杯子不知道在哪 */
  const one = (over: Partial<ParcelsView> = {}) => view({ parcels: [{ ...view().parcels[0]!, items: [{ itemId: "a", quantity: 1 }] }], ...over });

  it("能选在哪；都在里面的、第一次加包裹的、只有取消了的包裹的，不用选", () => {
    const pick = (v: ParcelsView, f = formOf(v)) => canPick(v, f);
    expect(pick(one())).toBe(true);
    expect(pick(view())).toBe(false);
    const none = view({ parcels: [] });
    expect(pick(none)).toBe(false);
    const first = addParcel(none, formOf(none), "new-1");
    expect(first.put).toEqual({ a: { "new-1": 1 }, b: { "new-1": 2 } });
    expect(pick(none, first)).toBe(false);
    const off = one({ parcels: [{ ...one().parcels[0]!, stage: "cancelled" }] });
    expect(pick(off)).toBe(false);
    expect(pick(off, addParcel(off, formOf(off), "new-1"))).toBe(true);
  });

  it("只改价格：带上去的分法和打开时一样；选进去、补一样、改件数，各算各的", () => {
    const v = one();
    const f = formOf(v);
    expect(bodyOf(v, f)).toMatchObject({ ok: true, changed: false });
    expect(bodyOf(v, setPrice(v, f, "a", "310"))).toMatchObject({ body: { parcels: [{ id: "p1", items: [{ itemId: "a", quantity: 1 }] }] } });
    expect(setCount(v, f, "b", "p1", 1).put.b).toEqual({ p1: 1 });
    // 补的那样放进剩下的包裹，没选的还是没选
    expect(addItem(f, "n").put).toMatchObject({ n: { p1: 1 } });
    expect(placed(addItem(f, "n"), "b")).toBe(0);
    expect(setQuantity(f, "b", "5").put.b).toEqual({});
    expect(setQuantity(f, "a", "3").put.a).toEqual({ p1: 3 });
  });

  const place = (f: ParcelsForm, id: string, put: Record<string, number>): ParcelsForm => ({ ...f, put: { ...f.put, [id]: put } });
  it("上架、卖出的改成没选包裹：保存之前就说会留在哪；挪去别的包裹、没动过的不说", () => {
    const v = view({ parcels: [{ ...view().parcels[0]!, held: [{ itemId: "a", quantity: 1, why: "listed" }, { itemId: "b", quantity: 1, why: "sold" }] }, { ...one().parcels[0]!, id: "p2", trackingNo: "DEMO2", items: [] }] });
    const f = formOf(v);
    const say = (form: typeof f, id: string) => stayingText(v, form, id);
    expect([say(f, "a"), say(f, "b")]).toEqual(["", ""]);
    expect(say(moveAll(v, f, "a", ""), "a")).toBe("有 1 件已经上架，存了也还留在包裹 1。要挪走就直接选另一个包裹。");
    expect(say(moveAll(v, f, "a", "p2"), "a")).toBe("");
    // 两件里拿出一件：先拿没卖的
    expect(say(place(f, "b", { p1: 1 }), "b")).toBe("");
    expect(say(place(f, "b", {}), "b")).toContain("有 1 件已经卖出，存了也还留在包裹 1");
    expect(say(place(f, "b", { p2: 1 }), "b")).toBe("");
  });

  it("别处改过：选进去的、改的件数、补的商品都留着", () => {
    const v = one();
    let f = setQuantity(formOf(v), "b", "3");
    f = setCount(shown(v, f), f, "b", "p1", 2);
    f = { ...addItem(f, "n"), extra: [{ key: "n", name: "DEMO 三脚架" }] };
    const now = one({ rowVersion: 8, items: one().items.map((i) => (i.id === "a" ? { ...i, unitPrice: "320.0000" } : i)) });
    const r = rebase(v, f, now);
    expect(r).toMatchObject({ saved: false, form: { prices: { a: "320" }, counts: { b: "3" }, put: { a: { p1: 1 }, b: { p1: 2 }, n: { p1: 1 } }, extra: [{ key: "n" }] } });
    expect(canPick(now, r.form)).toBe(true);
    // 其实存进去了
    const saved = one({ rowVersion: 8, amount: f.amount, items: [one().items[0]!, { ...one().items[1]!, quantity: 3 }, { id: "c", name: "DEMO 三脚架", quantity: 1, unitPrice: null, cancelled: false }], parcels: [{ ...one().parcels[0]!, items: [{ itemId: "a", quantity: 1 }, { itemId: "b", quantity: 2 }, { itemId: "c", quantity: 1 }] }] });
    expect(rebase(v, f, saved).saved).toBe(true);
  });

  it("填着的时候，别处把另一个包裹删了：填的件数、价格都在，那几件变成没选，能选进剩下的", () => {
    const v = view({ parcels: [one().parcels[0]!, { ...one().parcels[0]!, id: "p2", trackingNo: "DEMO2", items: [{ itemId: "b", quantity: 2 }] }] });
    const f = setPrice(v, setQuantity(formOf(v), "b", "3"), "b", "60");
    expect(f.put.b).toEqual({ p2: 3 });
    const now = one({ rowVersion: 8 });
    const r = rebase(v, f, now);
    expect(r.form).toMatchObject({ counts: { b: "3" }, prices: { b: "60" }, put: { a: { p1: 1 }, b: {} } });
    expect(canPick(now, r.form)).toBe(true);
    expect(bodyOf(now, setCount(shown(now, r.form), r.form, "b", "p1", 3))).toMatchObject({ ok: true, body: { counts: [{ itemId: "b", quantity: 3 }], parcels: [{ id: "p1", items: [{ itemId: "a", quantity: 1 }, { itemId: "b", quantity: 3 }] }] } });
  });
});
