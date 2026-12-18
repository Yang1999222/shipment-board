import { describe, expect, it } from "vitest";
import type { ApiReviewItem } from "../src/lib/reviewApi.ts";
import { buildReviewTaskTitle } from "../src/lib/reviewCard.ts";
import { buildTaskCard, filterTaskCards, pinFirst, taskSourceLabel } from "../src/lib/taskCard.ts";
import type { ApiTask } from "../src/lib/tasksApi.ts";

function task(partial: Partial<ApiTask> & Pick<ApiTask, "id">): ApiTask {
  return {
    type: "review",
    title: "核实：missing_keys",
    objectType: "review_item",
    objectId: "rev-1",
    dueAt: null,
    status: "open",
    source: "review",
    sourceRecordId: null,
    createdAt: "2026-11-30T04:11:45.146Z",
    completedAt: null,
    ...partial,
  };
}

function review(
  partial: Partial<ApiReviewItem> & Pick<ApiReviewItem, "id">,
): ApiReviewItem {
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

describe("buildReviewTaskTitle", () => {
  it("uses mail subject instead of raw reason code", () => {
    const title = buildReviewTaskTitle({
      reason: "missing_keys",
      proposed: {
        source: "notion_import",
        flat: {
          运单号: "123456789012",
          备注: "邮件主题：货件可进行集运操作提示｜邮件时间：2026-10-05 09:35",
        },
      },
    });
    expect(title).toContain("缺少订单键");
    expect(title).toContain("货件可进行集运操作提示");
  });
});

describe("buildTaskCard", () => {
  it("replaces 核实：missing_keys with subject from linked review", () => {
    const card = buildTaskCard(task({ id: "t1" }), {
      reviewById: new Map([
        [
          "rev-1",
          review({
            id: "rev-1",
            proposed: {
              source: "notion_import",
              flat: {
                运单号: "123456789012",
                备注: "邮件主题：货件可进行集运操作提示｜邮件时间：2026-10-05 09:35",
              },
            },
          }),
        ],
      ]),
      nowMs: Date.parse("2026-12-01T16:00:00.000Z"),
    });
    expect(card.title).toContain("货件可进行集运操作提示");
    expect(card.typeLabel).toBe("缺少订单键");
    expect(card.trackingNo).toBe("123456789012");
    expect(card.queuedAtLabel).toContain("入队");
    expect(card.missing).toContain("缺订单号");
  });

  it("prefers API-joined review.review payload", () => {
    const card = buildTaskCard(
      task({
        id: "t2",
        title: "核实：extract_fail",
        objectId: "rev-2",
        review: {
          id: "rev-2",
          reason: "extract_fail",
          proposed: { platform: "Buy&Ship", notes: "未申报货件通知" },
          sourceMail: {
            subject: "未申报货件认领通知",
            source: "qq_mail",
          },
        },
      }),
    );
    expect(card.title).toBe("未申报货件认领通知");
    expect(card.sourceLabel).toBe("QQ 邮件");
  });
});

describe("filterTaskCards", () => {
  it("filters by tracking facet and query", () => {
    const rows = filterTaskCards(
      [
        task({
          id: "a",
          objectId: "r1",
          review: {
            id: "r1",
            reason: "missing_keys",
            proposed: {
              source: "notion_import",
              flat: { 运单号: "1ZAAA", 备注: "邮件主题：到仓" },
            },
          },
        }),
        task({
          id: "b",
          objectId: "r2",
          title: "核实：extract_fail",
          review: {
            id: "r2",
            reason: "extract_fail",
            proposed: { notes: "福袋" },
            sourceMail: { subject: "福袋", source: "qq_mail" },
          },
        }),
      ],
      { facet: "has_tracking", query: "1zaaa" },
    );
    expect(rows.map((r) => r.task.id)).toEqual(["a"]);
  });
});

describe("pinFirst (新建的待办排第一)", () => {
  const rows = ["a", "b", "c"].map((id) => ({ task: { id } }));
  it("moves the new task to the front and keeps the rest in order", () => {
    expect(pinFirst(rows, "c").map((r) => r.task.id)).toEqual(["c", "a", "b"]);
  });
  it("leaves the list alone when the task is already first or missing", () => {
    expect(pinFirst(rows, "a")).toBe(rows);
    expect(pinFirst(rows, "zzz")).toBe(rows);
  });
});

describe("taskSourceLabel", () => {
  it("shows words, not the API codes", () => {
    expect(taskSourceLabel("manual")).toBe("手动添加");
    expect(taskSourceLabel(undefined)).toBe("手动添加");
    expect(taskSourceLabel("review")).toBe("核实");
    expect(taskSourceLabel("imap")).toBe("邮件");
    expect(taskSourceLabel("notion_import")).toBe("Notion");
    expect(taskSourceLabel("webhook")).toBe("接口推送");
  });
});
