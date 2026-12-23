/** 转运商的信：阶段、单号、重量、要付的钱；广告和单价不算。单号、金额全是编的。 */
import { describe, expect, it } from "vitest";
import { readForwarderMail } from "../../shared/domain/forwarderMail.ts";

const read = (subject: string, body: string) => readForwarderMail({ subject, body });
const fee = (line: string) => {
  const r = read("集运付款提示", `运单号 TBA9001002001\n${line}`)!;
  return r.problem ? "?" : r.amount == null ? null : `${r.amount} ${r.currency}`;
};

describe("转运商的信", () => {
  it("待付款：单号、重量、应付金额", () => {
    expect(read("货件可进行集运操作提示｜TBA9001002001", "运单 TBA9001002001 已到达香港仓库。免费存放 30 天，超期 ¥8/天。\n重量: 1.5 kg\n计费重量：2 KG\n应付金额：HK$ 128.50")).toEqual({
      kind: "payable", trackingNos: ["TBA9001002001"], parcels: ["TBA9001002001"], weightText: "2 kg", amount: 128.5, currency: "HKD", problem: null,
    });
  });
  it("已发出：几个单号都读到", () => {
    expect(read("转运货件已打包待出库｜CN-90077", "集运单 CN-90077\n入库包裹: TBA9001002001, 880012345678\n出库快递: EMS\n出库运单: EX000900001HK\n费用: CNY 85")).toMatchObject({
      kind: "shipped", trackingNos: ["CN-90077", "TBA9001002001", "880012345678", "EX000900001HK"], parcels: ["TBA9001002001", "880012345678"], amount: 85, currency: "CNY",
    });
  });
  it("转运商自己的运单号和包裹单号分开；重量直接写在单号后面", () => {
    expect(read("货物已准备好，请查收运单", "运单号 BSDEMO0001\n货物追踪编号 TBA9001002001 3磅\n应付金额 HK$ 60")).toMatchObject({ kind: "shipped", trackingNos: ["BSDEMO0001", "TBA9001002001"], parcels: ["TBA9001002001"], weightText: "3 磅", amount: 60 });
    expect(read("货物已准备好，请查收运单", "货物追踪编号\nTBA9001002001 3磅\nTBA9001002002 2磅")).toMatchObject({ weightText: null });
  });
  it.each([
    ["货物已准备好派送", "shipped"],
    ["货件已打包待寄出", "shipped"],
    ["您的货件已到达海外仓库", "arrived"],
    ["集运订单付款成功", "paid"],
    ["集运订单待付款", "payable"],
  ])("%s → %s", (subject, kind) => expect(read(subject, "")?.kind).toBe(kind));

  it("没写钱的到仓通知：没有金额，也不算有问题", () => {
    expect(read("货件已到达海外仓库｜TBA9001002001", "运单号 TBA9001002001\n请在 30 天内完成申报。")).toMatchObject({ amount: null, problem: null });
  });
  it("电话、日期、普通数字不当单号", () => {
    expect(read("集运付款提示", "客服电话 85212345678\n日期 2026-12-01 20261201\n应付金额 HKD 20")!.trackingNos).toEqual([]);
  });
});

describe("哪个钱是要付的", () => {
  it.each<[string, string | null]>([
    ["运费 HK$100\n处理费 HK$20\n应付总额 HK$120", "120 HKD"],
    ["国际运费：88.5 元", "88.5 CNY"],
    ["总运费: JPY 1,280", "1280 JPY"],
    ["运费 HK$100\n处理费 HK$20", "?"],
    ["合计 ¥85", "?"],
    ["合计 $85", "?"],
    ["首重运费 HK$30，续重运费 HK$10", null],
    ["运费 HK$30/磅", null],
    ["运费 HK$30 起", null],
    ["免运费 HK$30", null],
    ["优惠总额 HK$30", null],
    ["申报价值合计 USD 183.60", null],
    ["保险费用 HK$5", null],
    ["运费减免 HK$20", null],
    ["新用户首单运费 HK$20", null],
    ["超期费用 HK$8/天", null],
    ["推荐好友可得 HK$50", null],
    ["预计运费 HK$90", null],
    ["合计 -HK$20", null],
    ["Subtotal HK$20", null],
  ])("%s → %s", (line, want) => expect(fee(line)).toBe(want));

  it.each(["集运运费限时 8 折优惠", "本月集运活动：运费 HK$20", "Buy&Ship coupon inside", "集运订单退款通知", "集运订单已取消", "邀请好友集运立减"])("广告、退款信不看：%s", (subject) => {
    expect(read(subject, "运单号 TBA9001002001\n应付金额 HK$20")).toBeNull();
  });
});
