/** v2.25.1 新增订单草稿：切页面再回来内容还在；提交 / 清空后删掉。 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { clearDraft, draftHasContent, emptyDraft, hasDraft, loadDraft, saveDraft } from "../src/lib/addOrderDraft.ts";

class MemStorage {
  m = new Map<string, string>();
  getItem(k: string) {
    return this.m.has(k) ? this.m.get(k)! : null;
  }
  setItem(k: string, v: string) {
    this.m.set(k, String(v));
  }
  removeItem(k: string) {
    this.m.delete(k);
  }
}

const g = globalThis as unknown as { window?: { sessionStorage: MemStorage } };
let had: unknown;
beforeEach(() => {
  had = g.window;
  g.window = { sessionStorage: new MemStorage() };
});
afterEach(() => {
  g.window = had as typeof g.window;
});

describe("新增订单草稿", () => {
  it("keeps typed manual fields and the paste candidates", () => {
    const d = { ...emptyDraft("manual"), itemNote: "Demo 心率带", trackingNo: "DEMO123" };
    saveDraft("tools", d);
    expect(loadDraft("tools")).toEqual(d);
    expect(hasDraft("tools")).toBe(true);
    expect(hasDraft("ledger")).toBe(false);

    const p = {
      ...emptyDraft("paste"),
      paste: "Demo 邮件正文",
      candidates: [{ id: "c1", platform: "Demo Shop", orderNo: "DEMO-1", fieldStatus: {}, rawSnippet: "x" }, { id: "c2", fieldStatus: {}, rawSnippet: "y" }],
      selectedIdx: 1,
      sourceId: "src-1",
    };
    saveDraft("ledger", p);
    expect(loadDraft("ledger")).toEqual(p);
  });

  it("does not keep an empty form, and removes the draft once emptied", () => {
    saveDraft("tools", emptyDraft("paste"));
    expect(hasDraft("tools")).toBe(false);
    saveDraft("tools", { ...emptyDraft("manual"), remark: "x" });
    expect(hasDraft("tools")).toBe(true);
    saveDraft("tools", emptyDraft("manual"));
    expect(hasDraft("tools")).toBe(false);
    saveDraft("tools", { ...emptyDraft("manual"), remark: "x" });
    clearDraft("tools");
    expect(loadDraft("tools")).toBeNull();
    expect(draftHasContent({ ...emptyDraft("manual"), carrier: "   " })).toBe(false);
  });

  it("ignores broken or tampered drafts", () => {
    const s = g.window!.sessionStorage;
    s.setItem("wuliu-add-order-draft-v1:tools", "{not json");
    expect(loadDraft("tools")).toBeNull();
    s.setItem("wuliu-add-order-draft-v1:tools", JSON.stringify({ mode: "other", paste: "x" }));
    expect(loadDraft("tools")).toBeNull();
    s.setItem("wuliu-add-order-draft-v1:tools", JSON.stringify({ mode: "paste", paste: "x", candidates: [null, { id: 3 }, { id: "ok", fieldStatus: {}, rawSnippet: "" }], selectedIdx: 9, itemNote: 5 }));
    const d = loadDraft("tools")!;
    expect(d.candidates.map((c) => c.id)).toEqual(["ok"]);
    expect(d.selectedIdx).toBe(0);
    expect(d.itemNote).toBe("");
  });

  it("works without sessionStorage", () => {
    g.window = undefined;
    saveDraft("tools", { ...emptyDraft("manual"), remark: "x" });
    expect(loadDraft("tools")).toBeNull();
  });
});
