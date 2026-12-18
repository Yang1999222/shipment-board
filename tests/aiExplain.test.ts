/** v2.54.0 运单 AI 解读：事件编号、回复解析、引用校验。 */
import { describe, expect, it } from "vitest";
import { eventKey, extractJson, normalizeRef, numberEvents, parseExplain, shanghaiToIso, stripInlineRefs } from "../src/lib/aiExplain.ts";

const reply = (over: Record<string, unknown> = {}) =>
  JSON.stringify({
    status: { text: "包裹在 Demo 口岸清关中，已 72 小时无新轨迹。[事件 3]", refs: ["事件 3", "[事件3]"] },
    judgement: { text: "比渠道中位数慢。", refs: ["渠道统计", "事件 99", "瞎编"] },
    next: { text: "放行后 1–2 天派送。", refs: ["预计送达"] },
    advice: { text: "再等 24 小时。", refs: [] },
    task: { suggest: true, title: "联系 Demo 转运客服", dueAt: "2026-12-15 18:00" },
    ...over,
  });

describe("运单 AI 解读 · 纯函数", () => {
  it("事件按时间从旧到新编号，去重规则和时间线一致", () => {
    const evs = [
      { occurredAt: "2026-12-11T00:40:00.000Z", summary: "进口清关处理中" },
      { occurredAt: "2026-12-05T01:12:00.000Z", summary: "揽收" },
      { occurredAt: "2026-12-05T01:12:00.000Z", summary: "揽收" },
      { occurredAt: new Date("2026-12-09T06:15:00.000Z"), summary: null, rawText: "已交航" },
    ];
    const n = numberEvents(evs);
    expect(n.map((e) => [e.n, e.title])).toEqual([
      [1, "揽收"],
      [2, "已交航"],
      [3, "进口清关处理中"],
    ]);
    expect(n[2]!.key).toBe(eventKey(evs[0]!));
    expect(n[1]!.key).toBe("2026-12-09T06:15:00.000Z|已交航");
  });

  it("引用：统一写法，超出范围和不认识的丢掉", () => {
    expect(normalizeRef("[事件7]", 7)).toBe("事件 7");
    expect(normalizeRef("【事件 2】", 7)).toBe("事件 2");
    expect(normalizeRef("事件 8", 7)).toBeNull();
    expect(normalizeRef("事件 0", 7)).toBeNull();
    expect(normalizeRef("渠道统计", 7)).toBe("渠道统计");
    expect(normalizeRef("网上查的", 7)).toBeNull();
  });

  it("解析回复：四段齐全、引用去重、待办时间按北京时间", () => {
    const c = parseExplain(reply(), 3)!;
    expect(c.status.refs).toEqual(["事件 3"]);
    expect(c.judgement.refs).toEqual(["渠道统计"]);
    expect(c.next.refs).toEqual(["预计送达"]);
    expect(c.task).toEqual({ title: "联系 Demo 转运客服", dueAt: "2026-12-15T10:00:00.000Z" });
    expect(stripInlineRefs(c.status.text)).toBe("包裹在 Demo 口岸清关中，已 72 小时无新轨迹。");
  });

  it("容忍 ```json 包裹和前后多余的话；缺段或不是 JSON 返回 null", () => {
    expect(parseExplain("```json\n" + reply() + "\n```", 3)).not.toBeNull();
    expect(parseExplain("好的，结果如下：" + reply() + " 以上。", 3)).not.toBeNull();
    expect(parseExplain(reply({ advice: { text: "", refs: [] } }), 3)).toBeNull();
    expect(parseExplain("不是 JSON", 3)).toBeNull();
    expect(extractJson("[1,2]")).toEqual([1, 2]);
  });

  it("不建议待办时 task 是 null；时间格式不对时只留标题", () => {
    expect(parseExplain(reply({ task: { suggest: false, title: "", dueAt: "" } }), 3)!.task).toBeNull();
    expect(parseExplain(reply({ task: { suggest: true, title: "看一下", dueAt: "明天" } }), 3)!.task).toEqual({ title: "看一下", dueAt: null });
    expect(shanghaiToIso("2026-01-01 08:00")).toBe("2026-01-01T00:00:00.000Z");
  });
});
