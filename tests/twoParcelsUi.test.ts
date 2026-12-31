/** 一单几个包裹：删除框、「包裹已齐」、费用分给谁，这几句什么时候出、怎么写。数据是编造的。 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { deleteNote, sumFees } from "../shared/domain/deletePreview.ts";
import { FEE_HINT, feeGoesTo, type ParcelsView } from "../shared/domain/parcels.ts";
import { watchPreview, type PreviewState } from "../src/lib/trashApi.ts";
import { fulfillmentAsk, mayAskFulfillment } from "../src/lib/fulfillment.ts";

type P = [id: string, stage: string, items: Record<string, number>];
const view = (items: Record<string, number>, parcels: P[], waiting = parcels.filter(([, s]) => s !== "delivered" && s !== "cancelled").length): ParcelsView => ({
  orderId: "o", rowVersion: 1, amount: null, currency: null, waiting,
  items: Object.entries(items).map(([id, quantity]) => ({ id, name: id, quantity, unitPrice: null, cancelled: false })),
  parcels: parcels.map(([id, stage, put]) => ({ id, stage, trackingNo: id, carrier: null, boxed: false, items: Object.entries(put).map(([itemId, quantity]) => ({ itemId, quantity })) })),
});

describe("删除框里的费用", () => {
  it("同一种同一币种加在一起，押金退回算负的，抵掉的不写", () => {
    expect(sumFees([{ kind: "import_tax", currency: "CNY", amount: "60" }, { kind: "import_tax", currency: "CNY", amount: "12.5" }, { kind: "forwarding_fee", currency: "JPY", amount: "800" }])).toEqual([
      { kind: "import_tax", currency: "CNY", amount: "72.50" },
      { kind: "forwarding_fee", currency: "JPY", amount: "800.00" },
    ]);
    expect(sumFees([{ kind: "deposit_refund", currency: "CNY", amount: "30" }])).toEqual([{ kind: "deposit_refund", currency: "CNY", amount: "-30.00" }]);
  });
  it("没记过就不说；记过的写明多少、会从账单和成本里拿掉", () => {
    expect(deleteNote({ orders: 0, pieces: 0, fees: [] }, 1)).toBe("");
    const fees = sumFees([{ kind: "import_tax", currency: "CNY", amount: "60" }, { kind: "forwarding_fee", currency: "JPY", amount: "1200" }]);
    expect(deleteNote({ orders: 0, pieces: 0, fees }, 1)).toBe("这个包裹记着进口税 60 CNY、转运费 1,200 JPY。订单还在，删掉后这笔钱不在账单和成本里，恢复运单时一起回来。");
    expect(deleteNote({ orders: 1, pieces: 0, fees }, 3)).toMatch(/^其中有的包裹记着/);
  });
});

describe("删除框等费用查回来", () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());
  const info = { orders: 0, pieces: 0, fees: [] };
  const later = (ms: number, bad = false) => new Promise<typeof info>((ok, no) => setTimeout(() => (bad ? no(new Error("断网")) : ok(info)), ms));
  const seen = async (asked: Promise<typeof info>, closeAt?: number) => {
    const got: PreviewState[] = [];
    const close = watchPreview(asked, (v) => got.push(v));
    if (closeAt !== undefined) setTimeout(close, closeAt);
    await vi.advanceTimersByTimeAsync(20_000);
    return got;
  };
  it("很快就回来、断网马上报错：不说在等", async () => {
    expect(await seen(later(100))).toEqual([info]);
    expect(await seen(later(100, true))).toEqual(["error"]);
  });
  it("慢：先说在等，回来了就换上；一直不回，过 4 秒放开按钮；晚到的照样用", async () => {
    expect(await seen(later(2000))).toEqual(["slow", info]);
    expect(await seen(new Promise(() => {}))).toEqual(["slow", "error"]);
    expect(await seen(later(9000))).toEqual(["slow", "error", info]);
  });
  it("框关掉以后什么都不再动", async () => {
    expect(await seen(later(2000), 100)).toEqual([]);
    expect(await seen(later(9000), 1000)).toEqual(["slow"]);
  });
});

describe("「确认履约已齐」什么时候问", () => {
  it("还有包裹在路上、没读到、一个都没签收：不问", () => {
    expect(fulfillmentAsk(undefined)).toBeNull();
    expect(fulfillmentAsk(view({ 耳机: 1, 水壶: 1 }, [["p1", "delivered", { 耳机: 1 }], ["p2", "in_transit", { 水壶: 1 }]]))).toBeNull();
    expect(fulfillmentAsk(view({ 耳机: 1 }, [["p1", "cancelled", {}]]))).toBeNull();
    expect(fulfillmentAsk(view({ 耳机: 1 }, []))).toBeNull();
  });
  it("都到了、有货没选包裹：先请人去选；合箱里并走的、取消的不算在路上", () => {
    expect(fulfillmentAsk(view({ 耳机: 1, 水壶: 2 }, [["p1", "delivered", { 耳机: 1 }], ["p2", "cancelled", {}]]))).toMatchObject({ pick: true, text: expect.stringContaining("还有 2 件没选在哪个包裹") });
    expect(fulfillmentAsk(view({}, [["p1", "at_warehouse", {}], ["p2", "delivered", {}]], 0))).toMatchObject({ pick: false });
  });
  it("只有「部分签收 / 待核实」、还没确认过的单才问", () => {
    const s = { source: "server", serverOrderId: "o", status: "部分签收", orderStatus: "部分签收", fulfillmentConfirmedAt: null } as const;
    expect(mayAskFulfillment(s)).toBe(true);
    expect(mayAskFulfillment({ ...s, orderStatus: "运输中" })).toBe(false);
    expect(mayAskFulfillment({ ...s, fulfillmentConfirmedAt: "2026-12-01T00:00:00Z" })).toBe(false);
  });
});

it("包裹上的费用分给谁：里面的几件、没选包裹的几件、谁也没分到", () => {
  const items = { 耳机: 1, 水壶: 1 };
  expect(feeGoesTo(view(items, [["p1", "delivered", { 耳机: 1 }], ["p2", "in_transit", {}]]), "p1")).toBe("own");
  expect(feeGoesTo(view(items, [["p1", "delivered", { 耳机: 1 }], ["p2", "in_transit", {}]]), "p2")).toBe("loose");
  expect(feeGoesTo(view(items, [["p1", "delivered", { 耳机: 1, 水壶: 1 }], ["p2", "in_transit", {}]]), "p2")).toBe("none");
  expect(feeGoesTo(view({}, [["p1", "delivered", {}]]), "p1")).toBeNull();
});

it("包裹取消了：按这一单剩下的货一起分，不管货选了哪个包裹；整单取消的哪一件都不算", () => {
  const items = { 耳机: 1, 水壶: 1 };
  const gone: P = ["p2", "cancelled", {}];
  expect(feeGoesTo(view(items, [["p1", "delivered", { 耳机: 1, 水壶: 1 }], gone]), "p2")).toBe("rest");
  expect(feeGoesTo(view(items, [["p1", "delivered", { 耳机: 1 }], gone]), "p2")).toBe("rest");
  expect(feeGoesTo(view(items, [["p1", "delivered", { 耳机: 1 }], ["p2", "cancelled", { 水壶: 1 }]]), "p2"), "取消前放在里面的，也等于没选").toBe("rest");
  expect(feeGoesTo({ ...view(items, [gone]), cancelled: true }, "p2")).toBe("off");
  const all = view(items, [["p1", "delivered", {}]]);
  expect(feeGoesTo({ ...all, items: all.items.map((i) => ({ ...i, cancelled: true })) }, "p1"), "商品一样样都取消了").toBe("off");
  // 取消了的包裹里放不进货，不能叫人去选
  expect([FEE_HINT.rest, FEE_HINT.off, FEE_HINT.offOthers].join()).not.toMatch(/选好|没选/);
});

it("和别的单共用的包裹：货在那边就说分给了那边；这一单也有货在里面、或者那边也没选的，照旧", () => {
  const items = { 耳机: 1, 水壶: 1 };
  const shared = (put: Record<string, number>, others: "in" | "share", mine: Record<string, number> = {}): ParcelsView => {
    const v = view(items, [["p1", "in_transit", mine], ["p2", "in_transit", put]]);
    return { ...v, parcels: v.parcels.map((p) => (p.id === "p2" ? { ...p, others } : p)) };
  };
  expect(feeGoesTo(shared({}, "in"), "p2")).toBe("others");
  expect(feeGoesTo(shared({ 耳机: 1 }, "in"), "p2")).toBe("own");
  expect(feeGoesTo(shared({}, "share"), "p2"), "两张都没选：一起分").toBe("loose");
  expect(feeGoesTo(shared({}, "share", items), "p2"), "这一张都选好了别的，只剩那边分").toBe("others");
  expect(feeGoesTo({ ...shared({}, "in"), cancelled: true }, "p2")).toBe("offOthers");
  expect(FEE_HINT.others).toContain("都分给了别的单的货");
});
