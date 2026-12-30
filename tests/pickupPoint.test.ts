/** 轨迹写着到了国内自提点（shared/domain/pickupPoint.ts）。轨迹都是编的或公开的说法。 */
import { describe, expect, it } from "vitest";
import { atPickupPoint, pickupLines } from "../shared/domain/pickupPoint.ts";

const lines = (text: string) => text.trim().split("\n");

describe("认得出到了自提点", () => {
  it.each(lines(`
Item arrival at collection point for pick-up（CHINA）
Arrival at collection point for pick-up (Inb)
Arrived at the pick-up point
Arrived at UPS Access Point
Available for pickup（HANGZHOU, CN）
Available for pickup until Jan 5
Ready for pickup by Jan 5
Ready for pickup with your ID card
Ready for collection
Awaiting collection by recipient
Awaiting collection by the consignee as requested
Held at FedEx location for recipient pickup
Delivered to parcel locker
Your parcel has been stored in Cainiao station, please collect it
Delivery attempted. Item available for pickup at post office
Delivered to parcel locker, please collect within 3 days
Delivered to pickup point, please collect with pick-up code
Please collect your parcel from the locker
Please collect from Cainiao station
Arrived at pickup point, pending collection by recipient
Available for pickup upon presentation of ID
Released by customs. Item arrival at collection point for pick-up
Customs clearance completed, item available for pickup
快件已到达【杭州文三路自提点】，请及时取件
您的快件已暂存至【菜鸟驿站文三路店】，请凭取件码 1-2-3456 及时领取
快件已存放至丰巢快递柜，请在 24 小时内取件，逾期将退回
快件已放入丰巢，请及时取件，逾期未取将退回
快递员已将快件放入丰巢柜，请凭取件码取件
快件已到达自提点，请及时取件，如有疑问请联系快递员
如有疑问请致电 000。包裹已入柜，请凭取件码取件
您的快件已由【文三路代收点】代收
【文三路菜鸟驿站】已代收
邮件已送达【朝阳邮政自提点】，待收件人自取
请前往文三路驿站取件
等待收件人取件
投柜成功
快件已到達自提點，請及時取件
海关已放行，快件已到达菜鸟驿站，请凭取件码取件
税费已付清，快件已到达菜鸟驿站，请凭取件码取件
身份审核已通过，快件已到达菜鸟驿站，请取件
请收件人凭有效证件领取
快件已到达菜鸟驿站，请凭有效证件领取
快件已到达菜鸟驿站，请到店领取 凭证件或取件码
快件已到达【兴旺百货站点代收点】，请及时取件
请凭身份证办理取件
快件已到达菜鸟驿站，请凭身份证办理取件
快件已到達菜鳥驛站，請憑身份證辦理取件
快件已到达菜鸟驿站，请到前台办理取件手续
邮件已到达【朝阳邮政自提点】，请携带身份证前往办理领取
驿站已办理入库，请及时取件
已完成申报，快件已到达菜鸟驿站，请取件
手续已办理完毕，快件已到达菜鸟驿站，请取件
重新派送，快件已放入丰巢快递柜，请取件
快件已放入丰巢柜，超时需付费取件，请尽快取件
快件已放入快递柜，超时将被收回，请尽快取件
快件已放入丰巢，请及时取件，逾期丢失概不负责
您的快件已满 24 小时，请尽快到丰巢快递柜取件`))("%s", (text) => expect(atPickupPoint(text)).toBe(true));

  it.each(lines(`
快件已到达菜鸟驿站，请及时取件，取件时请当面查验
快件已到达菜鸟驿站，请及时取件，如有破损请拒收
快件已到达菜鸟驿站，请及时取件，如有破损，请当面拒收
快件已存放至【机场路丰巢快递柜】，请凭取件码取件
快件已到达【海关宿舍菜鸟驿站】，请凭取件码取件
快件已到达【税务局宿舍代收点】，请凭取件码取件
快件已到达【进口超市代收点】，请凭取件码取件
您的快件已由【仓前驿站】代收`))("提到海关、拒收这些字，说的不是这个包裹：%s", (text) => expect(atPickupPoint(text)).toBe(true));
});

describe("也写着请来领取，可是有事要办、东西不在那儿：不算", () => {
  it.each(lines(`
海关查验，请收件人携带证件到海关领取
邮件被海关扣留，请收件人凭通知单前往领取
邮件被海关扣留。请收件人凭通知单前往领取
郵件被海關扣留，請收件人憑通知單領取
请收件人到邮局海关窗口自取
请到海关自提点领取
快件被扣押，请收件人前往领取
请持身份证到国际邮件互换局领取
请补缴税款后领取
请缴纳关税后凭单取件
待缴税，缴清后请到邮局领取
请提供身份证信息，审核后领取
货物已到达机场货站，请收件人提货
货物在浦东机场，请收件人自行提货
快件到达口岸，待客户提货
已到监管仓，待客户提货
清关中，待客户自提
Held at customs for collection by recipient
Held by customs. Available for pickup upon release
Available for pickup after customs clearance
Available for pickup upon payment of duties
Ready for collection after payment
Import duty payable before collection. Ready for collection
Held at airport warehouse for pickup
Item held at Office of Exchange for collection
Arrived at pickup location of carrier, pending customs
Arrived at pickup point, pending inspection
Duty unpaid, please collect payment from consignee
Please collect customs duty before delivery
Please collect the documents for customs
Please collect signature from consignee
Please collect from sender
Shipping documents ready for collection`))("被扣着、要补税交证件、收的是钱和文件：%s", (text) => expect(atPickupPoint(text)).toBe(false));

  it.each(lines(`
【上海市】邮件需申报，请前往办理后领取
郵件需申報，請前往辦理後領取
邮件未申报，请收件人领取
请填写申报单后到驿站领取
请办理手续后领取
请先办理相关手续，再到驿站领取
请先办手续再领取
手续办完后请到驿站领取
快件异常，请联系客服处理后领取
Available for collection, declaration required`))("要先去申报、办完手续才能领：%s", (text) => expect(atPickupPoint(text)).toBe(false));

  it.each(lines(`
已到达菜鸟驿站中转场
已到达菜鸟驿站仓库，等待分拨
已到达【菜鸟驿站】集散中心
已到达菜鸟驿站华东区域分拨中心
Arrived at Cainiao station sorting center
已送达【兔喜快递超市】分拨点，下一站派送
驿站拒收，重新派送
已到达【文三路驿站】。驿站拒收，重新派送
已到达快递柜，柜满，等待派送
已到达【文三路驿站】，正在等待派送
放入快递柜超时，快递员已取出
取件码已失效，请联系驿站重新获取
快件已放入快递柜，取件码已失效
快件丢失，请到驿站领取赔偿
包裹破损，请到网点领取赔偿
Refused by pickup point. Available for pickup
Arrived at pickup location, re-delivery arranged
Package lost, please collect compensation at pickup point`))("驿站的中转场、没放成、又拿走、丢了：%s", (text) => expect(atPickupPoint(text)).toBe(false));
});

describe("还没到、有条件的、快递员来取的，都不算", () => {
  it.each(lines(`
Out for delivery
Awaiting pickup
Pickup scheduled
Order Pick-up Service
Picked up
Collected
Released from customs, awaiting pickup by courier
Ready for pickup by carrier
Held for pickup by airline
Shipment ready for scheduled pickup
Will be delivered to a pick-up point
Not yet available for pickup
If you are not home, the parcel is available for pickup
Item returned, not collected at pickup point
Unable to deliver to parcel locker
Arrived at Cainiao sorting center
Addressee requests own pick-up
派送中，如需自提请联系快递员
正在派送至【文三路驿站】
快件即将放入丰巢快递柜
快件将由文三路驿站代收
快件已发往文三路驿站
快件离开【上海转运中心】，已发往【杭州自提点】
由【文三路驿站】派送
待取件
已取件
快递员正在取件
等待快递员上门取件
已通知快递员。请等待取件
快件派送中，请准备取件
如果您不在家，快件将放到驿站
您也可到网点自提
客户要求放驿站
柜满，未能放入快递柜
快件存在破损，驿站拒收
超时未取，已从丰巢快递柜退回
快件暂存网点，等待派送
快件未放入快递柜
没有放到驿站，请联系快递员
快件未到达自提点
请到驿站领取发票
快件已到达【杭州西湖营业点】`))("%s", (text) => expect(atPickupPoint(text)).toBe(false));

  it("空的、特别长的", () => {
    for (const text of ["", null, undefined, "已".repeat(5000)]) expect(atPickupPoint(text)).toBe(false);
  });
});

describe("要在国内才算（新的在前）", () => {
  const cases: [string, string[], number][] = [
    ["写着中国", ["Item arrival at collection point for pick-up（CHINA）"], 1],
    ["认不出的城市，写了国家代码", ["Available for pickup（YIWU, CN）"], 1],
    ["单号里的 CN 不是国家", ["Available for pickup（EX123456789CN）"], 0],
    ["德国、日本、香港、台湾的不算", ["Item arrival at collection point for pick-up（GERMANY）"], 0],
    ["日本的", ["快件已到达自提点（东京）"], 0],
    ["香港的", ["已到达驿站（香港）"], 0],
    ["台湾的", ["已到達自提點（臺北）"], 0],
    ["没写地方，看前面最近一条在哪", ["Ready for pickup", "Out for delivery", "Arrived at delivery office（SHANGHAI）", "Departed（TOKYO）"], 1],
    ["前面最近一条在国外", ["Ready for pickup", "Departed（TOKYO）", "Arrived（SHANGHAI）"], 0],
    ["前面是出口互换局：已经往国外走了", ["Available for pickup", "Outward office of exchange（SHANGHAI）"], 0],
    ["哪条都没写地方", ["Ready for pickup", "Out for delivery"], 0],
    ["句子里有 to，地方在括号里", ["Delivered to parcel locker, please collect within 3 days（HANGZHOU）"], 1],
    ["句子里有 to，括号里是国外", ["Delivered to parcel locker（TOKYO）", "Arrived（SHANGHAI）"], 0],
    ["在国内，可是被海关扣着", ["邮件被海关扣留，请收件人凭通知单前往领取（上海）"], 0],
    ["到了自提点以后又被扣的", ["Held at customs for collection by recipient（CHINA）", "Item arrival at collection point for pick-up（CHINA）"], 0],
    ["丰巢、驿站只有国内有", ["快件已放入丰巢，请及时取件"], 1],
    ["后面又提醒取件：一共两条", ["Awaiting collection by recipient（CHINA）", "Item arrival at collection point for pick-up（CHINA）", "Out for delivery（CHINA）"], 2],
    ["后面又开始派送：不算", ["Out for delivery（CHINA）", "Item arrival at collection point for pick-up（CHINA）"], 0],
    ["后面退回去了：不算", ["超时未取，已从丰巢快递柜退回", "快件已放入丰巢，请及时取件"], 0],
    ["没有轨迹", [], 0],
  ];
  it.each(cases)("%s", (_, track, count) => expect(pickupLines(track)).toBe(count));
});
