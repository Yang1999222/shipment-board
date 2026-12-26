import { describe, expect, it } from "vitest";
import {
  buildSourceOriginalFromReview,
  notionPageUrl,
  readableMailBody,
} from "../src/lib/sourceOriginal.ts";

describe("notionPageUrl", () => {
  it("formats 32-hex page ids", () => {
    expect(notionPageUrl("01234567-89ab-cdef-0123-456789abcdef")).toBe(
      "https://www.notion.so/0123456789abcdef0123456789abcdef",
    );
    expect(notionPageUrl("bad")).toBeNull();
  });
});

describe("buildSourceOriginalFromReview", () => {
  it("marks mail-backed reviews for source fetch", () => {
    const view = buildSourceOriginalFromReview({
      id: "r1",
      sourceRecordId: "src-1",
      reason: "extract_fail",
      proposed: { platform: "Buy&Ship", notes: "未申报货件通知" },
      sourceMail: {
        subject: "未申报货件通知",
        source: "qq_mail",
        externalId: "uid-9",
      },
    });
    expect(view.kind).toBe("mail");
    expect(view.sourceRecordId).toBe("src-1");
    expect(view.title).toBe("未申报货件通知");
  });

  it("exposes Notion original page link", () => {
    const view = buildSourceOriginalFromReview({
      id: "r2",
      reason: "missing_keys",
      proposed: {
        source: "notion_import",
        pageId: "0123456789abcdef0123456789abcdef",
        flat: {
          备注: "邮件主题：货件可进行集运操作提示｜邮件时间：2026-10-05",
          运单号: "123456789012",
        },
      },
    });
    expect(view.kind).toBe("notion");
    expect(view.title).toContain("货件可进行集运操作提示");
    expect(view.externalUrl).toContain("notion.so/0123456789abcdef0123456789abcdef");
    expect(view.body).toContain("货件可进行集运操作提示");
  });
});

describe("readableMailBody", () => {
  it("strips html wrappers to plain text", () => {
    const out = readableMailBody(
      "<html><style>body{}</style><body><p>您好</p><br/>请提交单号</body></html>",
    );
    expect(out).toContain("您好");
    expect(out).toContain("请提交单号");
    expect(out).not.toContain("<p>");
  });

  it("returns empty for truncated CSS-only bodies", () => {
    const css = `body { margin: 0; }\n.footer .twitter { background: url(x); }\n`.repeat(
      40,
    );
    expect(readableMailBody(css)).toBe("");
  });
});
