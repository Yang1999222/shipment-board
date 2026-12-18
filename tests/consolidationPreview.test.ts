/** v2.35.0 我的转运 · 合箱预览：合箱条件、重量合计、免费期截止、预览单号、复制文字。 */
import { describe, expect, it } from "vitest";
import { buildPreview, freeDeadline, previewText, simSheetId, type PreviewParcel } from "../src/domain/consolidationPreview.ts";

// 2026-12-14 10:00 Shanghai.
const NOW = Date.parse("2026-12-14T02:00:00Z");
const TOKYO = { id: "w1", code: "WH-BS-JP01", name: "日本东京仓", freeDays: 15 };
const HK = { id: "w2", code: "WH-JC-HK01", name: "香港九龙仓", freeDays: 30 };

function parcel(id: string, over: Partial<PreviewParcel> = {}): PreviewParcel {
  return {
    id,
    forwarder: "buyandship",
    forwarderName: "Buy&Ship",
    warehouse: TOKYO,
    warehouseText: "WH-BS-JP01",
    atWarehouse: true,
    weightKg: null,
    inboundAt: null,
    ...over,
  };
}

describe("合箱预览", () => {
  it("adds up weights and finds the earliest free-storage end", () => {
    const p = buildPreview(
      [
        parcel("a", { weightKg: 0.42, inboundAt: "2026-12-13T03:00:00Z" }),
        parcel("b", { weightKg: 0.18, inboundAt: "2026-12-10T03:00:00Z" }),
      ],
      NOW,
    );
    expect(p).toMatchObject({
      ok: true,
      count: 2,
      weightKg: 0.6,
      weightMissing: 0,
      guard: "满足合箱条件（同转运商、同仓库、已入仓且不少于 2 票）",
      head: { forwarderName: "Buy&Ship", warehouseName: "日本东京仓", warehouseCode: "WH-BS-JP01" },
      earliest: { id: "b", day: "2026-12-25", daysLeft: 11 },
    });
    expect(p.deadlines.a).toEqual({ day: "2026-12-28", daysLeft: 14 });
  });

  it("needs two parcels, the same forwarder and warehouse, all in the warehouse", () => {
    expect(buildPreview([parcel("a")], NOW)).toMatchObject({ ok: false, guard: "合箱至少需要 2 票同仓已入仓包裹（请返回列表补充选择）" });
    expect(buildPreview([], NOW)).toMatchObject({ ok: false, head: null, earliest: null });
    const mixed = buildPreview(
      [
        parcel("a"),
        parcel("b", { forwarder: "jchere", forwarderName: "JChere", warehouse: HK }),
        parcel("c", { warehouse: HK, warehouseText: "WH-JC-HK01" }),
        parcel("d", { atWarehouse: false }),
        parcel("e", { warehouse: null, warehouseText: null }),
      ],
      NOW,
    );
    expect(mixed.ok).toBe(false);
    expect(mixed.issues).toEqual([
      { id: "d", reason: "还没入仓" },
      { id: "e", reason: "没记在哪个仓库" },
      { id: "b", reason: "转运商不同（JChere）" },
      { id: "c", reason: "不在同一个仓库（香港九龙仓）" },
    ]);
    expect(mixed.guard).toBe("有 4 票不满足合箱条件，移除或返回列表重新选择");
    // 仓库文字没登记，但写的是同一个仓：也算同仓。
    const text = buildPreview(
      [parcel("a", { warehouse: null, warehouseText: "英国仓" }), parcel("b", { warehouse: null, warehouseText: " 英国仓 " })],
      NOW,
    );
    expect(text.ok).toBe(true);
    expect(text.head).toMatchObject({ warehouseName: "英国仓", warehouseCode: null });
  });

  it("says what is missing instead of guessing", () => {
    const p = buildPreview([parcel("a", { weightKg: 0.5 }), parcel("b", { warehouse: null, warehouseText: "WH-BS-JP01" })], NOW);
    expect(p.weightMissing).toBe(1);
    expect(p.earliest).toBeNull();
    expect(freeDeadline(parcel("x", { inboundAt: "2026-11-20T03:00:00Z" }), NOW)).toEqual({ day: "2026-12-05", daysLeft: -9 });
    // 上海时间 12-10 01:00 = UTC 12-09 17:00：按上海日期算。
    expect(freeDeadline(parcel("y", { inboundAt: "2026-12-09T17:00:00Z" }), NOW)?.day).toBe("2026-12-25");
  });

  it("numbers the simulated sheets and writes a text to paste", () => {
    expect(simSheetId(NOW, 1)).toBe("SIM-CON-20261214");
    expect(simSheetId(NOW, 2)).toBe("SIM-CON-20261214-2");
    const p = buildPreview(
      [
        parcel("a", { weightKg: 0.42, inboundAt: "2026-12-13T03:00:00Z" }),
        parcel("b", { inboundAt: "2026-12-10T03:00:00Z" }),
      ],
      NOW,
    );
    const text = previewText(
      "SIM-CON-20261214",
      [
        { name: "Acme 阅读器", trackingNo: "DEMO-INT-5519", weightKg: 0.42, deadline: p.deadlines.a! },
        { name: "Acme 表带", trackingNo: null, weightKg: null, deadline: p.deadlines.b! },
      ],
      p,
    );
    expect(text).toBe(
      [
        "模拟合箱预览单 #SIM-CON-20261214（未实际下单）",
        "Buy&Ship · 日本东京仓（WH-BS-JP01）",
        "2 票 · 重量合计 0.42 kg（1 票没填重量） · 最早免费期截止 12-25",
        "1. Acme 阅读器 · DEMO-INT-5519 · 0.42 kg · 免费期至 12-28",
        "2. Acme 表带 · 无单号 · 重量未填 · 免费期至 12-25",
      ].join("\n"),
    );
  });
});
