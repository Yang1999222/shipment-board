/** v3 P5 小结的纯函数（R5.1）：北京零点、跨年的周、到点判断、规则版、模型数字核对。 */
import { describe, expect, it } from "vitest";
import type { SummaryFacts } from "../../shared/contracts/aiStock.ts";
import { chineseNumber, currentSlot, dueSlots, isoWeek, moneyText, ruleText, summaryName, ungroundedNumber, wrongAdvice } from "../../shared/domain/aiSummary.ts";

const at = (bj: string) => Date.parse(`${bj}:00+08:00`);
const on = { daily: true, weekly: true };

const facts: SummaryFacts = {
  v: 1, kind: "daily", period: "2026-12-22", day: "2026-12-22", from: "2026-12-21", to: "2026-12-21", todoTotal: 7,
  todos: [{ kind: "stale", label: "物流停更", count: 2 }, { kind: "arriving", label: "今天明天到", count: 0 }, { kind: "check", label: "需验货", count: 0 }, { kind: "unlisted", label: "到手没上架", count: 5 }, { kind: "unsold", label: "压货", count: 0 }, { kind: "toship", label: "待发货", count: 0 }],
  capital: { transit: "1200.00", warehouse: "0.00", inhand: "3456.78", total: "4656.78" }, uncosted: 3, capitalChange: { since: "2026-12-21", amount: "-320.50" },
  profit: { from: "2026-12-21", to: "2026-12-21", expected: "88.00", realized: "-12.34", loss: "12.34", revenue: "300.00", sales: 2, pieces: 4, returned: 1, unknown: 0 },
  month: { month: "2026-12", expected: "188.00", realized: "15234.00", unknown: 1 },
  unsold: { count: 6, top: [{ unitId: "u1", title: "DEMO 65W 充电器", pieces: 1, days: 45, limit: 30, action: "cut", target: "99.00", listPrice: "110.00", ref: null, loss: null, conclusion: "建议降价到 ¥99.00" }] },
  logistics: { stale: 2, flagged: 0, top: [{ packageId: "p1", orderId: "o1", title: "DEMO 杯子", days: 9 }] },
  topBrands: [],
};

describe("哪一份、到没到点", () => {
  it("按北京日期换天，不按 UTC", () => {
    expect(currentSlot("daily", at("2026-12-22T23:59"))).toMatchObject({ period: "2026-12-22", from: "2026-12-21", to: "2026-12-21" });
    expect(currentSlot("daily", at("2026-12-23T00:00"))).toMatchObject({ period: "2026-12-23", from: "2026-12-22" });
  });
  it("跨年的周算到周四所在的年", () => {
    expect(isoWeek("2026-12-28")).toBe("2026-W53");
    expect(isoWeek("2027-01-03")).toBe("2026-W53");
    expect(isoWeek("2027-01-04")).toBe("2027-W01");
    expect(isoWeek("2025-12-29")).toBe("2026-W01");
    expect(currentSlot("weekly", at("2027-01-04T09:00"))).toMatchObject({ period: "2026-W53", from: "2026-12-28", to: "2027-01-03", day: "2027-01-04" });
    expect(currentSlot("weekly", at("2027-01-03T23:00"))).toMatchObject({ period: "2026-W52", from: "2026-12-21", to: "2026-12-27" });
  });
  it("首页的名字：不是今天的那份不叫「今日」", () => {
    const name = (kind: "daily" | "weekly", period: string) => summaryName({ kind, period }, "2026-12-23");
    expect([name("daily", "2026-12-23"), name("daily", "2026-12-22"), name("weekly", "2026-W51")]).toEqual(["今日", "12 月 22 日", "上周"]);
  });
  it("8 点前不出；周一 8 点前不出周报；其他日子可以补上周的；关掉的不出", () => {
    const kinds = (bj: string, o = on) => dueSlots(at(bj), o).map((s) => `${s.kind}:${s.period}`);
    expect(kinds("2026-12-21T07:59")).toEqual([]);
    expect(kinds("2026-12-21T08:00")).toEqual(["weekly:2026-W51", "daily:2026-12-21"]);
    expect(kinds("2026-12-23T07:00")).toEqual(["weekly:2026-W51"]);
    expect(kinds("2026-12-23T09:00", { daily: true, weekly: false })).toEqual(["daily:2026-12-23"]);
    expect(kinds("2026-12-23T09:00", { daily: false, weekly: false })).toEqual([]);
  });
});

describe("规则版", () => {
  it("只列有数的；金额、变化、没填成本都写出来；自己也过得了核对", () => {
    const t = ruleText(facts);
    expect(t).toContain("要处理 7 件：物流停更 2、到手没上架 5。");
    expect(t).toContain("占用资金 ¥4,656.78");
    expect(t).toContain("比 12 月 21 日少 ¥320.50");
    expect(t).toContain("另有 3 件没填成本");
    expect(t).toContain("已实现利润 −¥12.34");
    expect(t).toContain("DEMO 65W 充电器（上架 45 天，建议降价到 ¥99.00）");
    expect(ungroundedNumber(t.replace("已实现利润 −¥12.34", "亏了 ¥12.34"), facts, true)).toBeNull();
    expect(ruleText({ ...facts, todoTotal: 0, unsold: { count: 0, top: [] }, logistics: { stale: 0, flagged: 0, top: [] } })).toContain("没有要处理的。");
    expect(moneyText({ ...facts, capitalChange: null })).not.toContain("比 ");
  });
});

describe("核对模型写的数字", () => {
  const ok = (t: string, money = true) => expect(ungroundedNumber(t, facts, money), t).toBeNull();
  const bad = (t: string, money = true) => expect(ungroundedNumber(t, facts, money), t).not.toBeNull();
  it("事实里有的放过", () => {
    ok("今天先处理 7 件，其中 5 件还没上架，2 个包裹停更。");
    ok("占用资金 ¥4,656.78，比 12 月 21 日少了 ¥320.50。");
    ok("占用资金约 4657 元。");
    ok("本月已实现约 1.5 万元。");
    ok("DEMO 65W 充电器上架 45 天了，建议降到 99 元。");
    ok("昨天亏了 12.34 元。");
    ok("还有七件要处理，两个包裹停更。");
    ok("DEMO 杯子 9 天没更新，超过 48 小时了。");
  });
  it("编的、错位的、自己算的都不行", () => {
    bad("今天要处理 8 件。");
    bad("占用资金 ¥4,666.78。");
    bad("压货 45 件。"); // 45 是天数
    bad("DEMO 杯子 6 天没更新。"); // 6 是件数
    bad("昨天赚了 12.34 元。"); // 账上是亏的
    bad("利润率 12%。");
    bad("占了三成资金。");
    bad("还有八件要处理。");
    bad("12 月 25 日再看。");
    bad("本月已实现 1.6 万元。");
  });
  it("数在账上、说的却是另一项，也不行", () => {
    const f: SummaryFacts = {
      ...facts, todoTotal: 9, uncosted: 0, profit: { ...facts.profit, sales: 1, pieces: 1, returned: 0, realized: "50.00", loss: "0.00", expected: "0.00", revenue: "300.00" },
      todos: facts.todos.map((t) => ({ ...t, count: { stale: 2, unlisted: 4, toship: 3 }[t.kind as string] ?? 0 })),
      month: { month: "2026-12", expected: "188.00", realized: "880.00", unknown: 0 },
    };
    const good = (t: string) => expect(ungroundedNumber(t, f, true), t).toBeNull();
    const wrong = (t: string) => expect(ungroundedNumber(t, f, true), t).not.toBeNull();
    wrong("昨天卖出 9 笔，生意不错。"); // 9 是要处理的
    wrong("昨天赚了 ¥4,656.78。"); // 占用资金
    wrong("昨天赚了 ¥880。"); // 本月的
    wrong("本月已实现 ¥188。"); // 预计的
    wrong("昨天赚了 4656.78。"); // 没写单位
    wrong("占用资金 ¥1,200（在途 ¥4,656.78）。");
    wrong("压货 4 件。");
    wrong("今天要处理 9 件，其中 9 件还没上架。");
    wrong("昨天亏了 ¥50。"); // 账上是赚的
    wrong("占用资金比昨天多了 ¥320.50。"); // 是少了
    wrong("DEMO 杯子上架 9 天了。"); // 是 9 天没更新
    good("昨天卖出 1 笔，赚了 ¥50，收入 ¥300。本月已实现 ¥880，预计还有 ¥188。");
    good("占用资金 ¥4,656.78，其中在途 ¥1,200、在手 ¥3,456.78，比昨天少了 ¥320.50。");
    good("今天要处理 9 件：4 件还没上架，3 笔已卖出待发货，卖出的 3 笔还没发货，2 个包裹停更。");
    good("压货 6 件，最久的 DEMO 65W 充电器上架 45 天，建议降到 ¥99；DEMO 杯子 9 天没更新。");
    const g: SummaryFacts = { ...f, todoTotal: 11, todos: f.todos.map((t) => ({ ...t, count: { stale: 2, arriving: 5, check: 4 }[t.kind as string] ?? 0 })), logistics: { ...f.logistics, stale: 2 } };
    for (const t of ["先处理停更的 2 件和今明到货的 5 件。", "停更 2 件加上今天送达 5 件要盯着。", "5 件到货以后先验货，另有 4 件待验货。", "停更的 2 件和待验货的 4 件先处理。"]) expect(ungroundedNumber(t, g, true), t).toBeNull();
    for (const t of ["今明到货 2 件。", "待验货 5 件。", "停更的 5 件和今明到货的 2 件先处理。"]) expect(ungroundedNumber(t, g, true), t).not.toBeNull();
    good("至少先把 DEMO 65W 充电器降到 ¥99。");
  });
  it("没给金额时，正文一提钱就不行", () => {
    ok("先处理 5 件没上架的。", false);
    bad("占用资金 ¥4,656.78。", false);
    bad("大概几百元。", false);
  });
  it("中文数字", () => {
    expect([chineseNumber("二十三"), chineseNumber("十"), chineseNumber("一千二百"), chineseNumber("两万"), chineseNumber("一百零五")]).toEqual([23, 10, 1200, 20_000, 105]);
  });
});

describe("压货的做法", () => {
  const item = { unitId: "u", pieces: 1, days: 45, limit: 30, listPrice: "150.00", ref: "302.00", target: null, loss: null };
  const hold = { ...item, title: "DEMO 壶", action: "hold" as const, loss: "50.00", conclusion: "价格已经偏低：挂牌 ¥150.00，比参考价 ¥302.00 低，先别降，换渠道或重拍图片再试；按挂牌价卖一件亏 ¥50.00" };
  const cut = { ...item, title: "DEMO 灯", action: "cut" as const, target: "135.00", conclusion: "建议降价到 ¥135.00" };
  const of = (...top: SummaryFacts["unsold"]["top"]): SummaryFacts => ({ ...facts, unsold: { count: top.length, top } });
  it("先别降的写成降价、清货不行；没到清货线的写清货不行；照结论写的行", () => {
    for (const t of ["DEMO 壶建议降价。", "压货的先降价处理。", "DEMO 壶可以清仓了", "再降价试试"]) expect(wrongAdvice(t, of(hold)), t).not.toBeNull();
    for (const t of ["DEMO 壶先别降价，换个渠道。", "DEMO 壶不要急着降价", "没到清货的时候", "DEMO 壶价格已经偏低，重拍图片。"]) expect(wrongAdvice(t, of(hold)), t).toBeNull();
    expect(wrongAdvice("DEMO 灯降到 ¥135；DEMO 壶先别降。", of(hold, cut))).toBeNull();
    expect(wrongAdvice("DEMO 灯先别动；DEMO 壶降价。", of(hold, cut))).toBe("降价");
    expect(wrongAdvice("DEMO 灯清货。", of(hold, cut))).toBe("清货");
    expect(wrongAdvice("DEMO 灯清货，会亏。", of({ ...cut, action: "clear" }))).toBeNull();
    expect(wrongAdvice("建议降价", of())).toBeNull();
  });
  it("挂牌价、参考价、亏多少都核对：对得上的行，张冠李戴的不行", () => {
    const f = of(hold);
    expect(ungroundedNumber(hold.conclusion, f, true)).toBeNull();
    expect(ruleText(f)).toContain(`DEMO 壶（上架 45 天，${hold.conclusion}）`);
    for (const t of ["挂牌 ¥302", "参考价 ¥150", "卖一件亏 ¥150", "昨天亏了 ¥50", "降到 ¥135"]) expect(ungroundedNumber(t, f, true), t).not.toBeNull();
  });
});
