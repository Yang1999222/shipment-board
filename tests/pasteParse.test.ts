import { describe, expect, it } from "vitest";
import { findDuplicateShipments } from "../src/lib/duplicateOrders.ts";
import { parsePasteHeuristic } from "../src/lib/pasteParse.ts";
import type { Shipment } from "../src/types.ts";

describe("parsePasteHeuristic", () => {
  it("extracts amazon.jp order and does not invent amount when absent", () => {
    const text = `Amazon.co.jp ご注文の確認
注文番号: 250-9001001-1001001
商品: Acme Fit Band`;
    const result = parsePasteHeuristic(text);
    expect(result.candidates.length).toBeGreaterThan(0);
    const c = result.candidates[0]!;
    expect(c.platform).toBe("Amazon.co.jp");
    expect(c.orderNo).toBe("250-9001001-1001001");
    expect(c.amount).toBeUndefined();
    expect(c.fieldStatus.amount).toMatch(/empty|pending_confirm/);
  });

  it("splits one order with multiple tracking numbers into candidates", () => {
    const text = `注文番号: 250-9001001-1001001
追跡番号: ESECMJ1090001001
追跡番号: ESECMJ1090001002
Amazon.co.jp 発送`;
    const result = parsePasteHeuristic(text);
    const tracks = result.candidates.map((c) => c.trackingNo).filter(Boolean);
    expect(tracks).toContain("ESECMJ1090001001");
    expect(tracks).toContain("ESECMJ1090001002");
  });

  it("does not fabricate fields for sparse marketing text", () => {
    const result = parsePasteHeuristic("会员日促销｜全场优惠券待领取 unsubscribe");
    expect(result.candidates.length).toBe(0);
  });

  it("does not treat bare QQ / phone digits as tracking numbers", () => {
    const result = parsePasteHeuristic(
      "本邮件发送至 100000001@qq.example，请查收账户通知。",
    );
    const tracks = result.candidates.map((c) => c.trackingNo).filter(Boolean);
    expect(tracks).toEqual([]);
  });

  it("does not treat ECMS tracking digits as order amount", () => {
    const result = parsePasteHeuristic(
      "注文番号: 250-9001001-1001001\n追跡番号: ESECMJ9100000002\n配送業者: ECMS",
    );
    const amounts = result.candidates.map((c) => c.amount).filter((a) => a != null);
    expect(amounts).toEqual([]);
  });
});

describe("findDuplicateShipments", () => {
  const base: Shipment = {
    id: "1",
    pageId: "p1",
    notionUrl: "",
    name: "已有订单",
    item: "item",
    platform: "Amazon.co.jp",
    orderId: "250-9001001-1001001",
    carrier: "ECMS",
    trackingNo: "ESECMJ1090001001",
    status: "运输中",
    tone: "accent",
    filterTag: "active",
    pct: 55,
    latest: "",
    eventAt: "",
    eta: "",
    amount: "",
    orderedAt: "",
    note: "",
    mailUrl: "",
    steps: [],
  };

  it("flags merge_key duplicates without auto-merge", () => {
    const hits = findDuplicateShipments(
      {
        id: "c1",
        platform: "Amazon.co.jp",
        orderNo: "250-9001001-1001001",
        mergeKey: "Amazon.co.jp｜250-9001001-1001001",
        fieldStatus: {},
        rawSnippet: "",
      },
      [base],
    );
    expect(hits.some((h) => h.reason === "merge_key")).toBe(true);
  });
});

describe("平台关键词", () => {
  it("HTML 的 target 属性、链接参数不当成 Target 商店", () => {
    const platform = (t: string) => parsePasteHeuristic(t).candidates[0]?.platform;
    expect(platform('<a href="https://example.com/x?target_id=1" target="_blank">查看</a> 订单 ABC-1234567 运输中')).not.toBe("Target");
    expect(platform("Your Target order 1234567890 has shipped")).toBe("Target");
  });
});
