/** 「分别卖出」窗口的逻辑：合成行、读填的数、草稿。数据全是编造的。 */
import { describe, expect, it } from "vitest";
import type { StockUnitView } from "../../shared/contracts/stock.ts";
import { groupForSale, readFee, readPrice, readSellLine, type SellRowDraft } from "../../shared/domain/batchSell.ts";
import { dropSold, readSellDrafts, setSellRow, setSellShared } from "../../src/lib/sellDrafts.ts";

const unit = (id: string, orderId: string, name: string, seq: number, cost: string | null, place = "inhand") => ({ id, orderId, name, seq, place, cost: { total: cost } }) as unknown as StockUnitView;
const opts = { shipped: true, feeRate: "1", allByDefault: true };
const draft = (d: Partial<SellRowDraft>): SellRowDraft => ({ price: "", fee: "", ship: "", ...d });

describe("合成行", () => {
  it("同一单同款一行，在手的排前面；别的单同名不合", () => {
    const g = groupForSale([unit("1", "o1", "DEMO  杯子", 1, "10", "transit"), unit("2", "o1", "demo 杯子", 2, "10"), unit("3", "o2", "DEMO 杯子", 1, "10"), unit("4", "o1", "DEMO 刀片", 1, "10")]);
    expect(g.map((x) => x.units.map((u) => u.id))).toEqual([["2", "1"], ["3"], ["4"]]);
  });
});

describe("读金额", () => {
  it("逗号小数不会变成一百倍；0 只有费用能填", () => {
    expect(["80", "1,234.5", "49,99", "¥12", "１２"].map(readPrice)).toEqual([8000, 123450, 4999, 1200, 1200]);
    expect(["", "0", "-5", "abc", "1.234", "9999999999"].map(readPrice)).toEqual([null, null, null, null, null, null]);
    expect(["", "0", "0.00", "8", "x", "-1"].map(readFee)).toEqual([null, 0, 0, 800, undefined, undefined]);
  });
});

describe("一行怎么算", () => {
  const g = groupForSale([unit("1", "o", "A", 1, "50"), unit("2", "o", "A", 2, "50"), unit("3", "o", "A", 3, null)])[0]!;
  it("没填卖价不保存", () => {
    expect(readSellLine(g, undefined, opts).kind).toBe("blank");
    expect(readSellLine(g, draft({ count: "2", fee: "1" }), opts).kind).toBe("blank");
  });
  it("件数、手续费、运费都按每件算；没成本的不进利润", () => {
    expect(readSellLine(g, draft({ price: "80", ship: "8" }), opts)).toMatchObject({ kind: "ok", price: 8000, fee: 80, feeTyped: false, ship: 800, costed: 2, profit: 2 * (8000 - 5000 - 80 - 800) });
    expect(readSellLine(g, draft({ price: "80", count: "1", fee: "0" }), opts)).toMatchObject({ units: [{ id: "1" }], fee: 0, feeTyped: true, profit: 3000 });
  });
  it("没发货时留着的运费不算", () => {
    expect(readSellLine(g, draft({ price: "80", count: "1", ship: "abc" }), { ...opts, shipped: false })).toMatchObject({ kind: "ok", ship: 0 });
  });
  it("补记时几件的要自己填件数；填错了说是哪一格", () => {
    const back = { ...opts, allByDefault: false };
    expect(readSellLine(g, draft({ price: "80" }), back)).toMatchObject({ kind: "bad", field: "count" });
    for (const count of ["0", "4", "1.5", ""]) expect(readSellLine(g, draft({ price: "80", count }), opts), count).toMatchObject({ kind: "bad", field: "count" });
    expect(readSellLine(g, draft({ price: "x" }), opts)).toMatchObject({ field: "price" });
    expect(readSellLine(g, draft({ price: "80", fee: "x" }), opts)).toMatchObject({ field: "fee" });
    expect(readSellLine(g, draft({ price: "80", ship: "x" }), opts)).toMatchObject({ field: "ship" });
  });
});

describe("填到一半的内容", () => {
  it("记得住；存好的行去掉，日期回到默认，另一个入口的不动", () => {
    setSellRow("k1", { price: "80" });
    setSellRow("k1", { ship: "8" });
    setSellRow("k2", { price: "9" });
    setSellShared("backfill", { day: "2026-11-03" });
    setSellShared("picked", { state: "shipped" });
    expect(readSellDrafts().rows.k1).toEqual({ price: "80", fee: "", ship: "8" });
    dropSold("backfill", ["k1"]);
    expect(readSellDrafts()).toMatchObject({ rows: { k2: { price: "9" } }, shared: { picked: { state: "shipped" } } });
    expect(readSellDrafts().rows.k1).toBeUndefined();
    expect(readSellDrafts().shared.backfill).toBeUndefined();
  });
});
