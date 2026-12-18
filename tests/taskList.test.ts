/** v2.10.0 待办事情清单：视图、日期显示、标签。 */
import { describe, expect, it } from "vitest";
import { dueFromDate, formatTaskDay, isDueByToday, rowsForView, taskBadge, viewCounts } from "../src/lib/taskList.ts";
import type { ApiTask } from "../src/lib/tasksApi.ts";
import type { Shipment } from "../src/types.ts";

// 2026-12-10 12:00 Asia/Shanghai
const NOW = Date.parse("2026-12-10T04:00:00Z");
const task = (id: string, dueAt: string | null, over: Partial<ApiTask> = {}): ApiTask =>
  ({ id, type: "manual", title: id, objectType: null, objectId: null, dueAt, status: "open", source: "manual", sourceRecordId: null, createdAt: "2026-12-01T00:00:00Z", completedAt: null, ...over }) as ApiTask;

describe("待办事情清单 · 视图", () => {
  const open = [
    task("today", "2026-12-10T10:00:00Z"),
    task("late", "2026-12-08T02:00:00Z"),
    task("later", "2026-12-12T02:00:00Z"),
    task("none", null),
  ];
  const done = [task("d", "2026-12-10T02:00:00Z", { status: "done", completedAt: "2026-12-10T04:36:00Z" })];

  it("今天 = due today or overdue (Shanghai days), plus today's completed", () => {
    expect(isDueByToday(open[0]!, NOW)).toBe(true);
    expect(isDueByToday(open[1]!, NOW)).toBe(true);
    expect(isDueByToday(open[2]!, NOW)).toBe(false);
    expect(isDueByToday(open[3]!, NOW)).toBe(false);
    // 23:30 Shanghai on the 10th is still today
    expect(isDueByToday(task("x", "2026-12-10T15:30:00Z"), NOW)).toBe(true);
    expect(isDueByToday(task("x", "2026-12-10T16:30:00Z"), NOW)).toBe(false);
    expect(viewCounts(open, done, NOW)).toEqual({ all: 5, today: 3, pending: 4, completed: 1 });
  });

  it("each view shows the right groups", () => {
    expect(rowsForView("pending", open, done, NOW)).toEqual({ open, done: [] });
    expect(rowsForView("completed", open, done, NOW)).toEqual({ open: [], done });
    expect(rowsForView("today", open, done, NOW).open.map((t) => t.id)).toEqual(["today", "late"]);
    expect(rowsForView("all", open, done, NOW).open).toHaveLength(4);
  });
});

describe("待办事情清单 · 日期", () => {
  it("今天 / 明天 / 昨天 MM-DD, other dates, 未设置; time only when it means something", () => {
    expect(formatTaskDay(null, NOW)).toBe("未设置");
    expect(formatTaskDay("bad", NOW)).toBe("未设置");
    expect(formatTaskDay("2026-12-10T15:59:00Z", NOW)).toBe("今天 12-10");
    expect(formatTaskDay("2026-12-10T02:30:00Z", NOW)).toBe("今天 12-10 10:30");
    expect(formatTaskDay("2026-12-11T15:59:00Z", NOW)).toBe("明天 12-11");
    expect(formatTaskDay("2026-12-08T16:00:00Z", NOW)).toBe("昨天 12-09");
    expect(formatTaskDay("2026-12-12T15:59:00Z", NOW)).toBe("12-12");
    expect(formatTaskDay("2027-01-03T15:59:00Z", NOW)).toBe("2027-01-03");
  });

  it("a date-only new task is due at 23:59 Shanghai", () => {
    expect(dueFromDate("2026-12-12")).toBe("2026-12-12T15:59:00.000Z");
    expect(dueFromDate("")).toBeNull();
    expect(dueFromDate("12/12")).toBeNull();
  });
});

describe("待办事情清单 · 标签", () => {
  const ship = (eventAt: string, over: Partial<Shipment> = {}) =>
    ({ id: "s", pageId: "s", status: "运输中", trackingNo: "DEMO-1", eventAt, ...over }) as Shipment;

  it("stalled parcel first, then overdue, then type; manual has none", () => {
    expect(taskBadge(task("a", null), "手动", ship("2026-12-07T04:00:00Z"), NOW)).toEqual({ text: "停更 72 小时", tone: "amber", icon: "clock" });
    expect(taskBadge(task("a", null), "手动", ship("2026-12-07T04:00:00Z", { status: "已签收", filterTag: "done" }), NOW)).toBeNull();
    expect(taskBadge(task("a", "2026-12-09T00:00:00Z"), "手动", ship("2026-12-10T03:00:00Z"), NOW)).toEqual({ text: "已逾期", tone: "amber" });
    expect(taskBadge(task("a", null, { type: "pickup" }), "待取件", undefined, NOW)).toEqual({ text: "待取件", tone: "teal" });
    expect(taskBadge(task("a", null, { type: "customs" }), "待清关", undefined, NOW)?.tone).toBe("amber");
    expect(taskBadge(task("a", null, { type: "review" }), "缺单号", undefined, NOW)).toEqual({ text: "缺单号", tone: "neutral" });
    expect(taskBadge(task("a", null), "手动", undefined, NOW)).toBeNull();
  });
});
