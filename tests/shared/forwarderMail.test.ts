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
      kind: "payable", trackingNos: ["TBA9001002001"], parcels: ["TBA9001002001"], weightText: "2 kg", amount: 128.5, currency: "HKD", problem: null, bill: false,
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

/** 「已发出」信的账单版式：表格转成的文字，金额后面不带币种。单号、数字、地址全是编的。 */
const BILL = `运单编号 1000001 货件 (实重/收费重) DEMO00000001 (1.2lb)
DEMO00000002 (0.8lb)
DEMO00000003 (1lb)
送货地点 演示收件人 , 演示地址 快递 EMS 货物追踪编号
EX000900001HK 总收费重量 3磅
(派送重量: 3 磅) 收费 應付費用 (RMB): 3
转运费用: 首两磅RMB ¥50、续重每磅RMB ¥20
总收费重量: 3
总转运费用: 70
支付方式: 支付宝
付款总数: 70 备注`;
const TRADITIONAL_BILL = BILL.replace("运单编号", "運單編號").replace("货件 (实重/收费重)", "貨件 (實重/收費重)").replace("货物追踪编号", "貨物追蹤編號").replaceAll("总收费重量", "總收費重量").replace("转运费用: 首两磅", "轉運費用: 首兩磅").replace("续重", "續重").replace("总转运费用", "總轉運費用").replace("付款总数", "付款總數");

describe("「已发出」信的账单版式", () => {
  it.each([["简繁混写", "货物已準備好派送", BILL], ["全繁体", "貨物已準備好派送", TRADITIONAL_BILL]])("%s：付款总数和总转运费用一致才算，重量和单价不当金额", (_, subject, body) => {
    expect(read(subject, body)).toEqual({
      kind: "shipped", bill: true, amount: 70, currency: "CNY", problem: null, weightText: "3 磅",
      trackingNos: ["DEMO00000001", "DEMO00000002", "DEMO00000003", "EX000900001HK"],
      parcels: ["DEMO00000001", "DEMO00000002", "DEMO00000003"],
    });
  });
  it("纯数字的包裹单号，后面括号里有重量的也认", () => {
    expect(read("货物已準備好派送", BILL.replace("DEMO00000003", "880012345678"))!.parcels).toEqual(["DEMO00000001", "DEMO00000002", "880012345678"]);
  });
  it.each([
    ["两个数不一样", BILL.replace("付款总数: 70", "付款总数: 60"), "不一样"],
    ["付款总数是 0", BILL.replace("付款总数: 70", "付款总数: 0"), "不一样"],
    ["一封信两张账单，金额不同", `${BILL}\n${BILL.replaceAll(": 70", ": 90")}`, "几个金额"],
    ["括号里和金额前面的币种不一样", BILL.replace("付款总数: 70", "付款总数: HK$ 70"), "几个金额"],
  ])("%s：说明原因，不给金额", (_, body, why) => {
    const r = read("货物已準備好派送", body)!;
    expect(r.amount).toBeNull();
    expect(r.problem).toContain(why);
  });
  it.each([
    ["没写币种", BILL.replace(" (RMB)", "")],
    ["没有付款总数", BILL.replace("付款总数: 70", "")],
    ["没有总转运费用", BILL.replace("总转运费用: 70", "")],
  ])("%s：不认", (_, body) => expect(read("货物已準備好派送", body)).toMatchObject({ bill: false, amount: null, problem: null }));
});

describe("信里提到钱、但不是要付的运费", () => {
  it.each([
    "免费存放 30 天，之后储存费 ¥8/天",
    "超期儲存費 ¥8/天",
    "100 积分等于人民币 1 元",
    "拆分包裹额外收取 HKD 10（CNY 9）",
    "拆分額外收取 HKD 10（CNY 9）",
    "轉運費用: 首兩磅RMB ¥50、續重每磅RMB ¥20",
    "優惠總額 HK$30",
    "應付費用 (RMB): 3",
  ])("%s", (line) => expect(fee(line)).toBeNull());
  it.each(["轉運運費限時優惠", "會員獎賞計劃更新：積分換領"])("繁体广告：%s", (subject) => expect(read(subject, "運費 HK$ 20")).toBeNull());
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
    ...["储存费用 HK$ 16", "储存费用合计 HK$ 16", "儲存費合計 HK$ 16", "仓储费用：HK$ 16", "退款合计 CNY 20", "退款金额合计：CNY 20", "積分兌換費用 CNY 5", "积分抵扣总额 CNY 5", "优惠券总额 CNY 60", "关税合计 HK$ 88", "關稅合計 HK$ 88", "Storage fee total: HK$ 16", "Refund total: USD 20", "Customs duty total: USD 20"].map((l): [string, null] => [l, null]),
    ["储存费用 HK$ 16\n运费 HK$ 72", "72 HKD"],
    ["储存费用 HK$ 16\n运费 HK$ 72\n应付总额 HK$ 88", "88 HKD"],
    ["优惠后合计 CNY 60", "60 CNY"],
    ["含税合计 HK$ 120", "120 HKD"],
    ["退款说明见官网\n运费合计 HK$ 72", "72 HKD"],
    ["Subtotal HK$20", null],
  ])("%s → %s", (line, want) => expect(fee(line)).toBe(want));

  it.each(["集运运费限时 8 折优惠", "本月集运活动：运费 HK$20", "Buy&Ship coupon inside", "集运订单退款通知", "集运订单已取消", "邀请好友集运立减"])("广告、退款信不看：%s", (subject) => {
    expect(read(subject, "运单号 TBA9001002001\n应付金额 HK$20")).toBeNull();
  });
});
