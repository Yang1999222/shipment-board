/** v2.55.0 AI 对话抽屉：回答排版、快捷键、发给服务端的历史；v2.56.0 查询条、引用运单（会话见 aiSessions.test.ts）。 */
import { describe, expect, it } from "vitest";
import {
  historyOf,
  isChatShortcut,
  parseBlocks,
  parseInline,
  pickShipments,
  toolSummary,
  traceLine,
  type ChatMessage,
} from "../src/lib/aiChat.ts";

describe("AI 对话 · 纯函数", () => {
  it("排版：段落、列表、粗体、代码；HTML 原样当文字", () => {
    const b = parseBlocks("### 结论\n有 **2 票** 停更：\n\n- `1234567890` 清关中\n- Acme 手环\n1. 先等\n2) 再问\n<b>不是标签</b>");
    expect(b[0]).toEqual({ kind: "p", parts: [{ t: "b", v: "结论" }, { t: "text", v: "\n有 " }, { t: "b", v: "2 票" }, { t: "text", v: " 停更：" }] });
    expect(b[1]).toEqual({ kind: "ul", items: [[{ t: "code", v: "1234567890" }, { t: "text", v: " 清关中" }], [{ t: "text", v: "Acme 手环" }]] });
    expect(b[2]!.kind).toBe("ol");
    expect((b[2] as { items: unknown[] }).items).toHaveLength(2);
    expect(b[3]).toEqual({ kind: "p", parts: [{ t: "text", v: "<b>不是标签</b>" }] });
    expect(parseInline("无格式")).toEqual([{ t: "text", v: "无格式" }]);
  });

  it("快捷键：Ctrl+J / ⌘J；带 Shift / Alt 不算", () => {
    const k = (o: Partial<KeyboardEvent>) => ({ key: "j", ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, ...o });
    expect(isChatShortcut(k({ ctrlKey: true }))).toBe(true);
    expect(isChatShortcut(k({ metaKey: true, key: "J" }))).toBe(true);
    expect(isChatShortcut(k({ ctrlKey: true, shiftKey: true }))).toBe(false);
    expect(isChatShortcut(k({}))).toBe(false);
    expect(isChatShortcut(k({ ctrlKey: true, key: "k" }))).toBe(false);
  });

  it("历史只发文字、最近 20 条", () => {
    const list: ChatMessage[] = Array.from({ length: 25 }, (_, i) =>
      i % 2
        ? { id: String(i), role: "assistant", content: `答 ${i}`, at: "", model: "m", fallbackFrom: null, refs: [], actions: [], actionState: {}, tools: [] }
        : { id: String(i), role: "user", content: `问 ${i}`, at: "" },
    );
    const h = historyOf(list);
    expect(h).toHaveLength(20);
    expect(h[0]).toEqual({ role: "assistant", content: "答 5" });
    expect(Object.keys(h[0]!)).toEqual(["role", "content"]);
  });

  it("v2.56.0 「已查询」条和明细", () => {
    const m = {
      tools: [{ label: "列出包裹" }, { label: "读取轨迹" }],
      calls: [
        { name: "list_shipments", label: "列出包裹", args: 'filter="stale"', rows: 3, ms: 620 },
        { name: "get_shipment", label: "读取轨迹", args: 'trackingNo="1234567890"', rows: null, ms: 810 },
      ],
      durationMs: 1430,
    };
    expect(toolSummary(m)).toBe("已查询：列出包裹 · 读取轨迹 · 2 次查询 · 1.4 秒");
    expect(toolSummary({ tools: [{ label: "搜索包裹" }] })).toBe("已查询：搜索包裹");
    expect(toolSummary({ tools: [{ label: "搜索包裹" }], calls: [{ name: "search_shipments", label: "搜索包裹", args: "", rows: 0, ms: 5 }], durationMs: 40 })).toBe("已查询：搜索包裹 · 1 次查询 · <0.1 秒");
    expect(traceLine(m.calls[0]!)).toBe('list_shipments(filter="stale") → 3 条（0.6 秒）');
    expect(traceLine(m.calls[1]!)).toBe('get_shipment(trackingNo="1234567890")（0.8 秒）');
  });

  it("v2.56.0 @ 引用运单：按单号 / 商品名过滤，最多 8 个", () => {
    const list = [
      { packageId: "1", trackingNo: "1234567890", label: "Acme 手环" },
      { packageId: "2", trackingNo: "1Z999AA10123456784", label: "Demo 耳机" },
      ...Array.from({ length: 10 }, (_, i) => ({ packageId: `d${i}`, trackingNo: `DEMO-${i}`, label: "Acme 配件" })),
    ];
    expect(pickShipments(list, "1z999").map((x) => x.packageId)).toEqual(["2"]);
    expect(pickShipments(list, "手环").map((x) => x.packageId)).toEqual(["1"]);
    expect(pickShipments(list, "acme")).toHaveLength(8);
    expect(pickShipments(list, "")).toHaveLength(8);
  });
});
