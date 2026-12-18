/** v2.57.0 世界时间：时区和夏令时、和北京比前一天、工作 / 深夜 / 仓库开门倒计时、关联城市、设置。 */
import { describe, expect, it } from "vitest";
import {
  addCity,
  associations,
  baseText,
  chipText,
  cityById,
  cityRow,
  cityStatus,
  DEFAULT_CITIES,
  diffText,
  isDst,
  minutesToOpen,
  moveCity,
  normalizePrefs,
  removeCity,
  utcText,
  visibleCities,
  zoned,
} from "../src/lib/worldClock.ts";

// 设计稿的基准：北京 2026-12-14 周一 10:20
const T = Date.UTC(2026, 11, 14, 2, 20);
const row = (id: string, ms = T, opt = {}) => cityRow(cityById(id)!, ms, opt);

describe("世界时间", () => {
  it("和设计稿一致：特拉华前一天 21:20、仓库 11 小时 40 分后开门；悉尼夏令时 UTC+11", () => {
    expect(chipText(cityById("beijing")!, T)).toBe("北京 10:20 周一");
    expect(baseText(T)).toBe("以北京时间 12-14 周一 10:20 为基准");
    expect(row("beijing")).toMatchObject({ time: "10:20", date: "12-14 周一", diff: "基准", status: { text: "本地" }, dayRel: 0, zone: "UTC+8", day: true });
    expect(row("delaware")).toMatchObject({
      time: "21:20",
      date: "12-13 周日",
      dayRel: -1,
      zone: "UTC−5",
      dst: false,
      diff: "−13 小时",
      day: false,
      notes: ["MyUS 美国仓"],
      status: { text: "仓库已下班 · 11 小时 40 分后开门", tone: "off" },
    });
    expect(row("losangeles")).toMatchObject({ time: "18:20", dayRel: -1, diff: "−16 小时" });
    expect(row("london")).toMatchObject({ time: "02:20", diff: "−8 小时", status: { text: "深夜" } });
    expect(row("frankfurt")).toMatchObject({ time: "03:20", diff: "−7 小时", status: { text: "深夜" } });
    expect(row("tokyo")).toMatchObject({ time: "11:20", diff: "+1 小时", status: { text: "工作时间" } });
    expect(row("sydney")).toMatchObject({ time: "13:20", zone: "UTC+11", dst: true, diff: "+3 小时", status: { text: "工作时间" } });
  });

  it("夏天：特拉华 UTC−4 夏令时、悉尼 UTC+10；后一天", () => {
    const S = Date.UTC(2026, 6, 1, 15, 0); // 北京 7-1 23:00
    expect(zoned("America/New_York", S).offsetMin).toBe(-240);
    expect(isDst("America/New_York", S)).toBe(true);
    expect(row("sydney", S)).toMatchObject({ zone: "UTC+10", dst: false, time: "01:00", date: "07-02 周四", dayRel: 1, diff: "+2 小时" });
    expect(utcText(330)).toBe("UTC+5:30");
    expect(diffText(-150)).toBe("−2.5 小时");
    expect(diffText(0)).toBe("同一时间");
  });

  it("状态：周末、还没上班、已下班；仓库周五晚上要等到周一", () => {
    const z = (wd: number, hh: number, mm = 0) => ({ y: 2026, mo: 1, d: 1, hh, mm, wd, offsetMin: 0 });
    expect(cityStatus(z(6, 12), {}).text).toBe("周末");
    expect(cityStatus(z(2, 7), {}).text).toBe("还没上班");
    expect(cityStatus(z(2, 19), {}).text).toBe("已下班");
    expect(cityStatus(z(2, 23, 30), {}).text).toBe("深夜");
    expect(cityStatus(z(3, 10), { warehouse: true }).text).toBe("仓库工作时间");
    expect(minutesToOpen(z(5, 18), { start: 9, end: 18 })).toBe(2 * 1440 + 15 * 60);
    expect(cityStatus(z(2, 8, 30), { warehouse: true }).text).toBe("仓库已下班 · 30 分后开门");
    expect(cityStatus(z(2, 9), { warehouse: true, work: { start: 10, end: 19 } }).text).toBe("仓库已下班 · 1 小时 0 分后开门");
  });

  it("关联城市：仓库按城市、再按国家；平台按国家；美国平台不猜", () => {
    const a = associations(
      [
        { name: "Demo 波特兰仓", city: "Portland, OR", country: "美国", active: true },
        { name: "Demo 日本仓", city: "", country: "日本", active: true },
        { name: "停用仓", city: "Seoul", country: "韩国", active: false },
        { name: "Demo 美国仓", city: "Somewhere", country: "美国", active: true },
      ],
      ["日本亚马逊", "英国直邮", "美国亚马逊", "日本亚马逊"],
    );
    expect([...a.keys()].sort()).toEqual(["london", "portland", "tokyo"]);
    expect(a.get("tokyo")).toEqual({ notes: ["Demo 日本仓", "日本发货地"], warehouse: true });
    expect(a.get("london")).toEqual({ notes: ["英国发货地"], warehouse: false });
    expect(row("portland", T, { warehouse: true }).status.tone).toBe("off");
  });

  it("设置：默认 7 城、坏数据回默认；增删、自动加入删掉后不再加、拖动排序、基准不能删", () => {
    const p = normalizePrefs(null);
    expect(p.cities).toEqual(DEFAULT_CITIES);
    expect(normalizePrefs({ cities: ["tokyo", "nope"], work: { start: 20, end: 8 }, pinned: "x" })).toMatchObject({ cities: ["beijing", "tokyo"], work: { start: 9, end: 18 }, pinned: "beijing" });
    const assoc = new Map([["portland", {}], ["tokyo", {}]]);
    expect(visibleCities(p, assoc).filter((x) => x.auto).map((x) => x.id)).toEqual(["portland"]);
    const r = removeCity({ ...p, pinned: "portland" }, "portland");
    expect(visibleCities(r, assoc).some((x) => x.id === "portland")).toBe(false);
    expect(r.pinned).toBe("beijing");
    expect(removeCity(p, "beijing")).toBe(p);
    expect(addCity(r, "portland").removed).not.toContain("portland");
    expect(addCity(p, "tokyo")).toBe(p);
    const shown = visibleCities(p, assoc).map((x) => x.id);
    expect(moveCity(p, shown, "sydney", "delaware").cities.slice(0, 3)).toEqual(["beijing", "sydney", "delaware"]);
    expect(moveCity(p, shown, "beijing", "london").cities.slice(0, 4)).toEqual(["delaware", "losangeles", "london", "beijing"]);
    expect(moveCity(p, shown, "portland", "tokyo").cities).toContain("portland");
  });
});
