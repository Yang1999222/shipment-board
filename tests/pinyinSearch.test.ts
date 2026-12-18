/** v2.30.0 拼音 / 首字母搜索：顶栏全局搜索和清单搜索。 */
import { beforeAll, describe, expect, it } from "vitest";
import type { Shipment } from "../src/types.ts";
import { isPinyinQuery, loadPinyin, pinyinKeys, pinyinMatches, pinyinReady } from "../src/lib/pinyinMatch.ts";
import { globalSearch } from "../src/lib/globalSearch.ts";
import { splitByOwnFields } from "../src/lib/boardSearch.ts";

const s = (id: string, f: Partial<Shipment>): Shipment =>
  ({ id, pageId: id, name: "", item: "", platform: "", trackingNo: "", orderId: "", carrier: "", note: "", latest: "", status: "", ...f }) as unknown as Shipment;

const list = [
  s("ear", { name: "Acme 降噪耳机", platform: "日本亚马逊", trackingNo: "DEMO0001" }),
  s("case", { name: "Demo 行李箱", platform: "美国亚马逊", carrier: "顺丰速运", trackingNo: "DEMO0002" }),
  s("cq", { name: "重庆小面礼盒", trackingNo: "DEMO0003" }),
  s("en", { name: "Jiangzao Demo Kit", trackingNo: "DEMO0004" }),
];
const ids = (xs: { id?: string; pageId?: string }[]) => xs.map((x) => x.id ?? x.pageId);

describe("没加载字典时", () => {
  it("拼音搜索不生效，也不报错", () => {
    expect(pinyinReady()).toBe(false);
    expect(pinyinMatches(["降噪耳机"], "jiangzao")).toBe(false);
    expect(ids(splitByOwnFields(list, "jiangzao").own)).toEqual(["en"]);
  });
});

describe("拼音 / 首字母", () => {
  beforeAll(async () => {
    await loadPinyin();
  });

  it("什么算拼音搜索：纯字母、至少 2 个", () => {
    expect(isPinyinQuery("jz")).toBe(true);
    expect(isPinyinQuery("jiang zao")).toBe(true);
    expect(isPinyinQuery("j")).toBe(false);
    expect(isPinyinQuery("sf123")).toBe(false);
    expect(isPinyinQuery("降噪")).toBe(false);
  });

  it("全拼和首字母；英文数字原样；多音字按上下文", () => {
    expect(pinyinKeys("Acme 降噪耳机")).toEqual({ full: "acmejiangzaoerji", initials: "acmejzej" });
    expect(pinyinKeys("重庆")?.full).toBe("chongqing");
    expect(pinyinKeys("银行卡")?.full).toBe("yinhangka");
    expect(pinyinKeys("Kindle")).toBeNull();
  });

  it("全局搜索：全拼、首字母、平台、承运商都能找到，排在直接包含的后面", () => {
    expect(ids(globalSearch("jiangzao", list).shipments)).toEqual(["en", "ear"]);
    expect(ids(globalSearch("jzej", list).shipments)).toEqual(["ear"]);
    expect(ids(globalSearch("riben", list).shipments)).toEqual(["ear"]);
    expect(ids(globalSearch("shunfeng", list).shipments)).toEqual(["case"]);
    expect(ids(globalSearch("chongqing", list).shipments)).toEqual(["cq"]);
    // v2.36.0 几个词分开都对上也算：「Jiangzao Demo Kit」里有 jiang 和 zao，排在拼音对上的后面
    expect(ids(globalSearch("jiang zao", list).shipments)).toEqual(["ear", "en"]);
  });

  it("清单搜索：直接包含的在前，拼音对上的在后；单号搜索不受影响", () => {
    expect(ids(splitByOwnFields(list, "jiangzao").own)).toEqual(["en", "ear"]);
    expect(ids(splitByOwnFields(list, "xlx").own)).toEqual(["case"]);
    expect(ids(splitByOwnFields(list, "DEMO0002").own)).toEqual(["case"]);
  });
});
