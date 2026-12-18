/** v2.29.0 清单搜索：搜单号时，只在备注 / 物流文字里提到的运单单独放。 */
import { describe, expect, it } from "vitest";
import type { Shipment } from "../src/types.ts";
import { isNumberQuery, splitByOwnFields } from "../src/lib/boardSearch.ts";

const s = (id: string, f: Partial<Shipment>): Shipment =>
  ({ id, pageId: id, name: "Demo 心率带", trackingNo: "", orderId: "", note: "", latest: "", ...f }) as unknown as Shipment;

const list = [
  s("a", { trackingNo: "DEMO1013117611", note: "同单另一件 DEMO1013117618" }),
  s("b", { trackingNo: "DEMO1013117618", latest: "2026-12-12 上海 派送中" }),
  s("c", { trackingNo: "DEMO1013117628", remark: "和 demo-1013117618 一起寄" } as Partial<Shipment>),
  s("d", { trackingNo: "SF9100200300", orderId: "ACME-ORDER-7788" }),
  s("e", { name: "Acme 耳机 WH1000XM5", trackingNo: "DE5566778899" }),
  s("f", { trackingNo: "DE0000000001", latest: "上海 已签收（2026-12-11）" }),
];
const ids = (xs: Shipment[]) => xs.map((x) => x.id);

describe("isNumberQuery", () => {
  it("字母数字、带数字、至少 4 位才算单号；空格和横线不影响", () => {
    expect(isNumberQuery("7618")).toBe(true);
    expect(isNumberQuery("ESEC MJ1013")).toBe(true);
    expect(isNumberQuery("SF1234-5678")).toBe(true);
    expect(isNumberQuery("761")).toBe(false);
    expect(isNumberQuery("耳机")).toBe(false);
    expect(isNumberQuery("acme")).toBe(false);
    expect(isNumberQuery("上海 2026")).toBe(false);
  });
});

describe("splitByOwnFields", () => {
  it("搜单号：运单号对上的是结果，备注 / 用户备注里提到的单独放", () => {
    const r = splitByOwnFields(list, "DEMO1013117618");
    expect(ids(r.own)).toEqual(["b"]);
    expect(ids(r.mentions)).toEqual(["a", "c"]);
  });

  it("尾号、空格、横线、大小写都行", () => {
    expect(ids(splitByOwnFields(list, "7618").own)).toEqual(["b"]);
    expect(ids(splitByOwnFields(list, "demo 1013-117618").own)).toEqual(["b"]);
  });

  it("订单号和商品型号也算自己的", () => {
    expect(ids(splitByOwnFields(list, "order7788").own)).toEqual(["d"]);
    expect(ids(splitByOwnFields(list, "wh1000").own)).toEqual(["e"]);
  });

  it("日期这类数字只在物流文字里：不当结果，算提到", () => {
    const r = splitByOwnFields(list, "20261211");
    expect(r.own).toEqual([]);
    expect(ids(r.mentions)).toEqual(["f"]);
  });

  it("不像单号的词和原来一样：哪里包含都算结果", () => {
    expect(ids(splitByOwnFields(list, "上海").own)).toEqual(["b", "f"]);
    expect(splitByOwnFields(list, "上海").mentions).toEqual([]);
    expect(splitByOwnFields(list, "  ").own).toBe(list);
  });
});
