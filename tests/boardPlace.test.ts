import { describe, expect, it } from "vitest";
import { KEEP_PAGES, keepPages, nextPlace, readPlace, renameKept, sameSpot, spotKey, type KeptPage, type Place } from "../src/lib/boardPlace.ts";
import { markFreshPage, takeFreshPage } from "../src/lib/freshPage.ts";
import { presetStock, takeStockPreset } from "../src/lib/stockApi.ts";
import { presetMapPackage, takeMapPackage } from "../src/lib/mapNav.ts";
import { presetCalendarDay, takeCalendarDay } from "../src/lib/calendarNav.ts";
import { presetMail, takeMail, taskMailId } from "../src/lib/mailNav.ts";
import { presetSettingsSection, takeSettingsSection } from "../src/lib/settingsNav.ts";
import type { BoardViewId } from "../src/lib/boardNav.ts";

const home: Place = { view: "home", detailId: null, idx: 0, prev: null };
const at = (view: BoardViewId, detailId: string | null = null) => ({ view, detailId });
const DAY = "2026-12-22";
const visit = (list: KeptPage[], ...views: BoardViewId[]) => views.reduce((l, v) => keepPages(l, at(v), DAY), list);
const key = (list: KeptPage[], id: string) => list.find((p) => p.id === id)?.key;

describe("看板里的每一处", () => {
  it("记得从哪里来", () => {
    const fx = nextPlace(home, at("fx"));
    expect(fx).toEqual({ view: "fx", detailId: null, idx: 1, prev: at("home") });
    expect(nextPlace(fx, at("fx", "p1")).prev).toEqual(at("fx"));
  });

  it("存进浏览器历史再读出来不变；不认识的一律不要", () => {
    const p = nextPlace(home, at("home", "server-a-b"));
    expect(readPlace(structuredClone({ board: p }))).toEqual(p);
    for (const bad of [null, undefined, 3, {}, { board: null }, { board: { view: "nope", idx: 1 } }, { board: { view: "home", idx: -1 } }, { board: { view: "home" } }])
      expect(readPlace(bad)).toBeNull();
  });

  it("滚动位置：详情按单分开记，页面按页面记", () => {
    expect(spotKey(at("home"))).not.toBe(spotKey(at("home", "p1")));
    expect(spotKey(at("home", "p1"))).toBe(spotKey(at("ledger", "p1")));
    expect(sameSpot(at("home", "p1"), at("ledger", "p1"))).toBe(false);
  });
});

describe("去过的页面留在后台", () => {
  it("主界面 → 汇率 → 主界面：还是原来那一份", () => {
    const first = visit([], "home");
    const back = visit(first, "fx", "home");
    expect(key(back, "home")).toBe(key(first, "home"));
    expect(back.at(-1)?.id).toBe("home");
  });

  it("留在原地时列表不变", () => {
    const l = visit([], "home", "fx");
    expect(keepPages(l, at("fx"), DAY)).toBe(l);
  });

  it(`最多留 ${KEEP_PAGES} 页，拆掉最久没看的；主界面总留着`, () => {
    const l = visit([], "home", "stock", "sales", "ledger", "fx", "tasks", "bill");
    expect(l.map((p) => p.id)).toEqual(["home", "sales", "ledger", "fx", "tasks", "bill"]);
    expect(l).toHaveLength(KEEP_PAGES);
  });

  it("这一单换了编号（第一次填运单号）：还是同一份，不重新打开；别的不动", () => {
    const a = keepPages(visit([], "home", "ledger"), at("ledger", "none"), DAY);
    const renamed = renameKept(a, "none", "p1");
    expect(keepPages(renamed, at("ledger", "p1"), DAY)).toBe(renamed);
    expect(key(renamed, "detail")).toBe(key(a, "detail"));
    expect(renamed.filter((p) => p.id !== "detail")).toEqual(a.filter((p) => p.id !== "detail"));
    expect(renameKept(a, "other", "p1")).toEqual(a);
  });

  it("详情只留最近一单；同一单回来还是原来那份", () => {
    const a = keepPages(visit([], "home"), at("home", "p1"), DAY);
    const again = keepPages(visit(a, "fx"), at("home", "p1"), DAY);
    expect(key(again, "detail")).toBe(key(a, "detail"));
    const other = keepPages(again, at("home", "p2"), DAY);
    expect(other.filter((p) => p.id === "detail")).toHaveLength(1);
    expect(key(other, "detail")).not.toBe(key(a, "detail"));
  });

  it("带着目标去、隔了一天：重新打开", () => {
    const l = visit([], "stock", "home");
    const fresh = keepPages(l, at("stock"), DAY, true);
    expect(key(fresh, "stock")).not.toBe(key(l, "stock"));
    expect(new Set(fresh.map((p) => p.key)).size).toBe(fresh.length);
    const tomorrow = keepPages(l, at("home"), "2026-12-23");
    expect(tomorrow.map((p) => p.id)).toEqual(["home"]);
    expect(key(tomorrow, "home")).not.toBe(key(l, "home"));
  });
});

describe("带着目标跳过去", () => {
  it("只生效一次", () => {
    markFreshPage("fx");
    expect([takeFreshPage("fx"), takeFreshPage("fx")]).toEqual([true, false]);
  });

  it("收到的邮件：打开某一次拉的、某一封；取一次就清掉", () => {
    presetMail({ run: "r1" });
    expect(takeFreshPage("mail")).toBe(true);
    expect([takeMail(), takeMail()]).toEqual([{ run: "r1" }, {}]);
    presetMail({ id: "m1" });
    expect([takeFreshPage("mail"), takeMail()]).toEqual([true, { id: "m1" }]);
  });

  it("信上来的待办，点开就是那封信；别的待办不是", () => {
    expect(taskMailId({ objectType: "source_record", objectId: "m1" })).toBe("m1");
    expect(taskMailId({ objectType: "source_record", objectId: null })).toBeNull();
    expect(taskMailId({ objectType: "package", objectId: "p1" })).toBeNull();
  });

  it("库存、地图、日历、设置都会重新打开", () => {
    presetStock({} as Parameters<typeof presetStock>[0]);
    presetMapPackage("pkg");
    presetCalendarDay("2026-12-22");
    presetSettingsSection("ai" as Parameters<typeof presetSettingsSection>[0]);
    for (const v of ["stock", "transitMap", "calendar", "settings"] as const) expect(takeFreshPage(v), v).toBe(true);
    presetCalendarDay("not-a-day");
    expect(takeFreshPage("calendar")).toBe(false);
    void [takeStockPreset(), takeMapPackage(), takeCalendarDay(), takeSettingsSection()];
  });
});
