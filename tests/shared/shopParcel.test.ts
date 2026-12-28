/** 亚马逊信链接里的包裹编号，和「信里的包裹是看板里的哪一个」。编号、单号都是编的。 */
import { describe, expect, it } from "vitest";
import { orderLinesFromMails, parcelMarks } from "../../shared/domain/mailItems.ts";
import { pairParcels, type MailedParcel, type PairBox } from "../../shared/domain/pairParcels.ts";
import { shopParcelIn } from "../../shared/domain/shopParcel.ts";

const NO = "250-9600001-1000001";
const link = (id: string, o: { no?: string; index?: number | null; host?: string } = {}) =>
  `https://${o.host ?? "www.amazon.co.jp"}/progress-tracker/package?_encoding=UTF8&orderId=${o.no ?? NO}${o.index === null ? "" : `&packageIndex=${o.index ?? 0}`}&shipmentId=${id}&vt=NOTIFICATIONS&ref_=demo`;

describe("shopParcelIn", () => {
  it("四个站的都认；没写第几箱的当第一箱；大小写不同是两个", () => {
    for (const host of ["www.amazon.co.jp", "www.amazon.de", "www.amazon.co.uk", "www.amazon.com", "amazon.com"]) expect(shopParcelIn(`追踪包裹\n[${link("DEMOa1B2c", { host })}]`, NO)).toBe("DEMOa1B2c/0");
    expect(shopParcelIn(link("DEMOa1B2c", { index: null }), NO)).toBe("DEMOa1B2c/0");
    expect(shopParcelIn(link("DEMOa1B2c", { index: 2 }), NO)).toBe("DEMOa1B2c/2");
    expect(shopParcelIn(link("DEMOA1B2C"), NO)).not.toBe(shopParcelIn(link("DEMOa1B2c"), NO));
  });
  it("套在跳转网址里、编过两次码的也认；网页写法 &amp; 也认", () => {
    const once = `https://www.amazon.co.jp/gp/r.html?C=DEMO&U=${encodeURIComponent(link("DEMOa1B2c"))}&H=DEMO`;
    expect(shopParcelIn(once, NO)).toBe("DEMOa1B2c/0");
    expect(shopParcelIn(`https://www.amazon.co.jp/gp/r.html?U=${encodeURIComponent(once)}`, NO)).toBe("DEMOa1B2c/0");
    expect(shopParcelIn(link("DEMOa1B2c").replaceAll("&", "&amp;"), NO)).toBe("DEMOa1B2c/0");
  });
  it("一封信里同一个链接出现几次是一个；写着两个包裹的、几箱的不认", () => {
    expect(shopParcelIn([link("DEMOa1B2c"), link("DEMOa1B2c")].join("\n"), NO)).toBe("DEMOa1B2c/0");
    expect(shopParcelIn([link("DEMOa1B2c"), link("DEMOd3E4f")].join("\n"), NO)).toBeNull();
    expect(shopParcelIn([link("DEMOa1B2c", { index: 0 }), link("DEMOa1B2c", { index: 1 })].join("\n"), NO)).toBeNull();
  });
  it("别的网站、别的订单、没有编号的不认；不知道订单号的照认", () => {
    expect(shopParcelIn(link("DEMOa1B2c", { host: "amazon.co.jp.shop.example" }), NO)).toBeNull();
    expect(shopParcelIn(link("DEMOa1B2c", { host: "notamazon.com" }), NO)).toBeNull();
    expect(shopParcelIn(link("DEMOa1B2c", { no: "250-9600009-1000009" }), NO)).toBeNull();
    expect(shopParcelIn(`https://www.amazon.co.jp/your-orders?orderId=${NO}`, NO)).toBeNull();
    expect(shopParcelIn("shipmentId=DEMOa1B2c", NO)).toBeNull();
    expect(shopParcelIn(null, NO)).toBeNull();
    expect(shopParcelIn(link("DEMOa1B2c"), null)).toBe("DEMOa1B2c/0");
  });
});

describe("按编号数件数", () => {
  const CUP = "DEMO 保温杯 480ml";
  const read = (shopParcel: string | null, quantity: number, trackingNo: string | null = null) => ({ confirmed: false, trackingNo, shopParcel, items: [{ name: CUP, quantity }] });
  const count = (...reads: ReturnType<typeof read>[]) => orderLinesFromMails(reads).map((l) => [l.quantity, l.exact]);
  it("编号不同是两个包裹，相加；同一个编号的几封取最多", () => {
    expect(count(read("A/0", 1), read("B/0", 1))).toEqual([[2, true]]);
    expect(count(read("A/0", 1), read("A/0", 1))).toEqual([[1, true]]);
    expect(count(read("A/0", 1), read("A/1", 1))).toEqual([[2, true]]);
  });
  it("有的信写编号、有的写快递单号：有一封两个都写了，就知道是同一个", () => {
    expect(count(read("A/0", 1), read(null, 1, "DEMO10000001"))).toEqual([[2, true]]);
    expect(count(read("A/0", 1), read(null, 1, "DEMO10000001"), read("A/0", 1, "demo-1000 0001"))).toEqual([[1, true]]);
    expect(parcelMarks([read("A/0", 1), read(null, 1, "DEMO10000001"), read(null, 1)])).toEqual(["shop:A/0", "DEMO10000001", ""]);
  });
});

describe("pairParcels", () => {
  const DAY = 24 * 3_600_000;
  const at = (day: number) => Date.UTC(2026, 11, day);
  const box = (id: string, o: Partial<PairBox> = {}): PairBox => ({ id, no: `NO${id}`, ...o });
  const mailed = (key: string, day = 5, no = ""): MailedParcel => ({ key, no, at: at(day), shippedAt: at(day) });
  const pairs = (boxes: PairBox[], parcels: MailedParcel[], known: [string, string][] = []) => {
    const r = pairParcels(boxes, parcels, new Map(known));
    return { ...r, boxOf: Object.fromEntries(r.boxOf) };
  };
  const none = { boxOf: {}, fresh: [], unsure: [], gone: [] };

  it("一个对一个：就是它；看板里还没有包裹：都是没登记的，先发的在前", () => {
    expect(pairs([box("1")], [mailed("A")])).toEqual({ ...none, boxOf: { A: "1" } });
    expect(pairs([], [mailed("B", 6), mailed("A", 5)])).toEqual({ ...none, fresh: ["A", "B"] });
  });
  it("第一个以前认过，又来一个：是没登记的", () => {
    expect(pairs([box("1")], [mailed("A"), mailed("B", 6)], [["A", "1"]])).toEqual({ ...none, boxOf: { A: "1" }, fresh: ["B"] });
  });
  it("信里两个、看板里一个，没认过：不猜；看轨迹能排除一个的就认得出", () => {
    expect(pairs([box("1")], [mailed("A"), mailed("B")])).toEqual({ ...none, unsure: ["A", "B"] });
    // 包裹 5 号就有轨迹了，B 是 9 号才发的
    expect(pairs([box("1", { since: at(5) })], [mailed("A", 5), mailed("B", 9)])).toEqual({ ...none, boxOf: { A: "1" }, fresh: ["B"] });
    expect(pairs([box("1", { since: at(5) }), box("2", { since: at(9) })], [mailed("B", 9), mailed("A", 5)])).toEqual({ ...none, boxOf: { A: "1", B: "2" } });
    // 单号先出来、信晚几个钟头：还是它
    expect(pairs([box("1", { since: at(5) - DAY / 2 })], [mailed("A", 5)])).toEqual({ ...none, boxOf: { A: "1" } });
    expect(pairs([box("1", { since: at(2) })], [mailed("A", 5)])).toEqual({ ...none, fresh: ["A"] });
  });
  it("信里写着快递单号的，按单号；单号对不上的不是它", () => {
    expect(pairs([box("1"), box("2")], [mailed("A", 5, "NO2"), mailed("B")])).toEqual({ ...none, boxOf: { A: "2", B: "1" } });
    expect(pairs([box("1")], [mailed("A", 5, "DEMO9")])).toEqual({ ...none, fresh: ["A"] });
    expect(pairs([box("1", { no: "" })], [mailed("A", 5, "DEMO9")])).toEqual({ ...none, boxOf: { A: "1" } });
  });
  it("建过又被人删了：不再建；人另外加了一个的，就是那一个", () => {
    expect(pairs([box("1")], [mailed("A"), mailed("B")], [["A", "1"], ["B", "2"]])).toEqual({ ...none, boxOf: { A: "1" }, gone: ["B"] });
    expect(pairs([box("1"), box("3")], [mailed("A"), mailed("B")], [["A", "1"], ["B", "2"]])).toEqual({ ...none, boxOf: { A: "1", B: "3" } });
  });
  it("以前认的那个，现在有一封信写明是别的包裹的：按写明的", () => {
    expect(pairs([box("1"), box("2")], [mailed("A"), mailed("B", 6, "NO1")], [["A", "1"]])).toEqual({ ...none, boxOf: { B: "1", A: "2" } });
  });
});
