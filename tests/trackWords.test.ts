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

  it("还没发生的、正在办的，不说成办好了", () => {
    all([
      ["Your package will be delivered", null],
      ["The package is being delivered", "派送中"],
      ["Your package will be delivered today", "预计今天送到"],
      ["Your item will be returned to sender", "要退回寄件人"],
      ["The parcel is being returned to sender", "退回途中"],
      ["The item will be released by customs", null],
      ["Shipment is being cleared by customs", null],
      ["Your package will arrive at Tokyo", null],
      ["Arriving at Tokyo", "快到东京了"],
      ["Leaving Tokyo", "正离开东京"],
      ["Your order has been received", "订单已收到，还没交给承运商"],
      ["Delivered to agent for final delivery", "已交给代收方，由代收方转交"],
      ["Sorting", "分拣中"],
      ["Loading", "装车中"],
      ["Unloading", "卸车中"],
      ["Processed", "已处理"],
      ["Processing", "处理中"],
      ["Awaiting flight", "等航班"],
      ["Customs inspection completed", "海关查验已结束"],
      ["Presumed lost", "包裹可能丢了"],
      ["Undelivered", "没送成"],
      ["Sent Back To Sender", "退回途中"],
      ["In Transit To Destination, Arriving Late", "运输途中，会比原来说的晚到"],
      ["Pending", null],
      ["Customs clearance, pending", null],
      ["Delivered（attempt failed）", null],
      ["Delivered（未妥投）", null],
      ["Customs clearance completed（not released）", null],
    ]);
  });

  it("大写开头的普通词不当成地名、人名、公司名", () => {
    const words = ["Arriving Soon", "Arriving Tomorrow", "Arriving By Monday", "Arrived On Monday", "Arrival Delayed", "ARRIVAL DELAYED", "Departure Delayed", "DEPARTURE CANCELLED", "Arrival Notice", "ARRIVAL NOTICE SENT", "Arrival Pending", "Left For Delivery", "In Progress", "In Production", "At Sea", "In Return", "At Risk", "Handed over to Final Delivery", "Departed From Origin Without Scan", "Sent To Wrong Address", "Arrived at Not Available", "Arrived at Tokyo Not Processed", "Scanned at Wrong Facility", "Arrived At Wrong Facility", "Received In Damaged Condition", "Sent To Lost And Found"];
    all(words.map((w) => [w, null]));
    all([
      ["Left Notice", "没人在，留了通知单"],
      ["Left With Neighbor", "已送到邻居"],
      ["Left In Safe Place", "已送到约好的安全位置"],
      ["Left At Front Door", "已送到门口"],
      ["Held at Post Office, At Customer Request", "留在邮局，等处理，按收件人的要求"],
      ["Arrived at PORTLAND, OR", "到达 PORTLAND, OR"],
    ]);
  });

  it("谁收的、谁拿走的分清楚", () => {
    all([
      ["Received by recipient", "收件人已收到"],
      ["Received by customer", "收件人已收到"],
      ["Received by customs", "海关已收到"],
      ["Received by sender", "寄件人已收到"],
      ["Received by destination facility", "目的地网点已收到"],
      ["Accepted by recipient", null],
      ["Picked up by customs", null],
      ["Received by Royal Mail", "Royal Mail 已揽收"],
      // 送件的来取，还是收件人来取，光看这几个字分不出
      ["Collected", "已取件"],
      ["Awaiting pickup", "等待取件"],
      ["Received", "已收到包裹"],
    ]);
  });

  it("地方：同名的外国城市不认错，机场不猜是哪头的", () => {
    all([
      ["Arrived at London, KY", "到达 London, KY"],
      ["Arrived at Paris, TX", "到达 Paris, TX"],
      ["Arrived at Los Angeles, CA", "到达洛杉矶"],
      ["Arrived at Frankfurt, DE", "到达法兰克福"],
      ["Arrived at Frankfurt - Germany", "到达法兰克福"],
      ["Out for delivery（London, KY）", "派送中"],
      ["Arrived at airport", "到达机场"],
      ["Arrived at airport of departure", "到达始发机场"],
    ]);
  });

  it("德文、日文意思要准", () => {
    all([
      ["Die Sendung wurde abgeholt", "已取件"],
      ["Empfänger nicht angetroffen", "送的时候没人在"],
      ["Die Sendung konnte nicht zugestellt werden", "没送成"],
      ["Die Sendung wurde nicht zugestellt", null],
      ["Zustellung", null],
      ["持ち戻り", "没送成，已带回"],
      ["持戻（ご不在）", "送的时候没人在，已带回"],
      ["住所不明", "地址不对或不全"],
      ["差出人に返送済み", "已退回寄件人"],
      ["配達店到着", "已到派送网点"],
      ["配達予定", "已安排派送"],
      ["未配達", null],
      ["お届け先にお届けできませんでした", null],
    ]);
  });

  it("各家常见的标准句子", () => {
    all([
      // 万国邮联
      ["Item presented to export Customs/Security", "已交给出口海关、安检"],
      ["Item held by export Customs/Security", "被出口海关、安检留下，等处理"],
      ["Arrival at transit office of exchange", "到达中转互换局"],
      ["Item into sorting centre", "到达分拣中心"],
      ["Item out of sorting centre", "离开分拣中心"],
      ["Item held at delivery depot", "留在派送网点，等处理"],
      ["Receive item from customer (Otb)", "已揽收"],
      ["Send item abroad (EDI-received)", "已发往国外"],
      ["Send item to customs (Inb)", "已交给海关"],
      ["Deliver item (Inb)", "已送达"],
      ["Unsuccessful item delivery attempt (Inb)", "送了一次，没送成"],
      ["Absence. Attempted delivery.", "没人在，送了一次，没送成"],
      // USPS
      ["Arrived Shipping Partner Facility, USPS Awaiting Item", "到达合作物流公司的网点，USPS 还没收到货"],
      ["Out for Delivery, Expected Delivery by 9:00pm", "派送中，预计 9:00pm 前送到"],
      ["Processed Through USPS International Service Center", "USPS 国际处理中心已处理"],
      ["Delivered, To Original Sender", "已退回寄件人"],
      ["Notice Left (No Secure Location Available)", "没有安全的地方放，留了通知单"],
      ["Delivery Attempted - No Access to Delivery Location", "送了一次，没送成，进不去送货的地方"],
      ["Arrived at Unit", "到达派送网点"],
      ["Awaiting Delivery Scan", "等派送扫描"],
      ["Unclaimed/Being Returned to Sender", "没人领，退回途中"],
      // UPS
      ["Order Processed: Ready for UPS", "发件人已打面单，UPS 还没收到货"],
      ["We Have Your Package", "已揽收"],
      ["Departed from Facility", "离开网点"],
      ["Delivered to UPS Access Point", "已送到 UPS 自提点"],
      ["Your package is pending release from a Government Agency. Once they release it, your package will be on its way.", "等政府部门放行"],
      ["The customer was not available when UPS attempted delivery.", "送的时候没人在"],
      ["Your package was released by the customs agency.", "清关完成，海关已放行"],
      ["The receiver was not available for delivery. We'll make a second attempt the next business day.", "送的时候没人在，下一个工作日再送一次"],
      ["The package was refused by the receiver and will be returned to the sender.", "收件人拒收，要退回寄件人"],
      // FedEx
      ["Held at FedEx location for recipient pickup", "可以去 FedEx 网点自提了"],
      ["Tendered at FedEx location", "已交到 FedEx 网点"],
      ["At FedEx destination facility", "在 FedEx 目的地网点"],
      ["Arrived at FedEx location", "到达 FedEx 网点"],
      ["Unable to deliver shipment - Returned to shipper", "没送成，已退回寄件人"],
      // DHL
      ["Processed at LEIPZIG - GERMANY", "LEIPZIG 已处理"],
      ["Arrived at Sort Facility LEIPZIG - GERMANY", "到达 LEIPZIG 分拣中心"],
      ["Departed Facility in LEIPZIG - GERMANY", "离开 LEIPZIG 的网点"],
      ["Clearance processing complete at LEIPZIG - GERMANY", "LEIPZIG 清关完成"],
      ["Arrived at Delivery Facility in DEMOVILLE - JAPAN", "到达 DEMOVILLE 的派送网点"],
      ["Delivered - Signed for by: J DEMO", "已送达，有人签收"],
      ["Shipment has departed from a DHL facility", "离开 DHL 网点"],
      ["Arrived at DHL Sort Facility LEIPZIG - GERMANY", "到达 LEIPZIG DHL 分拣中心"],
      ["Forwarded for delivery", "已转去派送"],
      ["Address information needed; contact DHL", "地址不对或不全，要联系 DHL"],
      ["Awaiting collection by the consignee as requested", "等收件人自提"],
      ["Further clearance processing is required", "还要继续办清关"],
      // Royal Mail
      ["Sender despatching item", "寄件人正在寄出"],
      ["Item Leaving the UK", "正离开英国"],
      ["Item despatched to local delivery office", "发往派送网点"],
      ["Attempted delivery - No answer", "送了一次，没送成，没人应门"],
      ["Delivered to your Safeplace", "已送到约好的安全位置"],
      // 亚马逊
      ["Carrier picked up the package.", "已揽收"],
      ["Package left the shipper facility", "离开发货方仓库"],
      ["Your package was left near the front door or porch.", "已送到门口"],
      ["Package was handed directly to a resident.", "已当面交给住的人"],
      // 云途、燕文、4PX、菜鸟
      ["Last mile tracking number received", "已拿到派送段单号"],
      ["Yanwen Pickup scan", "燕文已揽收"],
      ["Yanwen facility - Outbound", "离开燕文网点"],
      ["Shipment arrived at facility and measured", "到达网点，已称重量尺寸"],
      ["Depart from facility to service provider", "离开网点，发往承运商"],
      ["Released from customs: customs cleared.", "清关完成，海关已放行"],
      ["Package ready for shipping from warehouse", "仓库已备好，等发出"],
      ["Leaving from departure country/region", "正离开始发国"],
      ["4px picked up shipment.", "4PX 已揽收"],
      ["YunExpress facility - Inbound", "到达 YunExpress 网点"],
      ["Import customs clearance success", "进口清关完成，已放行"],
      ["Inbound in sorting center", "到达分拣中心"],
      ["Outbound in sorting center", "离开分拣中心"],
      ["[Shanghai] Departed from sorting center", "离开分拣中心（上海）"],
      ["Departed from Tokyo to Shanghai", "离开东京，发往上海"],
      // 日本
      ["国際交換支店に到着", "到达国际互换局"],
      ["依頼受付（配達日・時間帯変更）", "已改派送时间"],
      ["配達完了（宅配ボックス）", "已放进快递柜"],
      ["ご来店予定（保管中）", "等收件人来取"],
      ["⇒配達完了", "已送达"],
      ["持戻（休業・定休日）", "送的时候单位没开门，已带回"],
      ["ご不在のため営業所に持ち帰りました", "送的时候没人在，已带回"],
      ["置き配完了", "已送达，放在约好的地方"],
      ["通関保留", "被海关留下，等处理"],
      ["↓輸送中", "运输途中"],
      // 德国
      ["Annahme verweigert", "收件人拒收"],
      ["Ihr Paket ist unterwegs", "运输途中"],
      ["Das Paket wurde zugestellt", "已送达"],
      ["Die Sendung wurde an einen Nachbarn zugestellt", "已送到邻居"],
      ["Die Sendung wurde in das Zustellfahrzeug geladen. Die Zustellung erfolgt voraussichtlich heute.", "派送中，预计今天送到"],
      ["Die Sendung wird in eine Filiale gebracht", "正送去自提网点"],
      ["Die Sendung wurde im Export-Paketzentrum bearbeitet", "出口包裹中心已处理"],
      ["Der Empfänger hat die Sendung in der Filiale abgeholt", "收件人已自提"],
    ]);
  });

  it("地方认不出、只认得出国家的，中文里不重复写", () => {
    all([
      ["Out for delivery（SOMEWHERE-KU）", "派送中"],
      ["Out for delivery（SOMEWHERE, JAPAN）", "派送中"],
      ["Arrived at Shanghai（Shanghai City）", "到达上海"],
    ]);
  });

  it("【】里写得很长、还带中文电话的：句子照翻，地方留原文", () => {
    all([
      ["The shipment has arrived at【DM delivery Eastgate Riverside Meadows North，Contact：演示联系人电话000号】", "到达 DM delivery Eastgate Riverside Meadows North"],
      ["快件已到达【DM delivery Eastgate Riverside Meadows North，Contact：演示联系人电话000号】", null],
      ["The shipment has not arrived at【DM delivery Eastgate Riverside Meadows North，Contact：演示联系人电话000号】", null],
    ]);
  });

  it("【】里的地方不认得、写法又怪的：句子照翻，地方留原文", () => {
    all([
      ["The shipment has arrived at【Demo Hub (East Wing)】", "到达 Demo Hub (East Wing)"],
      ["The shipment has arrived at【Demo Yard in Eastgate】", "到达 Demo Yard in Eastgate"],
      ["The shipment has departed from 【Unit 4 at Demo Park】 ,has been sent to  【Shanghai Distribution Center】", "离开 Unit 4 at Demo Park，发往上海分拨中心"],
      ["mail leave【Demo Eastgate Riverside，Contact：演示联系人电话000号，演示路 1 号演示大厦演示楼层】， ing Send to Next stop【上海】", "离开 Demo Eastgate Riverside，发往上海"],
      // 没有【】的，不认得还是不翻
      ["The shipment has arrived at Demo Hub (East Wing)", null],
      ["The shipment has arrived at demo yard in eastgate", null],
      ["The shipment has not arrived at【Demo Hub (East Wing)】", null],
    ]);
  });
});

it("v3.18.1 DPD 中国的「Order Printed」", () => {
  expect(trackZh("Order Printed")).toBe("已打面单，还没交给承运商");
});
