import { describe, expect, it } from "vitest";
import {
  BOARD_NAV_GROUPS,
  BOARD_VIEW_LABEL,
  ALL_NAV_ITEMS,
  DEFAULT_PINNED,
  SIDEBAR_GROUPS,
  SIDEBAR_TEMPLATE,
  canOpenView,
  groupItemsWithoutPinned,
  isGroupOpen,
  WORKSPACE_NAV_ITEMS,
  isBoardViewId,
  normalizePinned,
  togglePinnedView,
  withAiAssistantPin,
} from "../src/lib/boardNav.ts";

describe("boardNav", () => {
  it("covers home, the four primary workspace views, the calendar and the bill", () => {
    expect(WORKSPACE_NAV_ITEMS.map((i) => i.id)).toEqual([
      "home",
      "stock",
      "sales",
      "aiAssistant",
      "aiAnalysis",
      "tasks",
      "mail",
      "review",
      "trackWatch",
      "calendar",
      "ledger",
      "bill",
    ]);
    expect(BOARD_VIEW_LABEL.home).toBe("主界面");
    expect(BOARD_VIEW_LABEL.bill).toBe("账单");
    expect(BOARD_VIEW_LABEL.fx).toBe("汇率换算");
    expect(BOARD_VIEW_LABEL.trackWatch).toBe("物流动态检测");
    expect(BOARD_VIEW_LABEL.aiAnalysis).toBe("AI 分析");
    expect(BOARD_VIEW_LABEL.aiAssistant).toBe("AI 助手");
    expect(BOARD_VIEW_LABEL.mail).toBe("收到的邮件");
  });

  it("v3.15 收到的邮件排在核实队列前面，两处侧栏都是", () => {
    const logistics = SIDEBAR_GROUPS.find((g) => g.id === "logistics")!.items;
    expect(logistics.indexOf("mail")).toBe(logistics.indexOf("review") - 1);
  });

  it("exposes a fixed sidebar template with pinned/work/more slots", () => {
    expect(SIDEBAR_TEMPLATE.brand.product).toBe("物流进度");
    expect(SIDEBAR_TEMPLATE.sections.map((s) => s.id)).toEqual([
      "pinned",
      "work",
      "more",
    ]);
    expect(SIDEBAR_TEMPLATE.quickActions.map((a) => a.id)).toEqual([
      "home",
      "ledger",
    ]);
    const work = BOARD_NAV_GROUPS.find((g) => g.id === "work");
    expect(work?.kind).toBe("workspace");
  });

  it("validates view ids", () => {
    expect(isBoardViewId("home")).toBe(true);
    expect(isBoardViewId("ledger")).toBe(true);
    expect(isBoardViewId("nope")).toBe(false);
  });

  it("normalizes and toggles pinned views", () => {
    expect(normalizePinned(["tasks", "bogus", "tasks", "ledger"])).toEqual([
      "tasks",
      "ledger",
    ]);
    expect(DEFAULT_PINNED).toEqual(["home", "trackWatch", "aiAssistant"]);
    expect(togglePinnedView(["tasks"], "ledger")).toEqual([
      "tasks",
      "ledger",
    ]);
    expect(togglePinnedView(["tasks", "ledger"], "tasks")).toEqual(["ledger"]);
  });

  it("v3.1 five sidebar groups (进销存 first) cover every page exactly once", () => {
    expect(SIDEBAR_GROUPS.map((g) => g.label)).toEqual(["进销存", "采购与物流", "工作台", "费用", "管理"]);
    const all = SIDEBAR_GROUPS.flatMap((g) => g.items);
    expect(new Set(all).size).toBe(all.length);
    expect([...all].sort()).toEqual(ALL_NAV_ITEMS.map((i) => i.id).sort());
    expect(SIDEBAR_GROUPS.find((g) => g.id === "money")?.items).toEqual(["bill", "fx"]);
    expect(SIDEBAR_GROUPS.find((g) => g.id === "admin")?.items).toEqual(["tools", "settings"]);
  });

  it("v2.41.0 pinned pages are not repeated in their group", () => {
    const work = SIDEBAR_GROUPS.find((g) => g.id === "work")!;
    expect(groupItemsWithoutPinned(work.items, DEFAULT_PINNED)).toEqual(["tasks", "calendar", "aiAnalysis"]);
    expect(groupItemsWithoutPinned(work.items, [])).toContain("aiAssistant");
  });

  it("「收到的邮件」只给管理员：成员账号设成管理员的也算；还没问到角色时先列着，别的页面照旧", () => {
    expect(canOpenView("mail", "member")).toBe(false);
    expect(canOpenView("mail", "admin")).toBe(true);
    expect(canOpenView("mail")).toBe(true);
    expect(canOpenView("review", "member")).toBe(true);
  });

  it("v2.66.0 adds AI 助手 to saved pins right after 物流动态检测, or at the end", () => {
    expect(withAiAssistantPin(["home", "trackWatch", "ledger"])).toEqual(["home", "trackWatch", "aiAssistant", "ledger"]);
    expect(withAiAssistantPin(["ledger"])).toEqual(["ledger", "aiAssistant"]);
    expect(withAiAssistantPin(["aiAssistant", "home"])).toEqual(["aiAssistant", "home"]);
  });

  it("v2.41.0 group open: the active page's group, else remembered, else default", () => {
    const money = SIDEBAR_GROUPS.find((g) => g.id === "money")!;
    const work = SIDEBAR_GROUPS.find((g) => g.id === "work")!;
    expect(isGroupOpen(money, {}, "ledger")).toBe(false);
    expect(isGroupOpen(money, {}, "bill")).toBe(true);
    expect(isGroupOpen(money, { money: true }, "ledger")).toBe(true);
    expect(isGroupOpen(SIDEBAR_GROUPS[0]!, {}, "bill")).toBe(true);
    expect(isGroupOpen(work, { work: false }, "bill")).toBe(false);
    expect(isGroupOpen(work, { work: false }, "tasks")).toBe(true);
  });
});
