/** v2.60.0 AI 分析页的纯函数：柱状图比例、占比、出处角标、会话分组、导出、固定。 */
import { describe, expect, it } from "vitest";
import {
  citeSegments,
  groupSessions,
  sessionMarkdown,
  share,
  titleOf,
  togglePin,
  trendBars,
  type AnalysisData,
  type AnalysisSession,
} from "../src/lib/aiAnalysis.ts";

const data: AnalysisData = {
  days: 30,
  groupBy: "forwarder",
  amounts: true,
  rows: [
    { label: "MyUS", orders: 5, packages: 5, cny: 2930 },
    { label: "其他", orders: 4, packages: 3, cny: 1932 },
  ],
  total: { orders: 9, packages: 8, cny: 4862, uncounted: 0 },
  trend: {
    unit: "week",
    buckets: [
      { label: "第 1 周", range: "11-18–11-24", orders: 2, cny: 980 },
      { label: "第 2 周", range: "11-25–12-01", orders: 3, cny: 1640 },
      { label: "第 3 周", range: "12-02–12-08", orders: 0, cny: 0 },
    ],
  },
};

const session = (id: string, updatedAt: string, title = id): AnalysisSession => ({ id, title, model: null, createdAt: updatedAt, updatedAt, messages: [], data: {} });

describe("AI 分析页", () => {
  it("柱状图按金额算比例（最高 = 1），没有金额按单数；占比一位小数", () => {
    const bars = trendBars(data);
    expect(bars.map((b) => [b.text, b.ratio])).toEqual([
      ["980", 980 / 1640],
      ["1,640", 1],
      ["0", 0],
    ]);
    const noMoney = trendBars({ ...data, amounts: false, trend: { unit: "week", buckets: data.trend.buckets.map((b) => ({ ...b, cny: null })) } });
    expect(noMoney.map((b) => b.text)).toEqual(["2 单", "3 单", "0 单"]);
    expect(share(2930, 4862)).toBe("60.3%");
    expect(share(1, 0)).toBe("0%");
  });

  it("出处角标：完整单号后面加 [n]，长的单号先认，不会认半截", () => {
    const segs = citeSegments("DEMO-INT-6083 停滞，DEMO-US-2215 已签收；DEMO-US-22150 不算", ["DEMO-INT-6083", "DEMO-US-2215"]);
    expect(segs).toEqual([
      { text: "DEMO-INT-6083" },
      { text: "", cite: 1 },
      { text: " 停滞，DEMO-US-2215" },
      { text: "", cite: 2 },
      { text: " 已签收；DEMO-US-22150 不算" },
    ]);
    expect(citeSegments("没有单号", [])).toEqual([{ text: "没有单号" }]);
  });

  it("会话：今天 / 本周 / 更早分组、按时间倒序、可搜索；标题取前 24 个字", () => {
    const now = Date.parse("2026-12-17T10:00:00+08:00");
    const list = [
      session("a", "2026-12-17T09:00:00+08:00", "最近 30 天买了什么"),
      session("b", "2026-12-14T09:00:00+08:00", "12 月关税估算"),
      session("c", "2026-11-01T09:00:00+08:00", "MyUS 清关时长对比"),
      session("d", "2026-12-17T08:00:00+08:00", "Fitbit 为什么这么慢"),
    ];
    expect(groupSessions(list, "", now).map((g) => [g.label, g.items.map((s) => s.id)])).toEqual([
      ["今天", ["a", "d"]],
      ["本周", ["b"]],
      ["更早", ["c"]],
    ]);
    expect(groupSessions(list, "myus", now).map((g) => g.items.map((s) => s.id))).toEqual([["c"]]);
    expect(titleOf("  最近 30 天买了什么，按转运商汇总，顺便看看哪些包裹停更了  ")).toBe("最近 30 天买了什么，按转运商汇总，顺便看看哪…");
  });

  it("导出 Markdown：问题、表格、回答、引用单号；固定最多 6 条、再点取消", () => {
    const s: AnalysisSession = {
      ...session("x", "2026-12-17T09:00:00+08:00", "最近 30 天"),
      messages: [
        { id: "q1", role: "user", content: "最近 30 天买了什么", at: "2026-12-17T01:00:00Z" },
        { id: "a1", role: "assistant", content: "主要在 MyUS。", at: "2026-12-17T01:00:05Z", model: "anthropic:claude-opus-5-5", fallbackFrom: null, refs: [{ packageId: "p", trackingNo: "DEMO-INT-6083", label: "Acme", stage: "运输中" }], actions: [], actionState: {}, tools: [] },
      ],
      data: { a1: data },
    };
    const md = sessionMarkdown(s);
    expect(md).toContain("## 问：最近 30 天买了什么");
    expect(md).toContain("| MyUS | 5 | 5 | 2,930 |");
    expect(md).toContain("| 合计 | 9 | 8 | 4,862 |");
    expect(md).toContain("引用运单：[1] DEMO-INT-6083");
    const pin = (id: string) => ({ id, sessionId: "x", title: id, text: "", data: null, at: "" });
    let pins = ["1", "2", "3", "4", "5", "6"].reduce((l, id) => togglePin(l, pin(id)), [] as ReturnType<typeof pin>[]);
    pins = togglePin(pins, pin("7"));
    expect(pins.map((p) => p.id)).toEqual(["7", "6", "5", "4", "3", "2"]);
    expect(togglePin(pins, pin("5")).map((p) => p.id)).toEqual(["7", "6", "4", "3", "2"]);
  });
});
