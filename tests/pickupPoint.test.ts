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
快件已到達自提點，請及時取件`))("%s", (text) => expect(atPickupPoint(text)).toBe(true));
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
    ["丰巢、驿站只有国内有", ["快件已放入丰巢，请及时取件"], 1],
    ["后面又提醒取件：一共两条", ["Awaiting collection by recipient（CHINA）", "Item arrival at collection point for pick-up（CHINA）", "Out for delivery（CHINA）"], 2],
    ["后面又开始派送：不算", ["Out for delivery（CHINA）", "Item arrival at collection point for pick-up（CHINA）"], 0],
    ["后面退回去了：不算", ["超时未取，已从丰巢快递柜退回", "快件已放入丰巢，请及时取件"], 0],
    ["没有轨迹", [], 0],
  ];
  it.each(cases)("%s", (_, track, count) => expect(pickupLines(track)).toBe(count));
});
