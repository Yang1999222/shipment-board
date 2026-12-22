/** v3 P5 AI 的页面部分：表格和出处、小结卡片正文、定价依据、选品表、压货清单（静态渲染，编造的数据）。 */
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { AiCite, ResultTable, StockInsights, SummaryView } from "../shared/contracts/aiStock.ts";
import { AiResultTable } from "../src/components/AiResultTable.tsx";
import { Answer } from "../src/components/AiChatParts.tsx";
import { ProfitTable, UnsoldList } from "../src/components/AiStockAdvice.tsx";
import { SummaryBody } from "../src/components/AiSummaryCard.tsx";
import { Advice, UnsoldNow } from "../src/components/MarketPricePanel.tsx";
import { splitCites } from "../src/lib/aiChat.ts";

const cites: AiCite[] = [
  { label: "卖出 1", kind: "sale", id: "id-1", text: "2026-12-20 闲鱼 DEMO 杯" }, { label: "卖出 3", kind: "sale", id: "id-3", text: "DEMO" }, { label: "件 2", kind: "unit", id: "u-2", text: "DEMO 灯" },
];
const labels = (t: string) => splitCites(t, cites).filter((x): x is AiCite => typeof x !== "string").map((x) => x.label);

describe("正文里的出处", () => {
  it("「卖出 1」「件 2」换成链接；数量和不认识的编号不动", () => {
    expect(labels("最赚的是卖出 1，其次卖出3；件 2 压着。")).toEqual(["卖出 1", "卖出 3", "件 2"]);
    expect(labels("一共卖出 3 笔，3 件 2 天没动，卖出 9，卖出 12，卖出 1 件")).toEqual([]);
    expect(splitCites("看卖出 1。", cites)).toEqual(["看", cites[0], "。"]);
    expect(splitCites("看卖出 1。", [])).toEqual(["看卖出 1。"]);
    const html = renderToStaticMarkup(h(Answer, { text: "**卖出 1** 最好，`卖出 1` 不换", cites: { list: cites, open: vi.fn() } }));
    expect(html.match(/<button/g)).toHaveLength(1);
    expect(html).toContain('title="2026-12-20 闲鱼 DEMO 杯"');
    expect(renderToStaticMarkup(h(Answer, { text: "看卖出 1" }))).not.toContain("<button");
  });
});

describe("回答里的表格", () => {
  const table: ResultTable = {
    title: "2026 年按品牌看利润", columns: [{ label: "品牌", kind: "text" }, { label: "件数", kind: "int" }, { label: "利润", kind: "profit" }, { label: "利润率", kind: "percent" }],
    rows: [{ cells: ["Acme <b>", 3, "120.50", 12.5], cites: ["卖出 1", "卖出 7"], citeTotal: 9 }, { cells: ["Birch", 1, null, null], cites: [], citeTotal: 0 }], total: ["合计", 4, "-5.00", null], more: 2, notes: ["另有 1 件没填成本"],
  };
  it("金额、百分比、不知道的写「—」；出处可点；没列全的写出来", () => {
    const html = renderToStaticMarkup(h(AiResultTable, { table, cites, onOpen: vi.fn() }));
    expect(html).toContain("Acme &lt;b&gt;");
    expect(html).toContain("¥120.50");
    expect(html).toContain("12.5%");
    expect(html).toContain("−¥5.00");
    expect(html).toContain("—");
    expect(html.match(/class="ai-cite"/g)).toHaveLength(1);
    expect(html).toContain("共 9 个");
    expect(html).toContain("还有 2 行没列出来；另有 1 件没填成本。");
  });
});

describe("小结、建议", () => {
  const base: SummaryView = { kind: "daily", period: "2026-12-22", content: "先处理 2 件。\n（由规则生成：还没有接入 AI）", model: null, reason: "还没有接入 AI", createdAt: "2026-12-22T00:05:00Z", facts: null };
  it("规则版标出来，原因只写一次；AI 写的标模型", () => {
    const html = renderToStaticMarkup(h(SummaryBody, { s: base }));
    expect(html.match(/还没有接入 AI/g)!.length).toBe(2); // 标签文字和 title
    expect(html).toContain("由规则生成");
    expect(html).toContain("12-22 08:05");
    expect(renderToStaticMarkup(h(SummaryBody, { s: { ...base, model: "anthropic:claude-haiku-5-5", reason: null, content: "好。" } }))).not.toContain("由规则生成");
  });
  it("定价：低于保本价明说，缺什么也写", () => {
    const html = renderToStaticMarkup(h(Advice, { a: { low: "80.00", high: "90.00", breakEven: "100.00", belowBreakEven: true, reasons: ["依据甲"], missing: ["没算运费"] } }));
    expect(html).toContain("卖了会亏");
    expect(html).toContain("依据甲");
    expect(html).toContain('data-missing="true"');
  });
  it("选品表：没填成本不写 0；压货没价写「给不出价」", () => {
    const d: StockInsights = {
      ok: true, dim: "brand", from: null, to: null, unsold: [],
      rows: [{ key: "a", name: "Acme", revenue: "100.00", profit: "20.00", margin: 20, pieces: 1, returned: 0, unknown: 0, avgDays: 3.5, combined: true, few: true }, { key: "b", name: "Birch", revenue: "0.00", profit: null, margin: null, pieces: 0, returned: 0, unknown: 2, avgDays: null, combined: false, few: true }],
      total: { revenue: "100.00", profit: "20.00", sales: 3, pieces: 1, returned: 0, unknown: 2 },
    };
    const html = renderToStaticMarkup(h(ProfitTable, { d }));
    for (const x of ["含组合", "样本少", "没填成本", "3.5 天", "另有 2 件没填成本"]) expect(html).toContain(x);
    expect(html).not.toContain("¥0.00");
    const row = { unitId: "u", name: "DEMO 壶", sku: null, pieces: 2, listedDays: 40, limit: 30, action: "cut" as const, listPrice: null, cost: null, target: null, ref: null, loss: null, conclusion: "建议降价，但给不出价", reasons: ["没填成本"] };
    const list = renderToStaticMarkup(h(UnsoldList, { rows: [row], onOpen: vi.fn(), onPrice: vi.fn() }));
    expect(list).toContain("DEMO 壶 × 2");
    expect(list).toContain("给不出价");
    // 先别降的：标题和说明都不提降价；「该卖多少钱」用同一句
    const hold = { ...row, action: "hold" as const, listPrice: "150.00", ref: "302.00", conclusion: "价格已经偏低：挂牌 ¥150.00，比参考价 ¥302.00 低，先别降，换渠道或重拍图片再试", reasons: ["上架 40 天没卖出"] };
    const held = renderToStaticMarkup(h(UnsoldList, { rows: [hold], onOpen: vi.fn(), onPrice: vi.fn() }));
    expect(held).toContain("<b>价格已经偏低</b>");
    expect(held).toContain(hold.conclusion);
    expect(held).not.toContain("降到");
    expect(renderToStaticMarkup(h(UnsoldNow, { rows: [hold] }))).toContain(`上架 40 天没卖出（2 件），${hold.conclusion}。`);
  });
});
