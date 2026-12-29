/**
 * v3.14.0 物流轨迹的中文：把承运商写的英文、德文、日文翻成一句中文，显示在原文下面。
 *
 * - 全在本地翻，不联网，也不把轨迹发给别人。
 * - 只给人看。认阶段、算停更、找地点都还是照原文，这里翻错了也不影响。
 * - 拿不准的返回 null，页面就只有原文：少翻一句比翻错一句好。
 *
 * 怎么翻：先整句对照（PHRASES）；对不上就认「到达 / 离开 / 发往 + 地方」这几种句式（MOVES）；
 * 再不行按标点拆开，每一段都认得才算。
 * 日文表里不放中文也这么写的（配送中、保管）：那是中文轨迹，不用翻。
 */
import { PLACES, placeIn } from "./places.ts";

const HAN = /\p{Script=Han}/u;
const KANA = /[\u3041-\u30ff]/;
const LETTER = /[a-zà-ÿ]/i;
/** 轨迹没有这么长的，再长不翻 */
const LONGEST = 400;

/** 写法统一：大小写、连字符、英式美式拼法、常见的错字、结尾的标点 */
const norm = (s: string): string =>
  s
    .toLowerCase()
    .replace(/[’‘]/g, "'")
    .replace(/[-–—_]/g, " ")
    .replace(/\bpick up\b/g, "pickup")
    .replace(/\breceipient/g, "recipient")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/[.,;:!。]{1,9}$/, "")
    .trim();

/** 中文和字母数字挨着时空一格 */
const join = (...parts: string[]): string => parts.reduce((a, b) => (a && b && ((HAN.test(a.slice(-1)) && /^[a-z0-9]/i.test(b)) || (/[a-z0-9.]$/i.test(a) && HAN.test(b[0]!))) ? `${a} ${b}` : a + b), "");

const table = (text: string): Map<string, string> =>
  new Map(
    text
      .trim()
      .split("\n")
      .flatMap((line) => {
        const [from, zh] = line.split(/ =(?: |$)/);
        return from!.split(" | ").map((k): [string, string] => [norm(k), zh!.trim()]);
      }),
  );

/** 地方、经手的人。左边几种写法是一个意思 */
const NOUNS = table(`
office of exchange | international office of exchange | exchange office = 国际互换局
outward office of exchange | origin office of exchange | outbound office of exchange = 出口互换局
inward office of exchange | destination office of exchange | inbound office of exchange = 进口互换局
transit office of exchange = 中转互换局
processing center | processing facility | mail processing center | parcel processing center | operations center | operating center = 处理中心
international processing center | international mail processing center = 国际邮件处理中心
sort facility | sorting facility | sorting center | sort center | sorting office | sorting hub = 分拣中心
origin sort facility | origin sorting center | origin sorting facility = 始发分拣中心
destination sort facility | destination sorting center | destination sorting facility | destination facility = 目的地分拣中心
international sorting center | international sort center = 国际分拣中心
distribution center | distribution facility | regional distribution center | network distribution center = 分拨中心
international distribution center = 国际分拨中心
transit center | transfer center | transit facility | transit hub | transfer station | transshipment center = 转运中心
hub | parcel hub | regional hub | national hub | main hub = 枢纽
facility | station | depot | center | office | branch | service point | service center | service depot | service station = 网点
local facility | local depot | local office | local station | local branch = 当地网点
regional facility = 区域处理中心
regional origin facility = 始发地区域处理中心
regional destination facility = 目的地区域处理中心
origin facility | origin station | origin depot | origin = 始发网点
destination station | destination depot | destination = 目的地
next facility | next station | next destination = 下一站
delivery office | delivery post office | delivery station | delivery depot | delivery center | delivery facility | delivery branch | last mile hub | last mile station | local delivery office | local delivery center | local delivery station | local distribution center = 派送网点
post office | local post office = 邮局
collection point | pickup point | collection point for pickup | parcel shop | parcelshop | access point | pickup location = 自提点
customs | customs office | customs facility = 海关
export customs | origin customs | outbound customs = 出口海关
import customs | destination customs | inbound customs = 进口海关
airport | airport of departure | departure airport | origin airport = 始发机场
destination airport | airport of destination | arrival airport = 目的地机场
transit airport = 中转机场
port | seaport = 港口
port of departure | origin port = 始发港
port of destination | destination port = 目的港
warehouse | our warehouse | fulfillment center = 仓库
overseas warehouse = 海外仓
country of origin | origin country | departure country | origin country/region | departure country/region = 始发国
country of destination | destination country | destination country/region = 目的国
transit country | transit country/region = 中转国
airline | air carrier | the airline = 航空公司
carrier | the carrier | courier | delivery company | delivery courier | logistics provider = 承运商
carrier facility | courier facility = 承运商网点
local carrier | local delivery company | local courier | last mile carrier | final mile carrier | delivery partner | local delivery partner = 当地派送公司
shipping partner | partner carrier | partner = 合作物流公司
shipping partner facility | partner facility = 合作物流公司的网点
shipper facility | seller facility | sender facility = 发货方仓库
linehaul office | line haul office | linehaul | line haul = 干线运输
departure transport hub | origin transport hub = 始发运输枢纽
destination transport hub | arrival transport hub = 目的地运输枢纽
delivery area | recipient's area | destination area = 收件地区
sender | shipper | seller | merchant = 寄件人
recipient | receiver | addressee | consignee | customer = 收件人
`);

/** 「送到了哪里」：只认这些，别的多半是人名 */
const DROP = table(`
agent = 代收人
front desk/reception/mail room | front desk | reception | reception desk | mail room = 前台或收发室
front door | front door/porch | door | porch | front porch = 门口
mailbox | in/at mailbox | in mailbox | at mailbox | letterbox | letter box = 信箱
parcel locker | locker | pickup locker = 快递柜
neighbor | neighbour | neighbors = 邻居
garage or other door | garage | garage/other location | garage or other location at address = 车库或侧门
recipient | addressee | consignee | customer | receiver | individual | left with individual | individual picked up at post office = 收件人
po box = 邮政信箱
safe place | your safe place | safe location = 约好的安全位置
collection point | pickup point | access point | parcel shop = 自提点
shipping partner | postal facility | post office = 邮局或合作物流公司
`);

const BRANDS = new Map(
  ["FedEx", "UPS", "USPS", "DHL", "TNT", "EMS", "Amazon", "DPD", "GLS", "Hermes", "Evri", "Royal Mail", "Parcelforce", "Yodel", "Aramex", "Japan Post", "Yamato", "Sagawa", "Deutsche Post", "SF Express", "SF", "Cainiao", "YunExpress", "4PX", "OnTrac", "LaserShip", "Purolator", "BEST Express", "Best"].map((b) => [b.toLowerCase(), b]),
);

/** 整句对照。左边已经去掉开头的「The shipment has been」这类主语 */
const PHRASES = table(`
order created | order information received | order received | information received | shipment information received | electronic information received | shipping information received | parcel information received | parcel data received | pre shipment | pre advice | data received | info received = 已收到寄件信息，还没收到货
shipping label created | label created | shipment created | order processed | label printed | shipping label has been created = 已打面单，还没交给承运商
shipping label created, usps awaiting item | pre shipment info sent to usps, usps awaiting item | pre shipment info sent to usps | pre shipment, usps awaiting item = 已打面单，USPS 还没收到货
shipper created a label, ups has not received the package yet = 发件人已打面单，UPS 还没收到货
shipment information sent to fedex | information sent to fedex = 寄件信息已发给 FedEx，还没收到货
sender is preparing item for posting | sender preparing item | sender is preparing item | origin post is preparing shipment | seller is preparing the shipment | preparing for shipment | preparing for dispatch = 寄件人正在准备寄出
order pickup service | pickup scheduled | pickup arranged | pickup requested | collection scheduled = 已预约上门取件
posting | posting/collection | collection | posted | posting / collection | acceptance | accepted | accepted by carrier | received | received by carrier | picked up | collected | pickup | pickup scan | picked up by carrier | carrier picked up the | carrier has picked up the | collected from sender | collected by carrier | in possession of carrier | we've got it | mailed | drop off | dropped off = 已揽收
usps in possession of item | in possession of usps | accepted at usps origin facility | accepted at usps origin sort facility = USPS 已收到货
received by fedex = FedEx 已收到货
received after fedex cutoff = 过了 FedEx 当天的截止时间，下一个工作日再走
origin scan = 始发网点已扫描
export scan = 出口已扫描
import scan = 进口已扫描
destination scan = 目的地已扫描
arrival scan = 到站已扫描
departure scan = 离站已扫描
warehouse scan | facility scan | scanned = 已扫描
on the way | in transit | moving through network | in transit to next facility | on its way | transiting | transit | in transportation | moving within network | in transit to destination | en route | travelling to destination = 运输途中
in transit, arriving late | in transit, arriving late | arriving late = 运输途中，会比原来说的晚到
in transit, arriving on time | arriving on time | arriving on time | on schedule = 运输途中，能按时到
a trusted third party vendor is on the way with your | a trusted third party vendor is on the way with your package = 由合作的派送公司送来
your package is expected to arrive on the scheduled delivery date | expected to arrive on the scheduled delivery date = 预计按原定日期送到
arrival | arrived | arrival at facility | inbound | arrival inbound | inbound scan | checked in = 已到站
departure | departed | dispatched | outbound | outbound scan | sent | shipped | sent out | left | dispatch | forwarded | has shipped = 已发出
vehicle departed | truck departed = 车辆已发车
vehicle arrived | truck arrived = 车辆已到站
processed | processed through facility | processing | processing completed | in process | being processed = 处理中
sorting | in sorting | sorting completed | sorted | sorting complete | sort completed = 已分拣
process completed for departure = 出口手续已办好
electronic customs information submitted | electronic customs data submitted | customs data submitted | customs information submitted | customs declaration submitted = 电子报关信息已提交
loaded | loaded on vehicle | loaded onto vehicle | loading | loaded on truck = 已装车
unloaded | unloading = 已卸车
unable to locate = 暂时找不到包裹
flight departed | flight departure | airline departure | airline departed | aircraft departed | flight took off | departed by air = 航班已起飞
flight arrived | flight arrival | airline arrival | airline arrived | aircraft arrived | flight landed = 航班已落地
international flight has departed | international flight departed = 国际航班已起飞
international flight has arrived | international flight arrived = 国际航班已落地
assigned to flight | booked on flight | flight booked | space booked | awaiting flight | waiting for flight | waiting for the flight | pending flight = 已订舱，等航班
flight delayed | flight delay = 航班延误
handed over to the carrier | handed over to carrier | handover to carrier | hand over to carrier | tendered to carrier | transferred to carrier | delivered to carrier = 已交给承运商
handed over to the local carrier | handed over to local carrier | transferred to local carrier | received by local carrier | received by local delivery company | received by last mile carrier | accepted by last mile carrier | tendered to delivery service provider | transferred to local delivery partner = 已交给当地派送公司
handed over to airline | hand over to airline | delivered to airline | received by airline | handed over to the airline = 已交给航空公司
handed over to line haul | handed over to linehaul | received by line haul | received by linehaul | accepted by line haul = 已交给干线运输
handed over to export customs | presented to export customs | submitted to export customs | sent to export customs = 已交给出口海关
handed over to import customs | presented to import customs | submitted to import customs = 已交给进口海关
handed over to customs | presented to customs | submitted to customs | sent to customs | inbound into customs | delivered to customs | presented to customs for inspection = 已交给海关
in customs | customs | at customs | customs clearance | customs processing | customs clearance in progress | clearance in progress | customs clearance processing | under customs clearance | being cleared through customs | being processed for customs clearance | customs clearance started | clearance processing | customs clearance in process | clearance event | processing at customs = 海关处理中
import customs clearance started | import customs clearance start | import clearance started | import customs clearance in progress | import clearance in progress = 进口清关中
export customs clearance started | export customs clearance start | export clearance started | export customs clearance in progress | export clearance in progress = 出口清关中
available for clearance | ready for customs clearance | ready for clearance = 可以办清关了
awaiting customs clearance | waiting for customs clearance | pending customs clearance | customs clearance pending = 等待清关
pending inspection at the customs | pending customs inspection | awaiting customs inspection | waiting for customs inspection = 等待海关查验
customs inspection | under customs inspection | customs inspecting | selected for customs inspection | inspection by customs | being inspected by customs = 海关查验中
passed customs inspection | customs inspection completed = 海关查验已通过
held by customs | held in customs | customs hold | retained by customs | detained by customs | detained at customs | on hold at customs = 被海关留下，等处理
held by import customs | held by import customs for inspection = 被进口海关留下，等处理
held by export customs = 被出口海关留下，等处理
customs clearance completed | customs clearance complete | customs cleared | cleared customs | clearance completed | clearance complete | clearance processing complete | customs clearance processing complete | customs clearance has been completed | customs clearance finished | customs clearance successful | customs clearance success | released by customs | released from customs | customs released | customs has released your shipment | inbound out of customs | cleared by customs | left customs | departed customs | customs release | release from customs = 清关完成，海关已放行
import customs clearance completed | import customs clearance complete | import clearance completed | import clearance complete | import clearance success | import customs cleared | international shipment release import | released by import customs | cleared import customs = 进口清关完成，已放行
export customs clearance completed | export customs clearance complete | export clearance completed | export clearance complete | export clearance success | export customs cleared | cleared export customs | international shipment release export | released by export customs = 出口清关完成，已放行
released | release = 已放行
returned from import customs | returned from customs import | returned from customs (import) = 进口海关处理完，已交回邮局
returned from export customs | returned from customs export | returned from customs (export) = 出口海关处理完，已交回邮局
returned from customs | received from customs = 海关处理完，已交回邮局
customs status updated | customs status update = 海关状态有更新
broker notified to arrange for clearance = 已通知报关行办清关
clearance delay | customs clearance delay | customs clearance delayed | customs delay = 清关延误
clearance delay import | clearance delay, import = 进口清关延误
clearance delay export | clearance delay, export = 出口清关延误
clearance delay import, a personal effects form or self clearance is required = 进口清关延误：要填个人物品申报表，或者自己去清关
clearance delay import, a power of attorney is required = 进口清关延误：要交报关委托书
waiting for tax payment | awaiting tax payment | awaiting payment of duties | awaiting payment of duties and taxes | waiting for payment of customs duty | pending tax payment | duties and taxes due | duty payment required | awaiting duty payment = 等待缴税
tax paid | taxes paid | duties paid | duty paid | tax payment completed = 税已缴
waiting for the recipient to submit the declaration materials to the customs | waiting for the recipient to submit declaration materials = 等收件人向海关提交申报材料
waiting for the recipient to submit the declaration materials or return procedures to the customs = 等收件人向海关提交申报材料，或者办退运
additional information required | documents required | missing documents | awaiting documents | customs: awaiting documents | additional documents required = 要补材料
received by warehouse | arrived at warehouse | warehouse received | received at warehouse | inbound in warehouse = 仓库已收到
shipped from warehouse | left the warehouse | outbound from warehouse | departed warehouse = 已从仓库发出
arrived in destination country | arrive at destination country | arrived at destination country | arrived in destination country/region | arrived at destination country/region = 已到目的国
departed country of origin | left country of origin | departed from origin country | left from departure country/region = 已离开始发国
out for delivery | out for delivery today | out for physical delivery | on fedex vehicle for delivery | loaded on delivery vehicle | loaded on delivery vehicle for delivery | on vehicle for delivery | on vehicle for delivery today | with delivery courier | out with courier for delivery | with courier | with the courier for delivery | being delivered | delivering | in delivery | on delivery | delivery in progress | courier is out for delivery | loaded into the delivery vehicle | out for delivery with carrier = 派送中
due to be delivered today | will be delivered today | delivery today | arriving today = 今天送到
delivery scheduled | scheduled for delivery | delivery has been scheduled | ready for delivery | delivery arranged = 已安排派送
redelivery scheduled | redelivery scheduled for next business day | rescheduled for delivery | delivery rescheduled | will attempt again next business day = 已改约，会再送一次
scheduled for delivery next business day = 下一个工作日派送
delivered | final delivery | successfully delivered | delivery successful | delivered successfully | delivery completed | delivery complete | delivered to recipient | delivered to the recipient | signed | signed for | delivered and signed | proof of delivery | successful delivery = 已送达
signed off by the receiver | signed for by the receiver | signed by the receiver | signed by recipient | signed for by recipient | signed off by the recipient | signed by the recipient | signed by customer | signed by receiver = 收件人已签收
delivered, signed by recipient = 已送达，收件人已签收
delivered to agent, front desk/reception/mail room | delivered, front desk/reception/mail room | delivered, front desk/reception = 已送达，由前台或收发室代收
delivered to agent, left with individual | delivered to agent | delivered to agent for final delivery = 已送达，由别人代收
delivered, in/at mailbox = 已放进信箱
delivered, left with individual = 已送达，交给了人
delivery attempted | attempted delivery | delivery attempt | unsuccessful delivery | unsuccessful (attempted) delivery | attempted/unsuccessful delivery | attempted / unsuccessful (physical) delivery | delivery failed | failed delivery | delivery unsuccessful | delivery attempt failed | failed delivery attempt | unable to deliver | undelivered | could not be delivered | delivery attempt unsuccessful | unsuccessful delivery attempt = 送了一次，没送成
customer not available or business closed | recipient not available | recipient not home | recipient unavailable | customer not available | nobody at home | no one at home | receiver not available | addressee not available | addressee absent | recipient absent | recipient was not home | consignee not available | delivery attempted, recipient not home | delivery attempted recipient not home = 送的时候没人在
business closed | business is closed | addressee's business is closed | company closed = 送的时候单位没开门
notice left | notice left (no authorized recipient available) | card left | we left a card = 没人在，留了通知单
available for pickup | ready for pickup | ready for recipient pickup | ready for collection | awaiting collection | awaiting pickup | waiting for pickup | waiting to be collected | available for collection | arrival at collection point for pickup | arrived at collection point | arrived at pickup point | ready for collection by the recipient | held at location for pickup = 可以去自提了
picked up by recipient | collected by recipient | collected by customer | picked up by customer | collected by addressee | picked up at post office = 收件人已自提
incorrect address | insufficient address | address incorrect | wrong address | bad address | incomplete address | address problem | address issue | incorrect recipient address | address information needed | invalid address = 地址不对或不全
address updated | address corrected | address changed = 地址已改
addressee unknown | recipient unknown | unknown addressee | addressee not known = 地址上找不到这个收件人
refused | refused by recipient | recipient refused | refused by the recipient | delivery refused | refused by addressee | addressee refused | recipient refused delivery = 收件人拒收
exception | shipment exception | delivery exception | alert | transit exception | operational exception = 有异常
delay | delayed | shipment delayed | delivery delayed | operational delay | transportation delay | unexpected delay | delay in transit = 延误
weather delay | delayed due to weather | delay due to weather = 天气原因延误
on hold | held | shipment on hold = 暂停处理
damaged | damage reported | shipment damaged = 包裹有破损
lost | shipment lost | presumed lost = 包裹丢失
missorted | missent | mis sorted | misrouted | missorted, being rerouted = 分错地方了，正在改送
scheduled to depart on the next planned movement = 等下一班发出
returning | returning to sender | return to sender | being returned to sender | return in progress | on the way back to sender | return initiated | returning package to shipper | return to shipper | being returned = 退回途中
returned | returned to sender | returned to shipper | return completed | delivered to sender = 已退回寄件人
cancelled | canceled | order cancelled | order canceled | shipment cancelled | shipment canceled = 已取消
expired | tracking expired = 太久没有更新
no information | not found | no tracking information available | pending = 还查不到
thank you for using | looking forward to serving you again | thank you for your patience | have a nice day =
Zugestellt | Sendung zugestellt | Paket zugestellt | Die Sendung wurde erfolgreich zugestellt | Die Sendung wurde zugestellt | Zustellung erfolgreich | Erfolgreich zugestellt = 已送达
In Zustellung | Zustellung | Die Sendung wurde in das Zustellfahrzeug geladen | Die Sendung befindet sich in der Zustellung | In das Zustellfahrzeug geladen | Zustellfahrzeug beladen | Wird zugestellt = 派送中
Unterwegs | Transport | In Transport | Die Sendung ist unterwegs | Die Sendung befindet sich auf dem Weg zum Empfänger = 运输途中
Abgeholt | Die Sendung wurde abgeholt | Eingeliefert | Die Sendung wurde eingeliefert | Übernommen | Die Sendung wurde vom Absender in der Filiale eingeliefert = 已揽收
Die Auftragsdaten zu dieser Sendung wurden vom Absender elektronisch an DHL übermittelt | Die Sendung wurde elektronisch angekündigt | Elektronisch angekündigt | Sendungsdaten übermittelt | Auftragsdaten übermittelt = 已收到寄件信息，还没收到货
Die Sendung wurde im Start-Paketzentrum bearbeitet | Im Start-Paketzentrum bearbeitet = 始发包裹中心已处理
Die Sendung wurde im Ziel-Paketzentrum bearbeitet | Im Ziel-Paketzentrum bearbeitet = 目的地包裹中心已处理
Die Sendung wurde im Paketzentrum bearbeitet | Im Paketzentrum bearbeitet = 包裹中心已处理
Die Sendung ist in der Region des Empfängers angekommen | Die Sendung ist in der Region des Empfängers angekommen und wird im nächsten Schritt zur Zustellbasis transportiert = 已到收件地区
Die Sendung ist im Zielland eingetroffen | Die Sendung ist im Zielland angekommen = 已到目的国
Die Sendung wird für den Weitertransport vorbereitet = 准备继续运输
Die Sendung wird zur Zustellung vorbereitet | Die Sendung wird für die Zustellung vorbereitet = 准备派送
Die Sendung liegt zur Abholung bereit | Zur Abholung bereit | Die Sendung liegt in der Filiale zur Abholung bereit = 可以去自提了
Verzollung | In Verzollung | Zollabfertigung | Die Sendung befindet sich in der Verzollung | Die Sendung wird verzollt | Die Sendung wurde dem Zoll vorgeführt = 海关处理中
Verzollung abgeschlossen | Sendung verzollt | Verzollt | Zollabfertigung abgeschlossen | Die Zollabfertigung ist abgeschlossen = 清关完成，海关已放行
Empfänger nicht angetroffen | Der Empfänger wurde nicht angetroffen | Zustellversuch erfolglos | Zustellung nicht möglich = 送了一次，没送成
Rücksendung | Die Sendung wird an den Absender zurückgesandt | Rücksendung an den Absender = 退回途中
引受 | 荷物受付 | 集荷 | 集荷完了 | 荷受け = 已揽收
差出人から送付 | 荷物情報受付 | 伝票番号登録 | 送り状作成 = 已收到寄件信息，还没收到货
発送 | 発送済み | 発送完了 | 発送されました = 已发出
輸送中 = 运输途中
到着 | 配達店到着 | 営業所到着 | 到着済み = 已到站
通過 | 作業店通過 | 中継 = 已经过中转站
国際交換局に到着 = 到达国际互换局
国際交換局から発送 = 离开国际互换局
通関手続中 | 通関手続き中 | 通関中 = 海关处理中
通関手続きが完了しました | 通関完了 | 輸入許可 | 通関手続完了 = 清关完成，海关已放行
輸出許可 = 出口清关完成，已放行
税関検査のため税関へ提示 | 税関へ提示 = 已交给海关
税関から受領 = 海关处理完，已交回邮局
国外へ発送 | 国際郵便として発送 = 已发往国外
持ち出し中 | 配達中 | 配達に出発 | 配達員が持ち出し中 = 派送中
お届け済み | 配達完了 | 配達済み | お届け先にお届け済み | 投函完了 | 投函完了（宅急便コンパクト） | 窓口でお渡し | 配達しました = 已送达
ご不在のため持ち戻り | 持戻（ご不在） | 持ち戻り | ご不在 | ご不在のため持ち帰り = 送的时候没人在，已带回
営業所保管 | 郵便局で保管 = 网点保管中
あて所不明 | 住所不明 | 宛先不明 = 地址上找不到这个收件人
差出人に返送 | 差出人へ返送 | 差出人に返送済み = 退回寄件人
調査中 = 查询中
配達日・時間帯指定（保管中） | 配達日時指定 = 已约时间，等派送
`);

const ALIAS = new Map(PLACES.flatMap((p) => p.aliases.map((a): [string, string] => [a.toLowerCase(), p.label])));
/** 正好就是这个地方，不多不少 */
const exactPlace = (s: string): string | null => ALIAS.get(s.trim().toLowerCase()) ?? ALIAS.get(s.trim().toLowerCase().replace(/ (?:city|prefecture|province|international airport|airport)$/, "")) ?? null;

/** 轨迹后面括号里的地方。只认得出省、国家的，原文更细，就不翻 */
function placeZh(raw: string): string | null {
  const s = raw.trim();
  const hit = placeIn(s);
  return hit && hit.tier === 0 ? hit.label : exactPlace(s);
}

/** 「某某 Station」这种带名字的网点 */
const NAMED = /^([^\s].{0,40}?) (stations?|distribution center|sorting center|sort facility|sorting facility|processing center|transit center|transfer center|service depot|service center|service point|delivery center|delivery depot|delivery station|depot|facility|hub|branch|center|post office|warehouse|airport|gateway)$/i;
const KIND: Record<string, string> = { station: "站", stations: "站", airport: "机场", gateway: "口岸", hub: "枢纽", center: "中心", "service point": "服务点", "service depot": "服务网点", "service center": "服务中心", "delivery center": "派送中心" };
/** 名字：几个大写开头的词，或者全大写的「HEBRON, KY」。小写的多半是没认出来的话 */
const NAME = /^\p{Lu}[\p{L}\d.'&-]*(?:,? \p{Lu}[\p{L}\d.'&-]*){0,5}$/u;

const bare = (s: string): string => s.trim().replace(/^(?:the|an?|our|your)\s+/i, "").replace(/[\s.,;]+$/, "");

/** 地方、经手的人；`free`：没见过的名字也留着原文用 */
function noun(raw: string, free = true): string | null {
  // 【】里的就是名字，写成什么样都留着
  const boxed = /^【([^【】]{1,120})】$/.exec(raw.trim());
  const s = bare(boxed ? boxed[1]!.split(/[，。]/)[0]! : raw);
  if (!s || s.length > 80) return null;
  if (/[【】，。]/.test(s)) return null;
  if (HAN.test(s)) return boxed || !KANA.test(s) ? s : null;
  const known = NOUNS.get(norm(s));
  if (known) return known;
  // Processing Centre (Inward Office of Exchange)
  const extra = /^([^()]+)\(([^()]+)\)$/.exec(s);
  if (extra) {
    const [a, b] = [noun(extra[1]!, false), noun(extra[2]!, false)];
    return a && b ? `${a}（${b}）` : null;
  }
  // FedEx hub、local FedEx facility
  const local = /^local /i.test(s) ? "当地" : "";
  const words = (local ? s.slice(6) : s).split(" ");
  for (const n of [2, 1]) {
    const brand = BRANDS.get(words.slice(0, n).join(" ").toLowerCase());
    if (!brand) continue;
    if (words.length === n) return join(local, brand);
    const rest = NOUNS.get(norm(words.slice(n).join(" ")));
    if (rest) return join(local, brand, rest);
  }
  // Facility in Hebron KY
  const inside = /^(.+?) (?:in|at) (.+)$/i.exec(s);
  if (inside) {
    const [a, b] = [noun(inside[1]!, false), noun(inside[2]!, free)];
    return a && b ? join(b, "的", a) : null;
  }
  const place = exactPlace(s);
  if (place) return place;
  if (!free) return null;
  const named = NAMED.exec(s);
  if (named && (boxed || NAME.test(named[1]!))) {
    const kind = named[2]!.toLowerCase();
    return join(exactPlace(named[1]!) ?? named[1]!, KIND[kind] ?? NOUNS.get(kind) ?? "网点");
  }
  return NAME.test(s) ? (placeZh(s) ?? s) : boxed ? s : null;
}

/** 揽收、交接的公司：认得的，或者名字里写着是快递公司的。别的可能是人名 */
function company(raw: string): string | null {
  const s = bare(raw);
  return noun(s, false) ?? (/ (?:express|logistics|courier|couriers|post|parcel|cargo|freight|delivery)$/i.test(s) && NAME.test(s) ? s : null);
}

const drop = (raw: string): string | null => DROP.get(norm(bare(raw))) ?? null;

type Say = (parts: string[]) => string | null;
/** 填进去的有一个认不出，整句就不翻 */
const with1 =
  (find: (s: string) => string | null, say: (a: string) => string): Say =>
  ([a]) => {
    const x = find(a!);
    return x && say(x);
  };
const with2 =
  (say: (a: string, b: string) => string): Say =>
  ([a, b]) => {
    const [x, y] = [noun(a!), noun(b!)];
    return x && y && say(x, y);
  };

/** 句式。先后有讲究：带两个地方的在前 */
const MOVES: [RegExp, Say][] = [
  [/^loaded at (.{1,60}?)[ ,]+(?:prepare|prepared|ready|preparing) to (?:be )?(?:send|sent) to (.{1,80})$/i, with2((a, b) => join("在", a, "装车，准备发往", b))],
  [/^(?:departed|departure|left|dispatched|sent)(?: from)? (.{1,60}?)[ ,]+(?:has been |and |and is )?(?:sent|heading|on the way|on its way|en route) (?:to|for) (.{1,80})$/i, with2((a, b) => join("离开", a, "，发往", b))],
  // 中国邮政的英文：mail leave【某地】，ing Send to Next stop【某地】
  [/^(?:left|leave|leaves) (.{1,70}?)[ ,，]+(?:ing )?send to next stop$/i, with1(noun, (a) => join("离开", a, "，发往下一站"))],
  [/^(?:left|leave|leaves) (.{1,70}?)[ ,，]+(?:ing )?send to next stop[ ,，:]+(.{1,80})$/i, with2((a, b) => join("离开", a, "，发往", b))],
  [/^(?:arrival|arrived|arrives?|arriving) (?:(?:at|in|into|to) )?(.{1,130})$/i, with1(noun, (a) => join("到达", a))],
  [/^(?:sent|dispatched|forwarded|shipped|transferred|departed|left|leaving|on the way|on its way|en route|in transit|transit|heading) (?:to|for) (.{1,80})$/i, with1(noun, (a) => join("发往", a))],
  [/^(?:dispatched|dispatch|sent|shipped|forwarded) from (.{1,80})$/i, with1(noun, (a) => join("从", a, "发出"))],
  [/^(?:departure|departed|depart|departs|departing|left|leaving|leaves|leave) (?:from )?(.{1,80})$/i, with1(noun, (a) => join("离开", a))],
  [/^(?:received|accepted|scanned) (?:at|in) (.{1,80})$/i, with1(noun, (a) => join(a, "已收到"))],
  [/^(?:held|stored|on hold|kept) (?:at|in) (.{1,80})$/i, with1(noun, (a) => join("留在", a, "，等处理"))],
  [/^(?:sorted|sorting completed|sorting complete|sort completed) (?:at|in|from|by) (.{1,80})$/i, with1(noun, (a) => join(a, "已分拣"))],
  [/^sorting (?:at|in) (.{1,80})$/i, with1(noun, (a) => join(a, "分拣中"))],
  [/^(?:processed) (?:at|in|by|through) (.{1,80})$/i, with1(noun, (a) => join(a, "已处理"))],
  [/^(?:processing|being processed|in process|in processing) (?:at|in|by) (.{1,80})$/i, with1(noun, (a) => join(a, "处理中"))],
  [/^(?:customs )?clearance processing complete at (.{1,80})$/i, with1(noun, (a) => join(a, "清关完成"))],
  [/^(?:collected|picked up|accepted|received) by (.{1,60})$/i, with1(company, (a) => join(a, "已揽收"))],
  [/^(?:handed over|hand over|handover|transferred|tendered|given|delivered) to (.{1,60})$/i, with1(company, (a) => join("已交给", a))],
  [/^delivered[ ,]+(?:to |at |in |left (?:at|in|with) )?(.{1,60})$/i, with1(drop, (a) => join("已送到", a))],
  [/^(?:left|placed) (?:at|in|with) (.{1,60})$/i, with1(drop, (a) => join("已送到", a))],
  [/^(?:currently )?(?:at|in) (.{1,80})$/i, with1(noun, (a) => join("在", a))],
  [/^thank you for (?:using|choosing) .{1,60}$/i, () => ""],
];

/** 开头的「The shipment has been」「Your package is」「Item」 */
const SUBJECT = /^(?:(?:the|your|this|an?) )?(?:shipment|package|parcel|item|consignment|mail|goods|order)s? (?:(?:has|have|had|is|are|was|were|will|being|been|be) ){0,3}/i;

/** 一段话。认不出是 null；是客套话，返回空字 */
function clause(text: string): string | null {
  const s = text.trim();
  if (!s) return "";
  const cut = s.replace(SUBJECT, "");
  for (const t of cut === s || !cut ? [s] : [s, cut]) {
    const whole = PHRASES.get(norm(t));
    if (whole !== undefined) return whole;
    for (const [re, say] of MOVES) {
      const m = re.exec(t);
      const zh = m && say(m.slice(1));
      if (zh != null) return zh;
    }
  }
  // 后面括号里补的一句：（electronic customs information submitted）
  const more = /^([^()]{2,120})\(([^()]{2,120})\)$/.exec(s);
  if (!more) return null;
  const [a, b] = [clause(more[1]!), clause(more[2]!)];
  return a && b ? `${a}（${b}）` : null;
}

/** 从粗到细拆：先按「 / 」、句号，再按逗号、短横 */
const CUTS = [/ \/ |\. +|; */, /, +| [-–] /];

function sentence(text: string, level = 0): string | null {
  const one = clause(text);
  if (one !== null || level >= CUTS.length) return one;
  const parts = text.split(CUTS[level]!);
  if (parts.length > 6) return null;
  const said: string[] = [];
  for (const p of parts) {
    const zh = sentence(p, level + 1);
    if (zh === null) return null;
    if (zh && !said.includes(zh)) said.push(zh);
  }
  return said.join("，");
}

const KNOWN = new Map<string, string | null>();

/** 一条轨迹的中文。已经是中文的、拿不准的是 null。后面「（Shanghai City）」这样的地方认得就一起翻，不认得就不重复写。 */
export function trackZh(text: string | null | undefined): string | null {
  const s = String(text ?? "")
    .replace(/\bcentre/gi, "center")
    .replace(/\bdespatch/gi, "dispatch")
    .replace(/([【】])/g, " $1 ")
    .replace(/\s+/g, " ")
    .trim();
  if (!s || s.length > LONGEST) return null;
  const had = KNOWN.get(s);
  if (had !== undefined) return had;
  const at = /^([^（）]{2,300}) ?（(.{1,80})）$/.exec(s);
  // 日文的括号可能是话的一部分：整句先对一遍
  const whole = PHRASES.get(norm(s));
  const [body, place] = whole === undefined && at ? [at[1]!, at[2]!] : [s, ""];
  const foreign = KANA.test(body) || PHRASES.has(norm(body)) || (LETTER.test(body) && !HAN.test(body.replace(/【[^】]{0,60}】/g, "")));
  const zh = foreign ? whole || sentence(body) || null : null;
  const where = zh && place ? placeZh(place) : null;
  const out = zh && (where && !zh.includes(where) ? `${zh}（${where}）` : zh);
  if (KNOWN.size > 2000) KNOWN.clear();
  KNOWN.set(s, out);
  return out;
}
