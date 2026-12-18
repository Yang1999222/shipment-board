import { describe, expect, it } from "vitest";
import type { ApiReviewItem } from "../src/lib/reviewApi.ts";
import {
  buildReviewCard,
  filterReviewCards,
  parseMailHintsFromNotes,
} from "../src/lib/reviewCard.ts";

function item(partial: Partial<ApiReviewItem> & Pick<ApiReviewItem, "id">): ApiReviewItem {
  return {
    reason: "missing_keys",
    candidates: [],
    proposed: {},
    sourceRecordId: null,
    status: "open",
    resolution: null,
    resolvedBy: null,
    resolvedAt: null,
    createdAt: "2026-11-30T04:11:45.145Z",
    ...partial,
  };
}

describe("parseMailHintsFromNotes", () => {
  it("extracts subject and mail time from Notion 备注", () => {
    const notes =
      "相关事件：邮件主题：货件可进行集运操作提示｜邮件时间：2026-10-05 09:35；已存在仓库";
    expect(parseMailHintsFromNotes(notes)).toEqual({
      subject: "货件可进行集运操作提示",
      mailAt: "2026-10-05 09:35",
    });
  });
});

describe("buildReviewCard", () => {
  it("surfaces Notion missing_keys with tracking and queued time", () => {
    const card = buildReviewCard(
      item({
        proposed: {
          source: "notion_import",
          pageId: "abc",
          flat: {
            运单号: "123456789012",
            订单号: null,
            商品名称: "Buy&Ship 集运",
            备注:
              "相关事件：邮件主题：货件可进行集运操作提示｜邮件时间：2026-10-05 09:35",
            同步时间: "2026-11-30T04:11:44.219Z",
          },
        },
      }),
      { nowMs: Date.parse("2026-12-01T16:00:00.000Z") },
    );
    expect(card.title).toContain("货件可进行集运操作提示");
    expect(card.trackingNo).toBe("123456789012");
    expect(card.sourceKind).toBe("notion");
    expect(card.hasTracking).toBe(true);
    expect(card.missing).toContain("缺订单号");
    expect(card.queuedAtLabel).toContain("入队");
    expect(card.mailAtLabel).toMatch(/邮件\/同步/);
  });

  it("uses joined sourceMail subject for extract_fail mail rows", () => {
    const card = buildReviewCard(
      item({
        reason: "extract_fail",
        sourceRecordId: "src-1",
        proposed: {
          platform: "Buy&Ship",
          notes: "未申报货件通知",
          source: "qq_mail",
        },
        sourceMail: {
          subject: "未申报货件认领通知",
          source: "qq_mail",
          receivedAt: "2026-12-01T10:00:00.000Z",
        },
      }),
    );
    expect(card.title).toBe("未申报货件认领通知");
    expect(card.sourceLabel).toBe("QQ 邮件");
    expect(card.sourceKind).toBe("mail");
  });
});

describe("filterReviewCards", () => {
  it("filters by reason, facet and query", () => {
    const rows = filterReviewCards(
      [
        item({
          id: "a",
          reason: "missing_keys",
          proposed: {
            flat: {
              运单号: "1ZAAA",
              备注: "邮件主题：货件到达可以进行集运操作｜邮件时间：2026-10-05",
            },
            source: "notion_import",
          },
        }),
        item({
          id: "b",
          reason: "extract_fail",
          sourceRecordId: "s",
          proposed: { platform: "Buy&Ship", notes: "福袋", source: "qq_mail" },
          sourceMail: { subject: "日本福袋", source: "qq_mail" },
        }),
      ],
      { reason: "missing_keys", facet: "has_tracking", query: "1zaaa" },
    );
    expect(rows.map((r) => r.item.id)).toEqual(["a"]);
  });
});
