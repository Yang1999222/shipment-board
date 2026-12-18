import { describe, expect, it } from "vitest";
import { forwarderForPick, originLabel, warehouseChoices } from "../src/lib/warehousePick.ts";
import type { PackageForwarding } from "../src/lib/forwardingApi.ts";
import type { Warehouse } from "../src/lib/warehousesApi.ts";

const wh = (p: Partial<Warehouse> & Pick<Warehouse, "id" | "code" | "name">): Warehouse => ({
  forwarder: null,
  country: "美国",
  city: "Demo City",
  address: "1 Demo Rd",
  recipient: "Demo",
  phone: "000",
  freeDays: 0,
  overdueFee: 0,
  overdueCurrency: "CNY",
  noteTemplate: null,
  rate: null,
  active: true,
  createdAt: "",
  updatedAt: "",
  ...p,
});

const LIST: Warehouse[] = [
  wh({ id: "a", code: "WH-DE-US01", name: "Demo 美国仓", forwarder: "myus", city: "Dover" }),
  wh({ id: "b", code: "WH-JC-JP01", name: "Demo 日本仓", forwarder: "jchere", country: "日本", city: "大阪" }),
  wh({ id: "c", code: "WH-OLD-01", name: "Demo 旧仓", forwarder: "myus", active: false }),
  wh({ id: "d", code: "WH-NB-C01", name: "Demo 自用中转仓", country: "中国大陆", city: "宁波" }),
  wh({ id: "e", code: "WH-LA-C02", name: "Demo 朋友仓", active: false }),
];

const fwd = (p: Partial<PackageForwarding> = {}): PackageForwarding => ({
  forwarder: "myus",
  how: "text",
  warehouse: null,
  domesticTrackingNo: null,
  domesticCarrier: null,
  ...p,
});

describe("warehouseChoices", () => {
  it("splits provider and custom warehouses, disabled ones last", () => {
    const r = warehouseChoices(LIST, { forwarder: "myus", currentId: "a", counts: new Map([["a", 1], ["b", 2]]) });
    expect(r.provider.map((c) => c.w.id)).toEqual(["a", "b", "c"]);
    expect(r.custom.map((c) => c.w.id)).toEqual(["d", "e"]);
    expect(r.provider[0]).toMatchObject({ current: true, inWh: 1, otherForwarder: false, disabled: false });
    expect(r.provider[1]).toMatchObject({ current: false, inWh: 2, otherForwarder: true });
    expect(r.provider[2]).toMatchObject({ disabled: true, inWh: 0 });
    expect(r.custom[0]!.otherForwarder).toBe(false);
    expect(r.custom[1]!.disabled).toBe(true);
  });

  it("does not flag other forwarders when the package's forwarder is unknown", () => {
    const r = warehouseChoices(LIST, { forwarder: "other", currentId: null, counts: new Map() });
    expect(r.provider.some((c) => c.otherForwarder)).toBe(false);
  });

  it("searches name, code, city, country and forwarder", () => {
    const ids = (s: string) => {
      const r = warehouseChoices(LIST, { forwarder: "myus", currentId: null, counts: new Map(), search: s });
      return [...r.provider, ...r.custom].map((c) => c.w.id);
    };
    expect(ids("大阪")).toEqual(["b"]);
    expect(ids("wh-nb")).toEqual(["d"]);
    expect(ids("  JChere ")).toEqual(["b"]);
    expect(ids("日本")).toEqual(["b"]);
    expect(ids("没有这个")).toEqual([]);
  });
});

describe("forwarderForPick", () => {
  it("keeps the package's forwarder, or takes the warehouse's when unknown", () => {
    expect(forwarderForPick(fwd({ forwarder: "myus" }), LIST[1]!)).toBe("myus");
    expect(forwarderForPick(fwd({ forwarder: "other" }), LIST[1]!)).toBe("jchere");
    expect(forwarderForPick(fwd({ forwarder: "other" }), LIST[3]!)).toBe("other");
    expect(forwarderForPick(fwd({ forwarder: "other" }), null)).toBe("other");
  });
});

describe("originLabel", () => {
  it("names a matched warehouse with its code (by code or name)", () => {
    expect(originLabel(fwd({ warehouse: "wh-de-us01" }), LIST, null)).toMatchObject({ name: "Demo 美国仓", code: "WH-DE-US01" });
    expect(originLabel(fwd({ warehouse: "Demo 日本仓" }), LIST, null).code).toBe("WH-JC-JP01");
  });

  it("falls back to the text, then the first leg's origin, then a plain note", () => {
    expect(originLabel(fwd({ warehouse: "Somewhere Demo" }), LIST, "Leg Origin")).toEqual({ name: "Somewhere Demo", code: null, matched: null });
    expect(originLabel(fwd(), LIST, "Leg Origin").name).toBe("Leg Origin");
    expect(originLabel(fwd(), undefined, null).name).toBe("还没记仓库");
  });
});
