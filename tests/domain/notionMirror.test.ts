import { describe, expect, it } from "vitest";
import {
  flatToNotionProperties,
  mapStatusToNotion,
  notionPayloadHash,
  notionPropertiesToFlat,
  orderToNotionFlat,
  isNonLogisticsImportPlatform,
  parseSnapshotAmount,
  parseSnapshotCarrier,
  snapshotShipmentToFlat,
} from "../../src/domain/notionMirror.ts";
import { bj, everywhere } from "../everywhere.ts";

describe("notionMirror mapping", () => {
  it("maps 部分签收 to 运输中 with progress hint", () => {
    expect(mapStatusToNotion("部分签收")).toEqual({
      status: "运输中",
      progressHint: "部分签收",
    });
  });

  it("builds flat props from order + packages", () => {
    const flat = orderToNotionFlat(
      {
        id: "o1",
        platform: "Amazon.co.jp",
        orderNo: "250-111-222",
        status: "部分签收",
        currency: "JPY",
        amount: "4500",
        notes: "KeepCamera",
        items: [{ name: "KeepCamera" }],
        packages: [
          { carrier: "ECMS", trackingNo: "ESECMJ1" },
          { carrier: "ECMS", trackingNo: "ESECMJ2" },
        ],
        orderedAt: "2026-11-30T00:00:00.000Z",
      },
      new Date("2026-11-30T04:00:00.000Z"),
    );
    expect(flat.商品名称).toBe("KeepCamera");
    expect(flat.订单状态).toBe("运输中");
    expect(flat.最新进展).toMatch(/部分签收/);
    expect(flat.币种).toBe("JPY");
    expect(flat.金额).toBe(4500);
    expect(flat.运单号).toBe("ESECMJ1, ESECMJ2");
    expect(flat.物流公司).toBe("ECMS");
  });

  it("round-trips flat ↔ Notion REST properties", () => {
    const flat = orderToNotionFlat({
      id: "o1",
      platform: "Buy&Ship",
      orderNo: "BS-9",
      status: "待取件",
      currency: "HKD",
      amount: 12.5,
      items: [{ name: "Adapter" }],
      packages: [{ carrier: "SF", trackingNo: "SF123" }],
    });
    const props = flatToNotionProperties(flat);
    expect(props.商品名称).toMatchObject({
      title: [{ text: { content: "Adapter" } }],
    });
    expect(props.订单状态).toEqual({ select: { name: "待取件" } });
    const back = notionPropertiesToFlat({
      商品名称: {
        type: "title",
        title: [{ plain_text: "Adapter" }],
      },
      购物平台: {
        type: "rich_text",
        rich_text: [{ plain_text: "Buy&Ship" }],
      },
      订单号: { type: "rich_text", rich_text: [{ plain_text: "BS-9" }] },
      订单状态: { type: "select", select: { name: "待取件" } },
      币种: { type: "select", select: { name: "HKD" } },
      金额: { type: "number", number: 12.5 },
      物流公司: { type: "rich_text", rich_text: [{ plain_text: "SF" }] },
      运单号: { type: "rich_text", rich_text: [{ plain_text: "SF123" }] },
    });
    expect(back.商品名称).toBe("Adapter");
    expect(back.订单号).toBe("BS-9");
    expect(back.订单状态).toBe("待取件");
    expect(back.金额).toBe(12.5);
  });

  it("flags payment platforms as non-logistics for import skip", () => {
    expect(isNonLogisticsImportPlatform("招商银行")).toBe(true);
    expect(isNonLogisticsImportPlatform("Amazon.co.jp")).toBe(false);
  });

  it("parses snapshot amount and carrier fields", () => {
    expect(parseSnapshotAmount("USD 183.6")).toEqual({
      currency: "USD",
      amount: 183.6,
    });
    expect(parseSnapshotCarrier("DHL · 1234509876", "1234509876")).toBe("DHL");
  });

  it("maps snapshot shipment to flat props", () => {
    const flat = snapshotShipmentToFlat({
      pageId: "page-1",
      item: "Fit Band Pro",
      platform: "MyUS",
      orderId: "SH-1000001",
      carrier: "DHL · 1234509876",
      trackingNo: "1234509876",
      status: "已签收",
      amount: "USD 183.6",
      orderedAt: "2026-10-15",
      note: "Suite note",
    });
    expect(flat.商品名称).toBe("Fit Band Pro");
    expect(flat.订单号).toBe("SH-1000001");
    expect(flat.物流公司).toBe("DHL");
    expect(flat.运单号).toBe("1234509876");
    expect(flat.币种).toBe("USD");
    expect(flat.金额).toBe(183.6);
    expect(flat.订单状态).toBe("已签收");
  });

  it("hashes ignore sync timestamps", () => {
    const a = orderToNotionFlat(
      {
        id: "o1",
        platform: "X",
        orderNo: "1",
        status: "待发货",
        items: [{ name: "A" }],
      },
      new Date("2026-11-30T01:00:00Z"),
    );
    const b = orderToNotionFlat(
      {
        id: "o1",
        platform: "X",
        orderNo: "1",
        status: "待发货",
        items: [{ name: "A" }],
      },
      new Date("2026-11-30T09:00:00Z"),
    );
    expect(notionPayloadHash(a)).toBe(notionPayloadHash(b));
  });
});

describe("写进 Notion 的下单日期", () => {
  everywhere("是北京那天，不是前一天（1 月 1 日的不写成去年）", () => {
    const flat = (orderedAt: string | Date) => orderToNotionFlat({ status: "运输中", orderedAt, expectedDeliveryDate: "2027-01-05" }, bj("2027-01-02 09:00"));
    // 手动录入的存成北京零点
    expect(flat(bj("2027-01-01 00:00"))).toMatchObject({ 下单日期: "2027-01-01", 预计送达日期: "2027-01-05" });
    expect(flat("2026-12-31T16:00:00.000Z").下单日期).toBe("2027-01-01");
    expect(flat("2027-01-01T00:00:00.000Z").下单日期).toBe("2027-01-01");
    expect(flat("2026-12-31").下单日期).toBe("2026-12-31");
    const snap = (orderedAt?: string) => snapshotShipmentToFlat({ orderedAt, eta: "2027-01-05" } as never).下单日期;
    expect(snap("2026-12-31T16:00:00.000Z")).toBe("2027-01-01");
    expect(snap("2026-12-31")).toBe("2026-12-31");
    expect(snap()).toBeNull();
  });
});
