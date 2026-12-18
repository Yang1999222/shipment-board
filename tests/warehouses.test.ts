/** v2.18.0 转运仓库：入仓备注、包裹对仓库、在仓数、筛选、存放规则文字。 */
import { describe, expect, it } from "vitest";
import type { ForwardingData } from "../src/lib/forwardingApi.ts";
import {
  filterWarehouses,
  overdueText,
  packagesByWarehouse,
  renderInboundNote,
  storageText,
  warehouseFor,
  type Warehouse,
} from "../src/lib/warehousesApi.ts";
import type { Shipment } from "../src/types.ts";

const wh = (over: Partial<Warehouse>): Warehouse => ({
  id: "w1",
  code: "WH-DEMO-C01",
  name: "Acme 自用中转仓",
  forwarder: null,
  country: "中国大陆",
  city: "示例市",
  address: "演示路 1 号",
  recipient: "Demo",
  phone: "000",
  freeDays: 14,
  overdueFee: 0,
  overdueCurrency: "CNY",
  noteTemplate: null,
  active: true,
  createdAt: "",
  updatedAt: "",
  ...over,
});

const ship = (over: Partial<Shipment>): Shipment =>
  ({ id: "x", pageId: "x", item: "Demo", status: "运输中", latest: "", trackingNo: "DEMO-1", eventAt: "", ...over }) as Shipment;

const fwd = (warehouse: string | null) => ({ forwarder: "other" as const, how: "manual" as const, warehouse, domesticTrackingNo: null, domesticCarrier: null });

describe("转运仓库", () => {
  it("fills {客户} {仓码} {运单号}, leaving a blank to fill when there is no tracking number", () => {
    const w = wh({ noteTemplate: "客户：{客户} / 仓码：{仓码} / 运单号：{运单号} / {仓码}" });
    expect(renderInboundNote(w, "DEMO-INT-7721")).toBe("客户：Demo / 仓码：WH-DEMO-C01 / 运单号：DEMO-INT-7721 / WH-DEMO-C01");
    expect(renderInboundNote(w)).toBe("客户：Demo / 仓码：WH-DEMO-C01 / 运单号：（运单号） / WH-DEMO-C01");
    expect(renderInboundNote(wh({}), "DEMO-2")).toContain("仓码：WH-DEMO-C01");
  });

  it("matches a parcel's warehouse text by code first, then by name, ignoring case and spaces", () => {
    const list = [wh({ id: "a", code: "WH-A", name: "WH-B" }), wh({ id: "b", code: "WH-B", name: "英国仓" })];
    expect(warehouseFor(" wh-b ", list)?.id).toBe("b");
    expect(warehouseFor("英国仓", list)?.id).toBe("b");
    expect(warehouseFor("日本仓", list)).toBeNull();
    expect(warehouseFor(null, list)).toBeNull();
  });

  it("counts only parcels still at (or on their way into) the warehouse", () => {
    const list = [wh({ id: "w1" })];
    const data: ForwardingData = {
      forwarders: [],
      packages: { p1: fwd("WH-DEMO-C01"), p2: fwd("Acme 自用中转仓"), p3: fwd("WH-DEMO-C01"), p4: fwd("别的仓") },
    };
    const shipments = [
      ship({ id: "1", serverPackageId: "p1", status: "待集运" }),
      ship({ id: "2", serverPackageId: "p2", packageStage: "pending_ship", status: "待发货" }),
      ship({ id: "3", serverPackageId: "p3", packageStage: "customs" }),
      ship({ id: "4", serverPackageId: "p4", status: "待集运" }),
      ship({ id: "5", status: "待集运" }),
    ];
    const got = packagesByWarehouse(shipments, data, list).get("w1") || [];
    expect(got.map((g) => g.s.id).sort()).toEqual(["1", "2"]);
  });

  it("filters by kind, status and search", () => {
    const list = [
      wh({ id: "c", code: "WH-NB-C01", city: "宁波市" }),
      wh({ id: "p", code: "WH-DE-01", forwarder: "buyandship", country: "美国", city: "特拉华州" }),
      wh({ id: "off", code: "WH-LA-C02", active: false }),
    ];
    const ids = (f: Parameters<typeof filterWarehouses>[1]) => filterWarehouses(list, f).map((w) => w.id);
    expect(ids({ kind: "all", status: "active", search: "" })).toEqual(["c", "p"]);
    expect(ids({ kind: "custom", status: "active", search: "" })).toEqual(["c"]);
    expect(ids({ kind: "provider", status: "active", search: "" })).toEqual(["p"]);
    expect(ids({ kind: "all", status: "disabled", search: "" })).toEqual(["off"]);
    expect(ids({ kind: "all", status: "active", search: "特拉华" })).toEqual(["p"]);
    expect(ids({ kind: "all", status: "active", search: "nb-c" })).toEqual(["c"]);
  });

  it("writes storage rules the way the design does", () => {
    expect(storageText({ freeDays: 30, overdueFee: 0, overdueCurrency: "CNY" })).toBe("30天");
    expect(storageText({ freeDays: 30, overdueFee: 8, overdueCurrency: "CNY" })).toBe("30天/超期¥8");
    expect(overdueText({ overdueFee: 5, overdueCurrency: "CNY" })).toBe("¥5 / 天");
    expect(overdueText({ overdueFee: 1.5, overdueCurrency: "USD" })).toBe("$1.50 / 天");
    expect(overdueText({ overdueFee: 0, overdueCurrency: "JPY" })).toBe("不收费");
  });
});
