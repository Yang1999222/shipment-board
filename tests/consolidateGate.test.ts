import { describe, expect, it } from "vitest";
import { consolidateGate } from "../src/domain/consolidationPreview.ts";
import { presetForwardingSearch, presetForwardingView, takeForwardingPreset } from "../src/lib/forwardingApi.ts";
import { presetWarehouseSelected, stageForWarehouseView, takeWarehouseSelected } from "../src/lib/warehousesApi.ts";
import type { Shipment } from "../src/types.ts";

const tokyo = { id: "w1", code: "WH-BS-JP01", name: "Demo 东京仓", freeDays: 15 };
const osaka = { id: "w2", code: "WH-BS-JP02", name: "Demo 大阪仓", freeDays: 15 };
const p = (over: Partial<Parameters<typeof consolidateGate>[0][number]> = {}) => ({
  forwarder: "buyandship",
  forwarderName: "Buy&Ship",
  warehouse: tokyo,
  warehouseText: "WH-BS-JP01",
  atWarehouse: true,
  stageLabel: "已入仓",
  ...over,
});

describe("consolidateGate (v2.43.0 勾选条)", () => {
  it("needs at least two parcels", () => {
    expect(consolidateGate([])).toEqual({ ok: false, reason: "合箱至少要 2 票（已选 0 票）" });
    expect(consolidateGate([p()]).reason).toBe("合箱至少要 2 票（已选 1 票）");
  });

  it("passes for same forwarder, same warehouse, all inbound", () => {
    expect(consolidateGate([p(), p()])).toEqual({ ok: true, reason: "可合箱：Buy&Ship · Demo 东京仓 · 2 票" });
  });

  it("lists the stages that are not inbound yet, once each", () => {
    const r = consolidateGate([
      p(),
      p({ atWarehouse: false, stageLabel: "清关中" }),
      p({ atWarehouse: false, stageLabel: "清关中" }),
      p({ atWarehouse: false, stageLabel: "国际运输" }),
    ]);
    expect(r).toEqual({ ok: false, reason: "仅「已入仓」包裹可合箱（当前含：清关中、国际运输）" });
  });

  it("reports cross-forwarder before cross-warehouse", () => {
    expect(consolidateGate([p(), p({ forwarder: "myus", forwarderName: "MyUS", warehouse: osaka })]).reason).toBe(
      "跨转运商不能合箱（Buy&Ship、MyUS）",
    );
    expect(consolidateGate([p(), p({ warehouse: osaka, warehouseText: "WH-BS-JP02" })]).reason).toBe(
      "跨仓库不能合箱（Demo 东京仓、Demo 大阪仓）",
    );
  });

  it("asks for a warehouse when one is missing; unregistered text still groups", () => {
    expect(consolidateGate([p(), p({ warehouse: null, warehouseText: "" })]).reason).toBe("有包裹没记在哪个仓库，先在行里填上仓库");
    const a = p({ warehouse: null, warehouseText: "Friend LA" });
    const b = p({ warehouse: null, warehouseText: " friend la " });
    expect(consolidateGate([a, b]).ok).toBe(true);
  });
});

describe("warehouse ↔ 我的转运 presets", () => {
  it("view preset is taken once; search preset still works", () => {
    presetForwardingView({ tab: "buyandship", warehouseId: "w1", stage: "at_warehouse", fromWarehouse: { id: "w1", name: "Demo 东京仓" } });
    expect(takeForwardingPreset()).toMatchObject({ tab: "buyandship", warehouseId: "w1", stage: "at_warehouse" });
    expect(takeForwardingPreset()).toBeNull();
    presetForwardingSearch("WH-BS-JP01");
    expect(takeForwardingPreset()).toEqual({ search: "WH-BS-JP01" });
    presetWarehouseSelected("w1");
    expect(takeWarehouseSelected()).toBe("w1");
    expect(takeWarehouseSelected()).toBeNull();
  });

  it("only-inbound warehouses open on 已入仓, otherwise on 全部在途", () => {
    const s = {} as Shipment;
    expect(stageForWarehouseView([{ s, stage: "at_warehouse" }, { s, stage: "at_warehouse" }])).toBe("at_warehouse");
    expect(stageForWarehouseView([{ s, stage: "at_warehouse" }, { s, stage: "awaiting_inbound" }])).toBe("active");
    expect(stageForWarehouseView([])).toBe("active");
  });
});
