/** v3.14.0 物流轨迹的中文：都是各家承运商公开的标准写法，地名、公司名是编的或者大城市。 */
import { describe, expect, it } from "vitest";
import { trackZh } from "../src/domain/trackWords.ts";

const all = (rows: [string, string | null][]) => expect(Object.fromEntries(rows.map(([s]) => [s, trackZh(s)]))).toEqual(Object.fromEntries(rows));

describe("trackZh", () => {
  it("邮政：互换局、海关、处理中心", () => {
    all([
      ["Handed over to the carrier（Shanghai City）", "已交给承运商（上海）"],
      ["Departure from Office of Exchange（Shanghai City）", "离开国际互换局（上海）"],
      ["Customs clearance completed（Shanghai City）", "清关完成，海关已放行（上海）"],
      ["Pending inspection at the customs（Shanghai City）", "等待海关查验（上海）"],
      ["Handed over to export customs（Tokyo）", "已交给出口海关（东京）"],
      ["Posting/Collection（JAPAN）", "已揽收（日本）"],
      ["Arrival at outward office of exchange", "到达出口互换局"],
      ["Dispatch from outward office of exchange", "从出口互换局发出"],
      ["Arrival at inward office of exchange", "到达进口互换局"],
      ["Departure from inward office of exchange", "离开进口互换局"],
      ["Item held at inward office of exchange", "留在进口互换局，等处理"],
      ["Arrived at Processing Centre (Inward Office of Exchange)", "到达处理中心（进口互换局）"],
      ["Released from Customs / Despatched from Processing Centre (Inward Office of Exchange)", "清关完成，海关已放行，从处理中心（进口互换局）发出"],
      ["Handed over to Carrier / Left for destination", "已交给承运商，发往目的地"],
      ["Process Completed for Departure (Electronic Customs Information Submitted)", "出口手续已办好（电子报关信息已提交）"],
      ["Sorting completed from the processing center", "处理中心已分拣"],
      ["Item presented to import Customs", "已交给进口海关"],
      ["Item returned from import Customs", "进口海关处理完，已交回邮局"],
      ["Item out for physical delivery", "派送中"],
      ["Item arrival at collection point for pick-up", "可以去自提了"],
      ["Processing at delivery Post Office", "派送网点处理中"],
      ["Waiting for tax payment", "等待缴税"],
      ["Waiting for the receipient to submit the declaration materials to the customs", "等收件人向海关提交申报材料"],
      ["Held by customs", "被海关留下，等处理"],
      ["Returning", "退回途中"],
    ]);
  });

  it("快递：FedEx、UPS、USPS、DHL、亚马逊", () => {
    all([
      ["Shipment information sent to FedEx", "寄件信息已发给 FedEx，还没收到货"],
      ["Left FedEx origin facility", "离开 FedEx 始发网点"],
      ["Arrived at FedEx hub", "到达 FedEx 枢纽"],
      ["Departed FedEx hub", "离开 FedEx 枢纽"],
      ["At local FedEx facility", "在当地 FedEx 网点"],
      ["At local FedEx facility, Your package is expected to arrive on the scheduled delivery date", "在当地 FedEx 网点，预计按原定日期送到"],
      ["At destination sort facility", "在目的地分拣中心"],
      ["International shipment release - Import", "进口清关完成，已放行"],
      ["Clearance delay - Import, A Personal Effects form or self-clearance is required.", "进口清关延误：要填个人物品申报表，或者自己去清关"],
      ["On the way, A trusted third-party vendor is on the way with your package.", "运输途中，由合作的派送公司送来"],
      ["On the way, Package available for clearance", "运输途中，可以办清关了"],
      ["Picked up, Package received by FedEx", "已揽收，FedEx 已收到货"],
      ["Order Pick-up Service", "已预约上门取件"],
      ["Shipping Label Created, USPS Awaiting Item", "已打面单，USPS 还没收到货"],
      ["USPS in possession of item", "USPS 已收到货"],
      ["Picked Up by Shipping Partner", "合作物流公司已揽收"],
      ["Departed Shipping Partner Facility", "离开合作物流公司的网点"],
      ["Arrived at USPS Regional Destination Facility", "到达 USPS 目的地区域处理中心"],
      ["Arrived at Post Office", "到达邮局"],
      ["Delivered to Agent, Front Desk/Reception/Mail Room", "已送达，由前台或收发室代收"],
      ["Delivered, Front Door/Porch", "已送到门口"],
      ["Processed at LEIPZIG - GERMANY", null],
      ["Shipment is out with courier for delivery", "派送中"],
      ["Package arrived at an Amazon facility", "到达 Amazon 网点"],
      ["Package has left the carrier facility", "离开承运商网点"],
      ["Customer not available or business closed", "送的时候没人在"],
    ]);
  });

  it("带名字的网点、几句连在一起的", () => {
    all([
      ["The shipment has arrived at【Demo Port Station】", "到达 Demo Port 站"],
      ["The shipment has arrived at【Shanghai Distribution Center】", "到达上海分拨中心"],
      ["The shipment has departed from 【Demo Port Station】 ,has been sent to  【Shanghai Distribution Center】", "离开 Demo Port 站，发往上海分拨中心"],
      ["Shipment loaded at 【Demo Port Station】, prepare to send to  【Demoville Service Depot】", "在 Demo Port 站装车，准备发往 Demoville 服务网点"],
      ["The shipment has been collected by DEMO Express", "DEMO Express 已揽收"],
      ["Your shipment has been signed off by the receiver. Thank you for using DEMO Express. Looking forward to serving you again", "收件人已签收"],
      ["Arrival at the Demoport Center（Osaka）", "到达 Demoport 中心（大阪）"],
      ["Arrived at Hebron, KY", "到达 Hebron, KY"],
      ["The shipment has arrived at【demo-port 2F_A】", "到达 demo-port 2F_A"],
      ["The shipment has arrived at【Demo Hub chekiang，地址：编的路 1 号】", "到达 Demo Hub chekiang"],
      ["mail arrive【Demo集散点】", "到达 Demo集散点"],
      ["mail leave【Demo集散点】， ing Send to Next stop", "离开 Demo集散点，发往下一站"],
      ["mail leave【Demo集散点】， ing Send to Next stop【上海】", "离开 Demo集散点，发往上海"],
      ["Vehicle departed", "车辆已发车"],
    ]);
  });

  it("日文、德文", () => {
    all([
      ["発送済み", "已发出"],
      ["発送済み（東京都）", "已发出（东京）"],
      ["発送済み（デモ営業所（デモ））", "已发出"],
      ["国際交換局から発送", "离开国际互换局"],
      ["税関検査のため税関へ提示", "已交给海关"],
      ["お届け先にお届け済み", "已送达"],
      ["引受", "已揽收"],
      ["Die Sendung wurde erfolgreich zugestellt.", "已送达"],
      ["Die Sendung wurde im Ziel-Paketzentrum bearbeitet.", "目的地包裹中心已处理"],
    ]);
  });

  it("已经是中文的不翻；拿不准的不翻", () => {
    all([
      ["快件已到达【上海转运中心】", null],
      ["已签收（Shanghai City）", null],
      ["配送中", null],
      ["保管中（东京）", null],
      ["已离开 FedEx 网点", null],
      ["", null],
      ["Something nobody has ever written", null],
      // 可能是人名
      ["Delivered to John Demo", null],
      ["Picked up by John Demo", null],
      // 只认得一半的，不说一半
      ["Out for delivery, blah blah zzz", null],
      ["Not delivered", null],
      ["Customs clearance not completed", null],
    ]);
    expect(trackZh(null)).toBeNull();
  });

  it("地方认不出、只认得出国家的，中文里不重复写", () => {
    all([
      ["Out for delivery（SOMEWHERE-KU）", "派送中"],
      ["Out for delivery（SOMEWHERE, JAPAN）", "派送中"],
      ["Arrived at Shanghai（Shanghai City）", "到达上海"],
    ]);
  });
});
