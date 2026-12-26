import { describe, expect, it } from "vitest";
import { NEEDS_SAFETY, needsText, readNeedsAction, senderWarning, type NeedKind } from "../../shared/domain/needsAction.ts";

type Mail = { subject: string; body?: string; sender?: string };
const read = (m: Mail) => readNeedsAction(m)?.needs ?? null;

describe("要人去办的信：认得出", () => {
  const yes: [string, NeedKind[], Mail][] = [
    ["简体标题", ["docs"], { subject: "【重要】请尽快补充清关资料（转运单号 ZY9000001001）" }],
    ["简体标题只写着缺", ["docs"], { subject: "您的包裹身份证信息缺失" }],
    ["简体标题：待上传", ["docs"], { subject: "清关资料待上传" }],
    ["简体标题：审核没过", ["docs"], { subject: "包裹提醒：证件照片审核未通过，请重新上传" }],
    ["繁体标题", ["docs"], { subject: "請補交清關資料及身份證明文件" }],
    ["繁体：税费", ["tax"], { subject: "包裹通知：請繳納進口稅費" }],
    ["付款凭证", ["proof"], { subject: "转运订单需补充付款凭证" }],
    ["标题看不出，正文写了", ["docs"], { subject: "关于您的包裹 ZY9000001002", body: "您好：\n您的包裹已到达海关。\n请在 3 天内上传收件人身份证照片，否则包裹将被退回。\n如已提交请忽略本邮件。" }],
    ["正文里收到了包裹，还要资料", ["docs"], { subject: "包裹通知", body: "我们已收到您的包裹，请尽快补充清关资料。" }],
    ["正文：收到的资料有误", ["docs"], { subject: "包裹通知", body: "您提交的身份证信息有误，请重新提交。" }],
    ["正文：几样一起要", ["docs", "proof"], { subject: "清关通知", body: "海关抽到了这个包裹。\n请上传身份证正反面；\n请提供购买凭证和付款截图。" }],
    ["正文：补税", ["tax"], { subject: "您的快件到了海关", body: "税单已经生成，请您尽快缴纳进口税费，缴清后安排派送。" }],
    ["英文标题", ["docs"], { subject: "Action required: upload your customs documents" }],
    ["英文标题：发票", ["proof"], { subject: "Merchant invoice needed for package PK9000001003" }],
    ["英文：税", ["tax"], { subject: "Import duties are due on your shipment" }],
    ["英文正文", ["docs"], { subject: "Your parcel is on hold", body: "Hello,\nYour parcel has arrived in the destination country.\nCustoms has asked us for more details. Please upload a copy of your passport or ID card\nso that we can continue with the clearance.\nThank you." }],
    ["英文正文：还没收到", ["docs"], { subject: "Shipment update", body: "We have not yet received your customs documents. Please send them as soon as possible." }],
    ["英文正文：日期里的 May", ["docs"], { subject: "Shipment on hold", body: "Please submit your customs declaration by 12 May." }],
    ["德文标题", ["docs"], { subject: "Bitte laden Sie Ihre Zollunterlagen hoch" }],
    ["德文标题：缺", ["docs"], { subject: "Ihre Sendung: Unterlagen fehlen" }],
    ["德文正文：税", ["tax"], { subject: "Ihre Sendung ist beim Zoll", body: "Guten Tag,\nbitte überweisen Sie die Einfuhrabgaben innerhalb von 7 Tagen, sonst geht die Sendung zurück." }],
    ["德文正文：凭证", ["proof"], { subject: "Zollabfertigung Ihrer Sendung", body: "Für die Verzollung benötigen wir einen Zahlungsnachweis. Bitte senden Sie uns den Zahlungsnachweis zu." }],
    ["日文标题", ["docs"], { subject: "【重要】通関書類のご提出のお願い" }],
    ["日文标题：不全", ["docs"], { subject: "本人確認書類に不備があります（お荷物番号 9000-0010-0104）" }],
    ["日文正文：税", ["tax"], { subject: "国際荷物についてのご連絡", body: "お荷物が到着しました。\n関税のお支払いをお願いいたします。\nお支払い後に配送いたします。" }],
    ["日文正文：凭证", ["proof"], { subject: "お荷物の通関について", body: "税関より確認がありました。購入金額のわかる領収書をご提出ください。期限を過ぎた場合は返送となります。" }],
  ];
  it.each(yes)("%s", (_name, needs, mail) => expect(read(mail)).toEqual(needs));
});

describe("要人去办的信：不认", () => {
  const no: [string, Mail][] = [
    ["广告", { subject: "限时优惠：上传身份证领运费优惠券" }],
    ["广告（英文）", { subject: "20% off: no customs documents needed" }],
    ["广告（德文）", { subject: "Rabatt auf Ihre nächste Sendung", body: "Bitte laden Sie Ihre Zollunterlagen hoch." }],
    ["广告（日文）", { subject: "送料クーポンのお知らせ", body: "通関書類をご提出ください。" }],
    ["已收到资料", { subject: "已收到您的清关资料" }],
    ["资料审核通过", { subject: "您的身份证信息审核通过" }],
    ["清关已完成", { subject: "清关已完成，包裹正在派送", body: "请上传身份证以便下次使用。" }],
    ["付款成功", { subject: "税费支付成功" }],
    ["已收到（繁体）", { subject: "已收到您的清關資料" }],
    ["已收到（英文）", { subject: "We have received your customs documents" }],
    ["通过（英文）", { subject: "Your ID verification was approved" }],
    ["清关完成（英文）", { subject: "Your parcel has cleared customs" }],
    ["付款成功（英文）", { subject: "Payment received: import duties for your shipment" }],
    ["已收到（德文）", { subject: "Wir haben Ihre Zollunterlagen erhalten" }],
    ["清关完成（德文）", { subject: "Verzollung abgeschlossen" }],
    ["已收到（日文）", { subject: "通関書類を受領しました" }],
    ["清关完成（日文）", { subject: "通関手続き完了のお知らせ", body: "通関書類をご提出ください。" }],
    ["说明：如果需要", { subject: "包裹已发出", body: "如海关抽查，需要您提供身份证信息。" }],
    ["说明：可能要（英文）", { subject: "Your parcel has shipped", body: "Customs may require your ID. If requested, please upload your customs documents." }],
    ["说明：可能要（德文）", { subject: "Ihre Sendung ist unterwegs", body: "Falls der Zoll nachfragt, senden Sie bitte Ihre Unterlagen." }],
    ["说明：可能要（日文）", { subject: "発送のお知らせ", body: "税関から連絡があった場合は、通関書類をご提出ください。" }],
    ["说明：不用交", { subject: "包裹已到仓", body: "本线路无需上传身份证，税费已包含在运费里。" }],
    ["防骗提醒", { subject: "包裹安全提醒", body: "请勿向他人提供您的身份证照片。我们不会要求您在链接里填写证件信息。" }],
    ["怎么办的说明", { subject: "转运帮助", body: "如何上传身份证？\nHow to upload your customs documents" }],
    ["取件带证件", { subject: "包裹到站", body: "取件时请提供身份证。" }],
    ["普通发货信", { subject: "您的包裹已出库", body: "转运单号 ZY9000001001，预计 5 天送达。" }],
    ["只说到了海关", { subject: "Your shipment is being processed by customs" }],
    ["银行要身份证", { subject: "银行卡到期，请上传身份证", body: "新卡会用快递寄出。" }],
    ["和物流不相干", { subject: "请上传身份证完成报名" }],
    ["回复：收到了", { subject: "回复：请上传清关资料", body: "您好，已收到您的资料，正在处理。\n\n-----原始邮件-----\n请上传清关资料" }],
    ["退税", { subject: "进口税费退款通知" }],
    ["空的", { subject: "" }],
  ];
  it.each(no)("%s", (_name, mail) => expect(read(mail)).toBeNull());
});

describe("编号", () => {
  const ref = (subject: string, body = "") => readNeedsAction({ subject, body: `${body}\n请上传清关资料` })?.ref;
  it("先认转运单，再订单，再快递单；标题里的先认", () => {
    expect(ref("清关通知", "快递单号：SF0000001234567\n订单号：88000012\n转运单号：zy9000001001")).toEqual({ label: "转运单", no: "ZY9000001001" });
    expect(ref("清关通知 订单号 88000012", "转运单号：ZY9000001001")).toEqual({ label: "订单", no: "88000012" });
    expect(ref("清关通知｜AB9000001001")).toEqual({ label: "编号", no: "AB9000001001" });
    expect(ref("清关通知", "日期 2026-12-24，电话 400-000-0000")).toBeNull();
  });
  it("转运商信里的「订单编号」是它自己的单，写「转运单」；亚马逊的订单号、别家的信照旧", () => {
    const from = (body: string, sender: string) => readNeedsAction({ subject: "请补充清关资料", body, sender })?.ref;
    expect(from("订单编号：88000012", "MyUS <service@myus.com>")).toEqual({ label: "转运单", no: "88000012" });
    expect(from("订单编号：250-9300001-1000001", "MyUS <service@myus.com>")).toEqual({ label: "订单", no: "250-9300001-1000001" });
    expect(from("订单编号：88000012", "DHL <noreply@dhl.com>")).toEqual({ label: "订单", no: "88000012" });
  });
  it("英文、德文、日文的写法", () => {
    expect(ref("Customs", "Order No.: 88000013")).toEqual({ label: "订单", no: "88000013" });
    expect(ref("Customs", "Tracking number 1Z0000000000000001")).toEqual({ label: "运单", no: "1Z0000000000000001" });
    expect(ref("Zoll", "Sendungsnummer: 00340000000000000001")).toEqual({ label: "运单", no: "00340000000000000001" });
    expect(ref("通関", "お問い合わせ番号：9000-0010-0104")).toEqual({ label: "运单", no: "9000-0010-0104" });
  });
});

describe("发件人是不是这家自己的", () => {
  const ask = (sender: string | undefined, body = "") => readNeedsAction({ subject: "请上传清关资料", body, sender })!;
  const warn = (sender: string | undefined, body = "") => senderWarning([ask(sender, body)]);
  it("自己的域名、子域名不提醒", () => {
    expect(ask("MyUS <service@mail.myus.com>").from).toMatchObject({ company: "MyUS", strange: [], unknown: false });
    expect(warn("MyUS <service@mail.myus.com>")).toBeNull();
  });
  it("不是自己的域名写出来", () => {
    expect(warn("MyUS <service@myus-clearance.example>")).toBe("发件人是 myus-clearance.example，先问转运商客服再传");
    expect(warn("MyUS <a@myus.com.example.net>")).toContain("myus.com.example.net");
    expect(warn("notice@customs-upload.example")).toBe("发件人是 customs-upload.example，先问转运商或快递客服再传");
    expect(warn(undefined)).toBe("没记下发件人，先问转运商或快递客服再传");
  });
  it("快递替转运商来要的，也写明是谁发的", () => {
    const dhl = ask("DHL <noreply@dhl.com>", "您委托 MyUS 转运的包裹到了海关");
    expect(senderWarning([dhl])).toBe("发件人是 DHL（dhl.com），不是 MyUS，先问 MyUS 客服是不是它委托的");
    expect(senderWarning([ask("MyUS <a@myus.com>"), dhl, ask("UPS <a@mail.ups.com>", "您委托 MyUS 转运的包裹")])).toBe("有的信发件人是 DHL（dhl.com）、UPS（mail.ups.com），不是 MyUS，先问 MyUS 客服是不是它委托的");
    // 混进不认识的域名、没记下发件人的，按不认识的写
    expect(senderWarning([dhl, ask("MyUS <a@bad.example>")])).toBe("发件人是 dhl.com、bad.example，先问转运商客服再传");
    expect(senderWarning([dhl, ask(undefined, "您委托 MyUS 转运的包裹")])).toBe("发件人是 dhl.com，先问转运商客服再传");
    expect(warn("DHL <noreply@dhl.com.example>", "您委托 MyUS 转运的包裹到了海关")).toBe("发件人是 dhl.com.example，先问转运商客服再传");
    expect(warn("DHL <noreply@dhl.com>")).toBeNull();
    expect(ask("a@bad.example", "ヤマト運輸よりお知らせ").from.company).toBe("黑猫（Yamato）");
    expect(ask("a@bad.example", "轉運四方提醒您").from.company).toBe("转运四方");
    expect(warn("DHL <noreply@dhl.example>")).toBe("发件人是 dhl.example，先问 DHL 客服再传");
  });
  it("官网核实过的域名认得出是哪家", () => {
    for (const [sender, company] of [["a@mail.ecmsglobal.com", "ECMS"], ["a@buyandship.cn", "Buy&Ship"], ["a@dpd.cn", "DPD"]] as const) {
      expect(ask(sender).from).toMatchObject({ company, strange: [] });
      expect(warn(sender)).toBeNull();
    }
  });
  it("名字里塞一个像真的地址，不算数", () => {
    expect(warn('"MyUS <service@myus.com>" <a@bad.example>')).toContain("bad.example");
    expect(warn("MyUS <service@myus.com> <a@bad.example>")).toContain("bad.example");
    expect(warn('"service@myus.com" <a@bad.example>')).toContain("bad.example");
  });
  it("长得像的外文字母写成 xn-- 开头", () => {
    expect(warn("MyUS <a@myu\u0455.com>")).toMatch(/发件人是 xn--/);
  });
  it("只要税费的写「再付」，几封里有对得上的写明是有的信", () => {
    const tax = readNeedsAction({ subject: "请缴纳包裹进口税费", sender: "MyUS <a@bad.example>" })!;
    expect(senderWarning([tax])).toBe("发件人是 bad.example，先问转运商客服再付");
    expect(senderWarning([ask("MyUS <a@myus.com>"), tax])).toBe("有的信发件人是 bad.example，先问转运商客服再传");
  });
});

it("写给人看的话", () => {
  expect(needsText(["tax", "docs"])).toBe("上传清关资料或身份信息、补缴税费");
  expect(NEEDS_SAFETY).toBe("从转运商官网或 App 进去办，别直接点信里的链接");
});

it("繁体的「否則」「填寫」「怎麼」「單號」也照样认", () => {
  expect(read({ subject: "包裹通知", body: "請填寫收件人身份證號碼，否則包裹將被退回。" })).toEqual(["docs"]);
  expect(read({ subject: "包裹通知", body: "怎麼上傳身份證" })).toBeNull();
  expect(readNeedsAction({ subject: "請補交清關資料", body: "轉運單號：ZY9000001001" })?.ref).toEqual({ label: "转运单", no: "ZY9000001001" });
});
