/** 汇率计算器的计算历史（v1.9.0）：纯函数。 */
import { describe, expect, it } from "vitest";
import { HISTORY_MAX, addHistory, historyTime, parseHistory, removeHistory, type FxHistoryEntry } from "../../src/lib/fxHistory.ts";

const calc = (over: Partial<Omit<FxHistoryEntry, "id" | "at">> = {}) => ({
  expr: "1980×3",
  from: "JPY",
  adjustments: [],
  steps: [],
  entered: "5940",
  final: "5940",
  cny: "282.5",
  ...over,
});

describe("fx history", () => {
  it("adds newest first and keeps at most HISTORY_MAX", () => {
    let list: FxHistoryEntry[] = [];
    for (let i = 0; i < HISTORY_MAX + 5; i++) list = addHistory(list, calc({ expr: String(i), final: String(i) }));
    expect(list).toHaveLength(HISTORY_MAX);
    expect(list[0].expr).toBe(String(HISTORY_MAX + 4));
    expect(new Set(list.map((e) => e.id)).size).toBe(HISTORY_MAX);
  });

  it("does not record the same result twice in a row (pressing = again)", () => {
    const one = addHistory([], calc());
    expect(addHistory(one, calc({ expr: "5940" }))).toBe(one);
    // 同样的数但换了币种或折扣，算新的一条
    expect(addHistory(one, calc({ from: "USD" }))).toHaveLength(2);
    expect(addHistory(one, calc({ adjustments: [{ kind: "discount", factor: "0.9" }] }))).toHaveLength(2);
  });

  it("removes one entry", () => {
    const list = addHistory(addHistory([], calc()), calc({ final: "1" }));
    expect(removeHistory(list, list[0].id).map((e) => e.final)).toEqual(["5940"]);
  });

  it("survives broken or hand-edited storage", () => {
    expect(parseHistory(null)).toEqual([]);
    expect(parseHistory("not json")).toEqual([]);
    expect(parseHistory('{"a":1}')).toEqual([]);
    const good = addHistory([], calc({ adjustments: [{ kind: "taxRefund", rate: "0.1", region: "JP" }] }));
    const raw = JSON.stringify([...good, { id: 1 }, { ...good[0], adjustments: [{ kind: "steal" }] }]);
    expect(parseHistory(raw)).toEqual(good);
  });

  it("formats times relative to today", () => {
    const now = new Date(2026, 11, 8, 15, 0);
    expect(historyTime(new Date(2026, 11, 8, 14, 5).toISOString(), now)).toBe("今天 14:05");
    expect(historyTime(new Date(2026, 11, 7, 9, 30).toISOString(), now)).toBe("昨天 09:30");
    expect(historyTime(new Date(2026, 11, 3, 18, 0).toISOString(), now)).toBe("12/3 18:00");
    expect(historyTime(new Date(2025, 11, 3, 18, 0).toISOString(), now)).toBe("2025/12/3");
    expect(historyTime("garbage", now)).toBe("");
  });
});
