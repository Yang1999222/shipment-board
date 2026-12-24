/** 一单的几封信合起来各几件：分包裹的相加，同一包裹的几封取最多，看不出的只当「至少」。数据都是编的。 */
import { describe, expect, it } from "vitest";
import { isReturnMail, matchLines, orderLinesFromMails, type MailRead } from "../../shared/domain/mailItems.ts";

const CUP = "DEMO 杯子 蓝色 大号";
const mail = (trackingNo: string | null, items: [name: string, quantity: number, price?: number][], confirmed = false): MailRead => ({ confirmed, trackingNo, items: items.map(([name, quantity, unitPrice]) => ({ name, quantity, ...(unitPrice ? { unitPrice, currency: "JPY" } : {}) })) });
const got = (...reads: MailRead[]) => orderLinesFromMails(reads).map((l) => [l.name, l.quantity, l.exact]);

describe("orderLinesFromMails", () => {
  it("两个包裹各发 1 件，是 2 件", () => {
    expect(got(mail("DEMO10000001", [[CUP, 1]]), mail("DEMO10000002", [[CUP, 1]]))).toEqual([[CUP, 2, true]]);
  });
  it("同一个包裹的发出、派送中、签收几封，还是那么多；单号写法不同也算同一个", () => {
    expect(got(mail("DEMO10000001", [[CUP, 1]]), mail("demo-1000 0001", [[CUP, 1]]), mail("DEMO10000001", [[CUP, 1]]))).toEqual([[CUP, 1, true]]);
  });
  it("有确认信只看确认信，重发的不相加", () => {
    expect(got(mail(null, [[CUP, 2]], true), mail(null, [[CUP, 2]], true), mail("DEMO10000001", [[CUP, 1]]), mail("DEMO10000002", [[CUP, 1]]), mail("DEMO10000003", [[CUP, 1]]))).toEqual([[CUP, 2, true]]);
  });
  it("缺单号：看不出是不是同一个包裹，只当至少这么多", () => {
    expect(got(mail(null, [[CUP, 1]]), mail(null, [[CUP, 1]]))).toEqual([[CUP, 1, false]]);
    expect(got(mail("DEMO10000001", [[CUP, 1]]), mail(null, [[CUP, 1]]))).toEqual([[CUP, 1, false]]);
    expect(got(mail("DEMO10000001", [[CUP, 1]]), mail("DEMO10000002", [[CUP, 1]]), mail(null, [[CUP, 3]]))).toEqual([[CUP, 3, false]]);
  });
  it("只有一封信列了它，没写单号也照信里的算", () => {
    expect(got(mail(null, [[CUP, 1]]))).toEqual([[CUP, 1, true]]);
    expect(got(mail(null, [[CUP, 1]]), mail("DEMO10000001", [["DEMO 盘子 白色", 2]]))).toEqual([[CUP, 1, true], ["DEMO 盘子 白色", 2, true]]);
  });
  it("一封信里名字开头一样的两行是两种商品", () => {
    const both: [string, number, number][] = [[CUP, 1, 900], [`${CUP} 两件装`, 1, 1700]];
    expect(got(mail("DEMO10000001", both), mail("DEMO10000001", both))).toEqual([[CUP, 1, true], [`${CUP} 两件装`, 1, true]]);
    expect(got(mail("DEMO10000001", [[CUP, 1, 900], [CUP, 1, 950]]), mail("DEMO10000002", [[CUP, 1, 950]]))).toEqual([[CUP, 1, true], [CUP, 2, true]]);
  });
  it("退货、退款的信不算又一箱，也不妨碍把记多的改少", () => {
    const back = { ...mail("DEMO10000009", [[CUP, 3]]), returned: true };
    expect(got(mail("DEMO10000001", [[CUP, 1]]), back)).toEqual([[CUP, 1, true]]);
    expect(got(back)).toEqual([]);
    expect(["您的退款已处理", "返品を受け付けました", "Your return of ‘DEMO’", "Ihre Erstattung", "已取消：“DEMO”"].map(isReturnMail)).toEqual([true, true, true, true, true]);
    expect(["已发货：“DEMO 退货险贴纸”", "Shipped: ‘DEMO Return Labels’", "已订购：“DEMO”", null].map(isReturnMail)).toEqual([false, false, false, false]);
  });
  it("名字留更全的，单价留写了的；没有信就没有商品", () => {
    expect(orderLinesFromMails([mail("DEMO10000001", [["DEMO 杯子 蓝色", 1]]), mail("DEMO10000002", [[CUP, 1, 900]])])).toEqual([{ name: CUP, quantity: 2, unitPrice: 900, currency: "JPY", exact: true }]);
    expect(got(mail("DEMO10000001", []))).toEqual([]);
  });
});

describe("matchLines：信里的每样对上单里的哪一行", () => {
  const BLUE = `${CUP} 加厚`;
  const row = (name: string, quantity = 1, unitPrice: string | null = null) => ({ name, quantity, unitPrice });
  const line = (name: string, quantity = 1, unitPrice?: number) => ({ name, quantity, unitPrice });
  /** 每样对到第几行；「没有」= 单里没有，「分不清」= 有几行都像 */
  const pairs = (own: ReturnType<typeof row>[], lines: ReturnType<typeof line>[], pair?: boolean) => {
    const hits = matchLines(own, lines, pair);
    return lines.map((l) => (!hits.has(l) ? "没有" : hits.get(l) ? own.indexOf(hits.get(l)!) : "分不清"));
  };

  it("一个名字是另一个的开头：先对一样的，谁先谁后都不对串", () => {
    expect(pairs([row(BLUE, 4), row(CUP)], [line(CUP), line(BLUE, 4)])).toEqual([1, 0]);
    expect(pairs([row(CUP), row(BLUE, 4)], [line(BLUE, 4), line(CUP)])).toEqual([1, 0]);
  });
  it("单里只有长名字那行：短名字那样是没有的，不占别人的", () => {
    expect(pairs([row(BLUE, 4)], [line(CUP), line(BLUE, 4)])).toEqual(["没有", 0]);
  });
  it("名字被截断的：剩下只有一行像就是它；有两行都像，分不清", () => {
    expect(pairs([row(CUP), row(BLUE, 4)], [line("DEMO 杯子 蓝色"), line(BLUE, 4)])).toEqual([0, 1]);
    expect(pairs([row(CUP), row(BLUE, 4)], [line("DEMO 杯子 蓝色")])).toEqual(["分不清"]);
  });
  it("同名的几行：先看标价，再看件数；都一样的随便哪行，标价不同又看不出的分不清", () => {
    expect(pairs([row(CUP, 1, "900"), row(CUP, 1, "800.00")], [line(CUP, 1, 800), line(CUP, 1, 900)])).toEqual([1, 0]);
    expect(pairs([row(CUP, 1, "900"), row(CUP, 2, "800")], [line(CUP, 2)])).toEqual([1]);
    expect(pairs([row(CUP, 1, "900"), row(CUP, 1, "900")], [line(CUP, 3, 900)])).toEqual([0]);
    expect(pairs([row(CUP, 1, "900"), row(CUP, 2, "800")], [line(CUP, 3)])).toEqual(["分不清"]);
  });
  it("两边都只有一样：名字对不上也算同一样；说了不这样对就算没有", () => {
    expect(pairs([row("杯子")], [line(CUP)])).toEqual([0]);
    expect(pairs([row("杯子")], [line(CUP)], false)).toEqual(["没有"]);
    expect(pairs([row("杯子"), row("盘子")], [line(CUP)])).toEqual(["没有"]);
  });
});
