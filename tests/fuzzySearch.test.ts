/** v2.36.0 容错搜索：全角半角、几个词分开、打错字 / 单号差一两位（标「相近」）。 */
import { beforeAll, describe, expect, it } from "vitest";
import type { Shipment } from "../src/types.ts";
import {
  allWordsMatch,
  normText,
  queryWords,
  substringDistance,
  typoBudget,
  typoMatches,
  typoNumberMatches,
} from "../src/lib/fuzzyMatch.ts";
import { globalSearch, markParts, RANK_TYPO } from "../src/lib/globalSearch.ts";
import { exactTrackingMatches, splitByOwnFields } from "../src/lib/boardSearch.ts";
import { loadPinyin } from "../src/lib/pinyinMatch.ts";

const s = (id: string, f: Partial<Shipment>): Shipment =>
  ({ id, pageId: id, name: "", item: "", platform: "", trackingNo: "", orderId: "", carrier: "", note: "", latest: "", status: "", ...f }) as unknown as Shipment;

const list = [
  s("ear", { name: "Acme 降噪耳机", platform: "日本亚马逊", trackingNo: "SF1234567890123", orderId: "503-1234567-8901234" }),
  s("kb", { name: "Acme Mechanical Keyboard", platform: "美国亚马逊", trackingNo: "1Z999AA10123456784", carrier: "UPS" }),
  s("case", { name: "Demo 行李箱", platform: "美国亚马逊", trackingNo: "DEMO-INT-5519", remark: "要发票" }),
];
const ids = (xs: { id?: string; pageId?: string }[]) => xs.map((x) => x.id ?? x.pageId);

describe("基础", () => {
  it("normalizes full-width text and splits words", () => {
    expect(normText("ＳＦ１２３ ＡＣＭＥ")).toBe("sf123 acme");
    expect(queryWords("耳机  日本")).toEqual(["耳机", "日本"]);
    expect(queryWords("耳机")).toEqual([]);
  });

  it("counts the closest stretch, with swaps as one edit", () => {
    expect(substringDistance("keybaord", "acme mechanical keyboard", 2)).toBe(1);
    expect(substringDistance("降噪耳鸡", "acme 降噪耳机", 1)).toBe(1);
    expect(substringDistance("abc", "xyz", 1)).toBe(2);
    expect(substringDistance("", "abc", 1)).toBe(0);
  });

  it("only tolerates typos in long enough queries", () => {
    expect(typoBudget("耳机")).toBe(0);
    expect(typoBudget("降噪耳机")).toBe(1);
    expect(typoBudget("降噪耳机日本亚马逊")).toBe(2);
    expect(typoBudget("acme")).toBe(0);
    expect(typoBudget("keybord")).toBe(1);
    expect(typoBudget("mechanicl")).toBe(2);
    expect(typoBudget("SF1234567890124")).toBe(1);
    expect(typoBudget("1Z999AA10123456785")).toBe(2);
    expect(typoBudget("1234")).toBe(0);
    expect(typoBudget("耳机 日本")).toBe(0);
  });

  it("matches typos in text and numbers", () => {
    expect(typoMatches(["Acme 降噪耳机"], "降噪耳鸡")).toBe(true);
    expect(typoMatches(["Acme 降噪耳机"], "保温水杯")).toBe(false);
    expect(typoMatches(["Acme Mechanical Keyboard"], "keybaord")).toBe(true);
    expect(typoMatches(["SF1234567890123"], "SF1234567890124")).toBe(false); // 单号走 typoNumberMatches
    expect(typoNumberMatches(["SF1234567890123"], "SF1234567890124")).toBe(true);
    expect(typoNumberMatches(["SF1234567890123"], "SF1234567809123")).toBe(true); // 相邻颠倒
    expect(typoNumberMatches(["SF1234567890123"], "SF 1234 5678 9O12 3")).toBe(true); // O 看成 0
    expect(typoNumberMatches(["SF1234567890123"], "SF9999967890123")).toBe(false);
    expect(typoNumberMatches(["1Z999AA10123456784"], "1Z999AA1O123456785")).toBe(true);
  });

  it("matches several words in any order across fields", () => {
    expect(allWordsMatch(["Acme 降噪耳机", "日本亚马逊"], "耳机 日本")).toBe(true);
    expect(allWordsMatch(["Acme 降噪耳机", "日本亚马逊"], "耳机 美国")).toBe(false);
    expect(allWordsMatch(["Demo 行李箱", "DEMO-INT-5519"], "行李箱 int5519")).toBe(true);
  });
});

describe("全局搜索", () => {
  it("finds several words and full-width input", () => {
    expect(ids(globalSearch("耳机 日本", list).shipments)).toEqual(["ear"]);
    expect(ids(globalSearch("ＳＦ１２３４５６７８９０１２３", list).shipments)).toEqual(["ear"]);
    expect(globalSearch("ＳＦ１２３４５６７８９０１２３", list).shipments[0]!.rank).toBe(0);
    expect(ids(globalSearch("keyboard ups", list).shipments)).toEqual(["kb"]);
  });

  it("falls back to near matches, marked as such", () => {
    const r = globalSearch("降噪耳鸡", list);
    expect(ids(r.shipments)).toEqual(["ear"]);
    expect(r.shipments[0]!.rank).toBe(RANK_TYPO);
    expect(globalSearch("SF1234567890124", list).shipments.map((h) => [h.pageId, h.rank])).toEqual([["ear", RANK_TYPO]]);
    expect(ids(globalSearch("1Z999AA1O123456784", list).shipments)).toEqual(["kb"]);
    expect(globalSearch("保温水杯", list).shipments).toEqual([]);
    // 订单号差一位
    const o = globalSearch("503-1234567-8901235", list);
    expect(o.orders.map((h) => [h.orderNo, h.typo])).toEqual([["503-1234567-8901234", true]]);
  });

  it("does not bring in near matches when there are enough real ones", () => {
    const many = Array.from({ length: 8 }, (_, i) => s(`m${i}`, { name: `Acme 降噪耳机 ${i}` }));
    const r = globalSearch("降噪耳机", [...many, s("near", { name: "Demo 降燥耳机" })]);
    expect(r.shipmentTotal).toBe(8);
    expect(r.shipments.every((h) => h.rank !== RANK_TYPO)).toBe(true);
  });

  it("highlights each word", () => {
    expect(markParts("Acme 降噪耳机", "acme 耳机")).toEqual([
      { text: "Acme", hit: true },
      { text: " 降噪", hit: false },
      { text: "耳机", hit: true },
    ]);
    expect(markParts("SF123", "ｓｆ１")).toEqual([
      { text: "SF1", hit: true },
      { text: "23", hit: false },
    ]);
  });
});

describe("清单搜索", () => {
  beforeAll(async () => {
    await loadPinyin();
  });

  it("words and pinyin per word", () => {
    expect(splitByOwnFields(list, "行李箱 发票")).toMatchObject({ typo: false });
    expect(ids(splitByOwnFields(list, "行李箱 发票").own)).toEqual(["case"]);
    expect(ids(splitByOwnFields(list, "erji riben").own)).toEqual(["ear"]);
  });

  it("near matches only when nothing matches", () => {
    const r = splitByOwnFields(list, "mechanicl keybaord".replace(" keybaord", ""));
    expect(r).toMatchObject({ typo: true });
    expect(ids(r.own)).toEqual(["kb"]);
    const n = splitByOwnFields(list, "DEMO-INT-5518");
    expect(n.typo).toBe(true);
    expect(ids(n.own)).toEqual(["case"]);
    expect(splitByOwnFields(list, "DEMO-INT-5519")).toMatchObject({ typo: false });
    expect(splitByOwnFields(list, "保温水杯")).toEqual({ own: [], mentions: [], typo: false });
  });

  it("exact tracking match ignores full width and separators", () => {
    expect(ids(exactTrackingMatches(list, "ＳＦ 1234-5678-9012-3"))).toEqual(["ear"]);
  });
});
