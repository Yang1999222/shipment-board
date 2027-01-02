/** v2.48.0 新增订单 · 手动填写：数量、下单日期。 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { draftHasContent, emptyDraft, loadDraft, saveDraft, todayDay } from "../src/lib/addOrderDraft.ts";
import { confirmedInputToApiBody } from "../src/lib/ordersApi.ts";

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

describe("数量和下单日期", () => {
  it("todayDay is the Beijing date", () => {
    expect(todayDay(new Date("2026-01-05T15:30:00Z"))).toBe("2026-01-05");
    expect(todayDay(new Date("2026-01-05T16:30:00Z"))).toBe("2026-01-06");
  });

  it("defaults to 1 and today, and those defaults alone are not a draft", () => {
    const d = emptyDraft("manual");
    expect(d.manualQty).toBe("1");
    expect(d.manualDate).toBe(todayDay());
    expect(draftHasContent(d)).toBe(false);
  });

  it("keeps quantity and date in the draft; old drafts get the defaults", () => {
    saveDraft("k", { ...emptyDraft("manual"), itemNote: "Acme 充电宝", manualQty: "3", manualDate: "2026-12-01" });
    expect(loadDraft("k")).toMatchObject({ manualQty: "3", manualDate: "2026-12-01" });
    g.window!.sessionStorage.setItem("wuliu-add-order-draft-v1:old", JSON.stringify({ mode: "manual", itemNote: "Acme 耳机" }));
    expect(loadDraft("old")).toMatchObject({ manualQty: "1", manualDate: todayDay() });
  });

  it("sends the quantity with the item", () => {
    const body = confirmedInputToApiBody({ itemNote: "Acme 充电宝", quantity: 3, orderedAt: "2026-12-01T00:00:00.000Z" });
    expect(body.items).toEqual([{ name: "Acme 充电宝", quantity: 3 }]);
    expect(body.orderedAt).toBe("2026-12-01T00:00:00.000Z");
    expect(confirmedInputToApiBody({ itemNote: "Acme 耳机" }).items).toEqual([{ name: "Acme 耳机", quantity: 1 }]);
    expect(confirmedInputToApiBody({ itemNote: "Acme 耳机", quantity: 0 }).items).toEqual([{ name: "Acme 耳机", quantity: 1 }]);
  });
});
