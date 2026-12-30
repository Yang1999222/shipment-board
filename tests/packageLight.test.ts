/** R1.10 包裹状态灯：阶段 × 轨迹 → 灯（v3 文档 §2.2.1 的表）。 */
import { describe, expect, it } from "vitest";
import { combineLights, inCustoms, packageLight, packagePhase, staleHours, type LightPackage, type PackagePhase } from "../shared/domain/packageLight.ts";
import { homeColumnForShipment } from "../src/lib/homePipeline.ts";
import { shipmentLight } from "../src/lib/shipmentLight.ts";
import type { ApiOrder } from "../src/lib/ordersApi.ts";
import { apiOrderToShipments } from "../src/lib/serverOrders.ts";
import type { Shipment } from "../src/types.ts";

const NOW = Date.parse("2026-12-25T04:00:00Z");
const ago = (h: number) => new Date(NOW - h * 3_600_000).toISOString();
const pkg = (over: Partial<LightPackage>): LightPackage => ({ stage: "in_transit", trackingNo: "DEMO-JP-0001", latest: "离开转运中心", lastEventAt: ago(5), ...over });
const color = (over: Partial<LightPackage>) => packageLight(pkg(over), NOW).color;

describe("阶段 × 单号 × 轨迹", () => {
  const cases: [string, Partial<LightPackage>, [string, string, string, string]][] = [
    ["待发货", { stage: "pending_ship", latest: "卖家已打印面单" }, ["gray", "gray", "gray", "red"]],
    ["运输中", {}, ["none", "none", "blue", "red"]],
    ["清关中", { latest: "进口清关处理中" }, ["none", "none", "yellow", "red"]],
    ["待取件", { stage: "awaiting_pickup" }, ["yellow", "yellow", "yellow", "red"]],
    ["已入仓", { stage: "at_warehouse" }, ["purple", "purple", "purple", "purple"]],
    ["已签收", { stage: "delivered" }, ["green", "green", "green", "green"]],
    ["已取消", { stage: "cancelled" }, ["none", "none", "none", "none"]],
  ];
  it.each(cases)("%s", (_, over, [noNumber, noEvent, fresh, old]) => {
    expect(color({ ...over, trackingNo: "", lastEventAt: null })).toBe(noNumber);
    expect(color({ ...over, lastEventAt: null })).toBe(noEvent);
    expect(color({ ...over, lastEventAt: ago(47) })).toBe(fresh);
    expect(color({ ...over, lastEventAt: ago(48) })).toBe(old);
  });

  it("字：96 小时以内写小时，再久写天；空心的说为什么", () => {
    expect(packageLight(pkg({ latest: "清关中", lastEventAt: ago(72) }), NOW).text).toBe("清关中 · 停更 72 小时");
    expect(packageLight(pkg({ lastEventAt: ago(95) }), NOW).text).toBe("国际运输 · 停更 95 小时");
    expect(packageLight(pkg({ lastEventAt: ago(121) }), NOW).text).toBe("国际运输 · 停更 5 天");
    expect(packageLight(pkg({ trackingNo: " ", lastEventAt: null }), NOW).title).toBe("国际运输，还没填单号");
    expect(packageLight(pkg({ lastEventAt: null }), NOW).title).toBe("国际运输，还没查到物流");
  });
});

describe("停更从哪一刻算", () => {
  it("换了新单号重新算 48 小时", () => {
    expect(staleHours(pkg({ lastEventAt: ago(120), trackingSince: ago(1) }), NOW)).toBeNull();
    expect(staleHours(pkg({ lastEventAt: ago(120), trackingSince: ago(50) }), NOW)).toBe(50);
    expect(staleHours(pkg({ lastEventAt: ago(60), trackingSince: ago(120) }), NOW)).toBe(60);
  });

  it("新单号还没查到轨迹：48 小时内空心，超过了才红", () => {
    expect(packageLight(pkg({ lastEventAt: ago(120), trackingSince: ago(1) }), NOW)).toMatchObject({ color: "none", title: "国际运输，新单号还没查到物流" });
    expect(color({ lastEventAt: ago(120), trackingSince: ago(50) })).toBe("red");
    expect(color({ lastEventAt: ago(2), trackingSince: ago(50) })).toBe("blue");
    // 从来没有过轨迹的也一样
    expect(color({ lastEventAt: null, trackingSince: ago(1) })).toBe("none");
    expect(color({ lastEventAt: null, trackingSince: ago(50) })).toBe("red");
    expect(color({ lastEventAt: null })).toBe("none");
  });

  it("时间写在将来的轨迹不算", () => {
    expect(staleHours(pkg({ lastEventAt: ago(-9) }), NOW)).toBeNull();
    expect(color({ lastEventAt: ago(-0.5) })).toBe("blue");
  });
});

describe("认清关", () => {
  it.each([
    "进口清关处理中", "已到达目的口岸", "海关查验", "等待放行", "清关未放行", "离开始发口岸，已提交清关",
    "Held by customs", "Customs clearance in progress", "Package not yet released by customs",
    "Sendung befindet sich in der Zollabfertigung", "通関手続き中", "税関検査のため保留", "出口清关完成，进口清关中",
  ])("算：%s", (t) => expect(inCustoms(t)).toBe(true));

  it.each([
    "清关完成", "已清关，交付国内快递", "海关已放行", "离开始发口岸", "安检放行，等待装机", "Released by customs", "Cleared customs",
    "Customs clearance completed", "Verzollung abgeschlossen", "Sendung verzollt", "通関手続きが完了しました", "輸入許可", "Handed over to export customs", "出口清关中", "出口海关放行", "离开转运中心", "", null,
  ])("不算：%s", (t) => expect(inCustoms(t)).toBe(false));

  describe("「查验」：海关的算，收件人自己看货的不算", () => {
    it.each([
      "海关查验中", "清关查验", "口岸查验中", "进口查验", "快件待查验", "查验中，请耐心等待", "快件被抽中查验", "人工查验",
      // 没说是谁在看的，照旧算清关
      "开箱查验", "现场查验中", "快件需开箱查验，请耐心等待", "您的快件正在现场查验", "邮件需开箱查验后方可领取", "仓库签收后查验中",
      // 叫收件人去配合、去海关办的，还是清关
      "海关开箱查验", "海关现场查验，请收件人到场", "请收件人配合开箱查验", "请收件人到现场查验", "请收件人到海关当面查验", "请前往口岸当面查验后领取", "请携带发票现场查验", "派送前，请配合查验",
      // 前面还在清关，后面才是提醒收件人
      "海关查验，签收前请当面查验", "清关中，签收前请当面查验", "海关查验中，放行后派送，签收时请当面查验", "海关开箱查验后安排派送签收",
    ])("亮清关中：%s", (t) => expect(packagePhase({ stage: "in_transit", latest: t })).toBe("customs"));

    it.each([
      "快件正在派送，签收前请当面查验", "正在派送，请当面查验后签收", "正在派送，请当着快递员的面开箱查验", "正在派送，快递员将与您当面查验",
      "派送中，签收前请开箱查验", "快件派送中，请开箱查验，确认无误后签收", "派送中，支持开箱查验", "派送中，请您现场查验", "客户开箱查验后拒收，网点已收回",
      "派送中，签收时请仔细查验", "派送中，请查验无误后签收", "派送中，查验后签收", "派送中，请查验外包装是否完好", "派送中，请查验", "派送中，签收后请及时查验",
      "海关已放行，正在派送，请开箱查验后签收",
    ])("亮国内派送：%s", (t) => expect(packagePhase({ stage: "in_transit", latest: t })).toBe("domestic"));
  });

  describe("要收件人先去申报、补税的：没写「清关」也亮清关中", () => {
    it.each([
      "【上海市】邮件需申报，请前往办理后领取", "郵件需申報，請前往辦理後領取", "邮件待申报", "收件人尚未申报", "请收件人前往办理申报", "请重新申报", "已通知收件人申报", "申报有误，请联系处理", "申报未通过",
      "请补缴税款后领取", "請補繳稅款後領取", "请缴纳关税", "请支付税费后领取", "请完税后领取", "等待缴税", "需补税", "税费待支付", "关税未付", "税单已生成，请尽快缴纳", "产生关税，请及时缴纳",
      // 写着放行、派送，可是要先缴
      "请补缴税款后放行", "请补缴税款后安排派送", "待缴税后派送",
      "Waiting for tax payment", "Awaiting payment of duties and taxes", "Pending tax payment", "Duties and taxes due", "Duty payment required", "Tax ID required", "Shipment on hold, duties and taxes unpaid",
      "Your package cannot be delivered until duties are paid", "Waiting for the recipient to submit declaration materials", "Declaration required",
    ])("亮清关中：%s", (t) => expect(packagePhase({ stage: "in_transit", latest: t })).toBe("customs"));

    it.each([
      // 办过了、不用办
      "已完成申报", "申报成功", "无需申报", "免申报", "税款已缴清", "已完税", "税费已付清", "无需缴税", "税费无需支付", "本单包税", "税费已支付，请等待派送", "Tax paid", "Duties have been paid", "Duties paid - delivery pending", "No duties or taxes due",
      // 不是收件人的事，或者只是可能
      "请寄件人补充申报", "请如实申报", "可能需要申报", "如需申报，请联系客服", "出口需申报", "始发国待申报", "Declaration required from shipper", "Taxes may be required",
      // 上门收、签收以后才来收的
      "税费到付", "派送时请支付税费", "快递员上门收取，请支付税费", "已签收，请补缴税款", "Duties payable on delivery", "Delivered duty unpaid",
      // 转运仓叫人填申报的，信的标题也会当成最新一条
      "未申报货件通知", "未申報貨件認領通知", "货件已到达海外仓库，请在 30 天内完成申报", "包裹已入库，请填写申报信息", "Package arrived at our warehouse, declaration needed",
      // 说的是别的
      "请支付运费", "请付款后取件", "请到税务大厦代收点取件",
    ])("不算清关：%s", (t) => expect(inCustoms(t)).toBe(false));

    it("在派送的，灯还是国内派送", () => {
      for (const latest of ["正在派送，请准备缴纳税款", "派送中，税费待缴"]) expect(packagePhase({ stage: "in_transit", latest })).toBe("domestic");
    });
  });

  it("已入仓、待取件的先判，不会因为轨迹里有「清关」变成清关中", () => {
    expect(packagePhase({ stage: "at_warehouse", latest: "清关资料已收到" })).toBe("at_warehouse");
    expect(packagePhase({ stage: "awaiting_pickup", latest: "海关已交件" })).toBe("awaiting_pickup");
  });
});

describe("最新那条轨迹的字 → 走到哪一步（句子都是编的）", () => {
  const SAID: Partial<Record<PackagePhase, string[]>> = {
    // 还在清关。等着、没过、「完成后将……」都算；拿不准的也算：黄灯只是提醒，漏掉更糟
    customs: [
      "等待海关放行", "快件等待海关放行", "清关中，等待放行", "待海关放行", "需补充资料后海关才能放行", "海关暂未放行", "海关不予放行，请联系寄件人", "预计明日海关放行", "尚未清关完成", "清关未完成", "未完成清关", "海关查验中",
      "快件正在清关，清关完成后将安排派送", "正在办理清关，放行后安排派送", "已开始清关", "已提交清关", "已递交海关清关", "清关失败", "海关放行中", "快件清关中，请耐心等待", "清关处理中，预计明日完成", "正在等待海关查验放行", "海关要求补充资料",
      "需收件人提供身份证办理清关", "已提交清关资料，等待审核", "已完成清关申报，等待海关放行", "清关资料已提交完成", "海关查验通过，等待放行", "海关扣留", "清关延误", "申请放行", "快件已到达目的国海关", "到达上海口岸，等待清关",
      "已离开始发国海关，到达目的国海关", "出口清关已完成 进口清关中", "出口清关完成后到达国内海关查验", "出口已放行，进口清关中", "如清关完成将短信通知，目前清关中", "海关尚未放行，请等待", "暂未通过海关查验", "海关查验未通过", "未能完成清关",
      "清关手续尚未办理完毕", "请尽快提供资料以便海关放行", "离开始发地，清关中", "进出口清关处理中", "Customs clearance not completed", "Clearance incomplete - documents required",
      "Package has not been released by customs", "Awaiting release from customs", "Will be released once duties are paid - customs",
      "Clearance delay", "Inbound Into Customs", "Package not yet cleared customs", "Your item has not cleared customs", "To be cleared by customs",
      "Awaiting customs clearance", "Customs: awaiting documents", "Package is pending release by customs", "Customs clearance pending",
      "Customs clearance delayed", "Your package is being cleared through customs", "Shipment information released to customs",
      "Awaiting customs release", "Customs release pending", "Customs release is pending", "Customs release scheduled for tomorrow", "Clearance delay - Import",
      "Released once customs duties are paid", "Clearance event", "We are unable to complete customs clearance", "Customs status not cleared",
      "Package hasn't been cleared by customs", "Import clearance in progress", "Export clearance completed, import customs clearance in progress",
      "Please complete the customs declaration", "Handed over to customs", "Held in customs until documents are provided",
      "Clearance processing not yet finished", "Zollabfertigung läuft", "Die Sendung befindet sich in der Zollabfertigung", "Noch nicht verzollt",
      "Die Sendung ist noch unverzollt", "Sendung wurde vom Zoll noch nicht freigegeben", "Wartet auf Freigabe durch den Zoll",
      "Zollabfertigung nicht abgeschlossen", "Die Sendung wird verzollt", "Verzollung noch nicht abgeschlossen", "Die Sendung wird vom Zoll geprüft",
      "Zollabfertigung wird durchgeführt", "Freigabe durch den Zoll steht aus", "Verzollung ausstehend",
      "Ausfuhr abgeschlossen, Zollabfertigung läuft", "Beim Zoll eingetroffen", "通関手続中", "税関検査中", "通関待ち", "通関が完了していません", "通関許可待ち", "税関検査のため税関へ提示",
      "輸入許可待ち", "通関未完了", "如未及时缴税海关将不予放行", "等待缴纳关税后放行", "通関手続き待ち", "税関にて保管中", "輸入通関手続中", "輸出許可、輸入通関手続中", "通関が終わっていません", "通関完了予定", "輸入許可申請中",
      "税関を通過していません",
    ],
    // 出口那头的清关、机场安检、在国外揽收派送；已经清关、还没说到国内派送的也在这里
    intl_transit: [
      "清关已完成", "已完成清关", "完成清关", "快件已完成进口清关", "已完成海关清关", "清关手续已办理完毕", "海关放行", "已从海关放行", "进口清关已放行", "已离开海关", "清关已通过", "通过海关检查", "海关查验通过", "已离开口岸",
      "始发国清关中", "起运国海关查验中", "海关出口申报中", "到达出口口岸", "发件国清关完成", "到达始发地口岸", "已完成出口清关，等待航班", "安检放行", "清关完成后已交国内快递", "已清关，待提货", "清关顺利完成", "清关查验通过，已放行",
      "快件已放行", "目的国清关已完成", "已通关", "进口清关成功，准备转运", "通过海关查验，已交国内快递", "口岸已放行", "安检未放行，等待下一航班", "等待安检放行", "已放行，等待装车", "【东京】已揽收", "【大阪营业点】已揽收", "东京 已揽收",
      "德国法兰克福网点已收件", "【日本】快件正在派送", "国际快件已到达东京网点", "航班延误，预计派送时间推迟", "国际快件运输中，等待派送", "【纽约】快件已由承运商揽收", "浦东机场，已离港", "始发国海关放行", "发件地清关已完成", "出口报关中",
      "International shipment release - Import", "Customs release", "Your shipment has been given a release by Customs",
      "Item returned from import Customs", "Returned from customs (import)", "Returned from customs (export)", "Item returned from export customs", "Clearance delay - Export",
      "Customs cleared", "Clearance completed", "Customs clearance is complete", "Customs clearance has been completed", "Inbound Out of Customs",
      "Item has left customs", "Passed customs inspection", "Customs clearance successful", "Departed customs", "Export customs clearance started",
      "Cleared export customs", "Customs clearance for export in progress", "Origin customs clearance in progress", "Held by export customs",
      "Export clearance in progress", "Origin port: awaiting export", "Import customs clearance completed", "Customs clearance completed at PVG",
      "Customs cleared, will be delivered tomorrow", "Package has cleared customs and is on its way",
      "Released from customs, awaiting pickup by courier", "Customs clearance processing complete", "Customs has released your shipment",
      "Clearance finished", "Your shipment was cleared by customs", "Import clearance success", "Passed through customs", "Origin customs cleared",
      "Export clearance done", "Vom Zoll freigegeben", "Zollfreigabe erteilt", "Zollabfertigung erfolgreich", "Die Sendung wurde verzollt",
      "Die Sendung hat den Zoll verlassen", "Export-Zollabfertigung", "Zollabfertigung im Ausfuhrland", "Ausfuhrzollabfertigung läuft",
      "Zollabfertigung im Ursprungsland", "Arrived at Zollstrasse depot", "Zollabfertigung in Leipzig abgeschlossen",
      "Vom Zoll freigegeben und wird zugestellt", "Die Verzollung wurde erfolgreich beendet", "Ausfuhr verzollt", "Zollfreigabe erhalten", "通関完了",
      "税関から受領", "税関を通過しました", "通関手続きを終えました", "通関が終了しました", "輸出通関手続中", "輸出の通関手続中", "日本国内で輸出のため税関検査中", "通関手続きが完了し、配達中", "通関手続きが終了しました。配達予定", "通関済み",
      "税関検査を通過しました", "輸入許可になりました", "輸出許可", "通関許可",
    ],
    domestic: [
      "清关结束，转国内派送", "已清关，正在派送", "【上海浦东营业点】正在派送", "快件已到达上海浦东网点", "顺丰国际快件正在派送", "已交国内承运商顺丰", "海关已放行，快件将转国内派送", "海关已放行，等待派送", "清关完成，后续由顺丰派送",
      "海关已放行，未能派送", "【上海浦东新区营业点】已揽收", "【杭州】正在派送", "顺丰国际快件已到达上海网点", "日本发出的快件已到达上海网点", "来自日本的快件正在派送", "浦东派送中", "【北京都市网点】派送中", "圆通已揽收", "清关完成，正在派送",
    ],
  };
  it.each(Object.entries(SAID).flatMap(([phase, list]) => list.map((s) => [s, phase])))("%s → %s", (latest, phase) => {
    expect(packagePhase({ stage: "in_transit", latest })).toBe(phase);
  });
});

describe("一行里有几个包裹", () => {
  const light = (over: Partial<LightPackage>) => packageLight(pkg(over), NOW);
  const done = light({ stage: "delivered" });
  const moving = light({});
  const stale = light({ lastEventAt: ago(72) });
  const inside = light({ stage: "at_warehouse" });
  const blank = light({ trackingNo: "", lastEventAt: null });

  it("按最急的亮，写明几个里的几个", () => {
    expect(combineLights([done, moving])).toMatchObject({ color: "blue", text: "国际运输 · 1/2 已签收" });
    expect(combineLights([moving, stale, done])).toMatchObject({ color: "red", text: "国际运输 · 停更 72 小时 · 1/3 已签收" });
    expect(combineLights([inside, moving])).toMatchObject({ color: "blue", text: "国际运输 · 1/2 已入仓" });
    expect(combineLights([moving, moving]).text).toBe("国际运输");
  });

  it("没到齐的不亮绿，还有没到仓的不亮紫", () => {
    expect(combineLights([done, blank]).color).toBe("none");
    expect(combineLights([done, inside]).color).toBe("purple");
    expect(combineLights([inside, blank]).color).toBe("none");
    expect(combineLights([done, done]).color).toBe("green");
  });

  it("已取消的不参加；都取消了才写已取消；停更的取最久的", () => {
    const gone = light({ stage: "cancelled" });
    expect(combineLights([gone, done])).toMatchObject({ color: "green", text: "已签收" });
    expect(combineLights([gone, gone]).label).toBe("已取消");
    expect(combineLights([stale, light({ lastEventAt: ago(90) })]).staleHours).toBe(90);
    expect(combineLights([]).color).toBe("gray");
  });
});

describe("运单卡", () => {
  const ship = (over: Partial<Shipment>): Shipment =>
    ({ id: "x", pageId: "x", item: "Demo", status: "运输中", latest: "", trackingNo: "DEMO-1", eventAt: ago(3), packageStage: "in_transit", ...over }) as Shipment;

  it("只看包裹自己最新那条轨迹，不看商品名和订单的最新动态", () => {
    expect(homeColumnForShipment(ship({ item: "海关锁行李箱", latest: "离开转运中心" }))).toBe("intl_transit");
    expect(homeColumnForShipment(ship({ latest: "进口清关处理中", packageLatest: "" }))).toBe("intl_transit");
    expect(homeColumnForShipment(ship({ packageLatest: "Held by customs" }))).toBe("customs");
  });

  it("部分签收的单里还在路上的那个包裹照自己的阶段亮", () => {
    expect(shipmentLight(ship({ status: "部分签收" as Shipment["status"], packageLatest: "派送中" }), NOW)).toMatchObject({ color: "blue", label: "国内派送" });
    expect(shipmentLight(ship({ status: "部分签收" as Shipment["status"], packageStage: "delivered" }), NOW).color).toBe("green");
  });

  it("还没有包裹的单：灰灯、待入仓，不照整张订单的动态认", () => {
    const order = { id: "o1", platform: "Amazon.co.jp", orderNo: "DEMO-1", status: "待发货", latestSummary: "进口清关处理中", items: [], packages: [] } as unknown as ApiOrder;
    const [s] = apiOrderToShipments(order);
    expect(homeColumnForShipment(s!)).toBe("awaiting_inbound");
    expect(shipmentLight(s!, NOW)).toMatchObject({ color: "gray", text: "待入仓", title: "还没有包裹" });
    const [gone] = apiOrderToShipments({ ...order, status: "已取消" });
    expect(shipmentLight(gone!, NOW).label).toBe("已取消");
  });

  it("待取件归在国内派送那一列，灯是黄的", () => {
    const s = ship({ status: "待取件", packageStage: "awaiting_pickup" });
    expect(homeColumnForShipment(s)).toBe("domestic");
    expect(shipmentLight(s, NOW)).toMatchObject({ color: "yellow", text: "待取件" });
  });
});
