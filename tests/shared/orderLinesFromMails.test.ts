/** 一单的几封信合起来各几件：分包裹的相加，同一包裹的几封取最多，看不出的只当「至少」。数据都是编的。 */
import { describe, expect, it } from "vitest";
import { isReturnMail, orderLinesFromMails, type MailRead } from "../../shared/domain/mailItems.ts";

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
