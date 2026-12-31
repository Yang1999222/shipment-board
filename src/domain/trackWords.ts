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
    // 德文开头的「Ihr Paket」「Das Paket」都当「Die Sendung」找
    .replace(/^(?:(?:das|ihr|dein) paket|(?:ihre|deine) sendung|(?:paket|sendung)(?= (?:ist|wurde|wird|befindet|liegt) ))(?= )/, "die sendung")
    // 佐川的「⇒配達完了」
    .replace(/^[\s↑↓→⇒]{1,5}/, "")
    .replace(/[-–—_]/g, " ")
    // 万国邮联系统里带的：出口段、进口段、电子数据
    .replace(/ \((?:otb|inb|edi received)\)/g, "")
    .replace(/\bpick up\b/g, "pickup")
    .replace(/\breceipient/g, "recipient")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/[.,;:!。]{1,9}$/, "")
    .trim();

/** 中文和字母数字挨着时空一格 */
const join = (...parts: string[]): string => parts.reduce((a, b) => (a && b && ((HAN.test(a.slice(-1)) && /^[a-z0-9]/i.test(b)) || (/[a-z0-9.]$/i.test(a) && (HAN.test(b[0]!) || /^[a-z0-9]/i.test(b)))) ? `${a} ${b}` : a + b), "");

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
destination sort facility | destination sorting center | destination sorting facility = 目的地分拣中心
destination station | destination depot | destination facility | destination service center | destination base = 目的地网点
international sorting center | international sort center = 国际分拣中心
international service center = 国际处理中心
export customs/security = 出口海关、安检
import customs/security = 进口海关、安检
distribution center | distribution facility | regional distribution center | network distribution center = 分拨中心
international distribution center = 国际分拨中心
transit center | transfer center | transit facility | transit hub | transfer station | transshipment center = 转运中心
destination country sorting center | destination country/region sorting center = 目的国分拣中心
origin country sorting center | departure country/region sorting center | origin country/region sorting center = 始发国分拣中心
origin hub = 始发枢纽
destination hub = 目的地枢纽
mail center = 邮件处理中心
military post office = 军邮局
overseas postal service | overseas postal operator | overseas post = 海外邮政
hub | parcel hub | regional hub | national hub | main hub = 枢纽
facility | location | station | depot | center | office | branch | service point | service center | service depot | service station = 网点
local facility | local depot | local office | local station | local branch = 当地网点
regional facility = 区域处理中心
regional origin facility = 始发地区域处理中心
regional destination facility = 目的地区域处理中心
origin facility | origin station | origin depot | origin = 始发网点
destination = 目的地
next facility | next station | next destination = 下一站
unit | delivery unit | delivery office | delivery post office | delivery station | delivery depot | delivery center | delivery facility | final delivery station | delivery branch | last mile hub | last mile station | local delivery office | local delivery center | local delivery station | local distribution center = 派送网点
post office | local post office = 邮局
collection point | pickup point | collection point for pickup | parcel shop | parcelshop | access point | pickup location = 自提点
customs | customs office | customs facility = 海关
export customs | origin customs | outbound customs = 出口海关
import customs | destination customs | inbound customs = 进口海关
airport = 机场
airport of departure | departure airport | origin airport | airport of origin = 始发机场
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
carrier | the carrier | courier | delivery company | delivery courier | logistics provider | service provider | logistics company = 承运商
carrier facility | courier facility = 承运商网点
local carrier | local delivery company | local courier | last mile carrier | final mile carrier | delivery partner | local delivery partner = 当地派送公司
shipping partner | partner carrier | partner = 合作物流公司
shipping partner facility | partner facility = 合作物流公司的网点
shipper facility | seller facility | sender facility = 发货方仓库
linehaul | line haul = 干线运输
linehaul office | line haul office = 干线运输网点
departure transport hub | origin transport hub = 始发运输枢纽
destination transport hub | arrival transport hub = 目的地运输枢纽
delivery area | recipient's area | destination area = 收件地区
sender | shipper | seller | merchant = 寄件人
recipient | receiver | addressee | consignee | customer = 收件人
`);

/** 「送到了哪里」：只认这些，别的多半是人名 */
const DROP = table(`
agent = 代收人
front desk/reception/mail room | receptionist or someone at the front desk | receptionist | front desk | reception | reception desk | mail room = 前台或收发室
front door | front door/porch | door | porch | front porch = 门口
mailbox | in/at mailbox | in mailbox | at mailbox | letterbox | letter box = 信箱
parcel locker | locker | pickup locker = 快递柜
neighbor | neighbour | neighbors | neighbor as requested = 邻居
garage or other door | garage / other door / other location at address | garage | garage/other location | garage or other location at address = 车库或侧门
recipient | addressee | consignee | customer | receiver = 收件人
individual | left with individual = 在场的人
po box = 邮政信箱
safe place | safeplace | secure location | safe location = 约好的安全位置
collection point | pickup point | access point | parcel shop = 自提点
post office | postal facility = 邮局
shipping partner = 合作物流公司
`);

const BRANDS = new Map(
  ["FedEx", "UPS", "USPS", "DHL", "TNT", "EMS", "Amazon", "DPD", "GLS", "Hermes", "Evri", "Royal Mail", "Parcelforce", "Yodel", "Aramex", "Japan Post", "Yamato", "Sagawa", "Deutsche Post", "SF Express", "SF", "Cainiao", "YunExpress", "4PX", "OnTrac", "LaserShip", "Purolator", "BEST Express", "Best", "DHL eCommerce"].map((b) => [b.toLowerCase(), b]),
).set("yanwen", "燕文").set("yun express", "YunExpress");

/** 整句对照。左边已经去掉开头的「The shipment has been」这类主语 */
const PHRASES = table(`
order created | order information received | information received | shipment information received | electronic information received | shipping information received | parcel information received | parcel data received | pre shipment | pre advice | data received | info received | we're expecting it = 已收到寄件信息，还没收到货
shipping label created | label created | shipment created | label printed | order printed | shipping label has been created = 已打面单，还没交给承运商
shipping label created, usps awaiting item | pre shipment info sent to usps, usps awaiting item | pre shipment info sent to usps | pre shipment, usps awaiting item = 已打面单，USPS 还没收到货
shipper created a label, ups has not received the package yet | order processed: ready for ups | shipment ready for ups = 发件人已打面单，UPS 还没收到货
shipment information sent to fedex | information sent to fedex = 寄件信息已发给 FedEx，还没收到货
sender is preparing item for posting | sender preparing item | sender is preparing item | origin post is preparing shipment | seller is preparing the shipment | preparing for shipment | preparing for dispatch = 寄件人正在准备寄出
order pickup service | pickup scheduled | pickup arranged | pickup requested | collection scheduled = 已预约上门取件
posting | posting/collection | collection | posted | posting / collection | acceptance | accepted | accepted by carrier | received by carrier | picked up | pickup | pickup scan | picked up by carrier | carrier picked up the | carrier has picked up the | collected from sender | collected by carrier | in possession of carrier | we've got it | mailed | drop off | dropped off | we have your package | we have your parcel | carrier picked up the package | carrier picked up the parcel | receive item from customer | Übernommen | acceptance by carrier | origin acceptance | carrier has received the package | carrier has received the parcel | we have received your item | we have received your parcel | we have your item = 已揽收
usps in possession of item | in possession of usps | accepted at usps origin facility | accepted at usps origin sort facility = USPS 已收到货
received by fedex | in fedex possession = FedEx 已收到货
received after fedex cutoff = 过了 FedEx 当天的截止时间，下一个工作日再走
origin scan = 始发网点已扫描
export scan = 出口已扫描
import scan = 进口已扫描
destination scan = 目的地已扫描
arrival scan = 到站已扫描
departure scan = 离站已扫描
warehouse scan | facility scan | scanned = 已扫描
on the way | in transit | moving through network | in transit to next facility | on its way | transiting | transit | in transportation | moving within network | in transit to destination | en route | travelling to destination | it's in our network = 运输途中
in transit, arriving late | arriving late = 运输途中，会比原来说的晚到
in transit, arriving on time | arriving on time | on schedule = 运输途中，能按时到
a trusted third party vendor is on the way with your | a trusted third party vendor is on the way with your package = 由合作的派送公司送来
your package is expected to arrive on the scheduled delivery date | expected to arrive on the scheduled delivery date = 预计按原定日期送到
arrival | arrived | arrival at facility | inbound | arrival inbound | inbound scan | checked in = 已到站
departure | departed | dispatched | outbound | outbound scan | sent | shipped | sent out | dispatch | has shipped = 已发出
vehicle departed | truck departed = 车辆已发车
vehicle arrived | truck arrived = 车辆已到站
processing | in process | being processed = 处理中
sorting completed | sorted | sorting complete | sort completed = 已分拣
process completed for departure = 出口手续已办好
electronic customs information submitted | electronic customs data submitted | customs data submitted | customs information submitted | customs declaration submitted = 电子报关信息已提交
loaded | loaded on vehicle | loaded onto vehicle | loaded on truck = 已装车
unloaded = 已卸车
unable to locate = 暂时找不到包裹
flight departed | flight departure | airline departure | airline departed | aircraft departed | flight took off | departed by air = 航班已起飞
flight arrived | flight arrival | airline arrival | airline arrived | aircraft arrived | flight landed = 航班已落地
international flight has departed | international flight departed = 国际航班已起飞
international flight has arrived | international flight arrived = 国际航班已落地
assigned to flight | booked on flight | flight booked | space booked = 已订舱，等航班
flight delayed | flight delay = 航班延误
handed over to the carrier | handed over to carrier | handover to carrier | hand over to carrier | tendered to carrier | transferred to carrier | delivered to carrier = 已交给承运商
handed over to the local carrier | handed over to local carrier | transferred to local carrier | received by local carrier | received by local delivery company | received by last mile carrier | accepted by last mile carrier | tendered to delivery service provider | transferred to local delivery partner = 已交给当地派送公司
handed over to airline | hand over to airline | delivered to airline | received by airline | handed over to the airline = 已交给航空公司
handed over to line haul | handed over to linehaul | received by line haul | received by linehaul | accepted by line haul = 已交给干线运输
handed over to export customs | presented to export customs | submitted to export customs | sent to export customs = 已交给出口海关
handed over to import customs | presented to import customs | submitted to import customs = 已交给进口海关
handed over to customs | presented to customs | submitted to customs | sent to customs | inbound into customs | delivered to customs | presented to customs for inspection | send item to customs = 已交给海关
in customs | customs | at customs | customs clearance | customs processing | customs clearance in progress | clearance in progress | customs clearance processing | under customs clearance | being cleared through customs | being processed for customs clearance | customs clearance started | clearance processing | customs clearance in process | clearance event | processing at customs | being processed for clearance | processed for clearance = 海关处理中
import customs clearance started | import customs clearance start | import clearance started | import customs clearance in progress | import clearance in progress | import customs clearance has started = 进口清关中
export customs clearance started | export customs clearance start | export clearance started | export customs clearance in progress | export clearance in progress | export customs clearance has started = 出口清关中
available for clearance | ready for customs clearance | ready for clearance = 可以办清关了
awaiting customs clearance | waiting for customs clearance | pending customs clearance | customs clearance pending = 等待清关
pending inspection at the customs | pending customs inspection | awaiting customs inspection | waiting for customs inspection = 等待海关查验
customs inspection | under customs inspection | customs inspecting | selected for customs inspection | inspection by customs | being inspected by customs = 海关查验中
passed customs inspection = 海关查验已通过
held by customs | held in customs | customs hold | retained by customs | detained by customs | detained at customs | on hold at customs | being held by customs | being held at customs = 被海关留下，等处理
held by import customs | held by import customs for inspection = 被进口海关留下，等处理
held by export customs = 被出口海关留下，等处理
customs clearance completed | customs clearance complete | customs cleared | cleared customs | clearance completed | clearance complete | clearance processing complete | customs clearance processing complete | customs clearance has been completed | customs clearance finished | customs clearance successful | customs clearance success | released by customs | released from customs | customs released | customs has released your shipment | inbound out of customs | cleared by customs | left customs | departed customs | customs release | release from customs | released from customs: customs cleared | released by the customs agency | released by the government agency | given a release by customs = 清关完成，海关已放行
import customs clearance completed | import customs clearance complete | import clearance completed | import clearance complete | import clearance success | import customs cleared | international shipment release import | released by import customs | cleared import customs | import customs clearance success = 进口清关完成，已放行
export customs clearance completed | export customs clearance complete | export clearance completed | export clearance complete | export clearance success | export customs cleared | cleared export customs | international shipment release export | released by export customs | export customs clearance success = 出口清关完成，已放行
released | release = 已放行
returned from import customs | returned from customs import | returned from customs (import) = 进口海关处理完，已交回邮局
returned from export customs | returned from customs export | returned from customs (export) = 出口海关处理完，已交回邮局
returned from customs | received from customs | return item from customs | receive item from customs = 海关处理完，已交回邮局
customs status updated | customs status update | customs clearance status updated = 海关状态有更新
broker notified to arrange for clearance = 已通知报关行办清关
clearance delay | customs clearance delay | customs clearance delayed | customs delay | uncontrollable clearance delay = 清关延误
clearance delay import | clearance delay, import = 进口清关延误
clearance delay export | clearance delay, export = 出口清关延误
clearance delay import, a personal effects form or self clearance is required = 进口清关延误：要填个人物品申报表，或者自己去清关
clearance delay import, a power of attorney is required = 进口清关延误：要交报关委托书
waiting for tax payment | awaiting tax payment | awaiting payment of duties | awaiting payment of duties and taxes | waiting for payment of customs duty | pending tax payment | duties and taxes due | duty payment required | awaiting duty payment | customs charge due | customs charges due | import charges due = 等待缴税
tax paid | taxes paid | duties paid | duty paid | tax payment completed = 税已缴
waiting for the recipient to submit the declaration materials to the customs | waiting for the recipient to submit declaration materials = 等收件人向海关提交申报材料
waiting for the recipient to submit the declaration materials or return procedures to the customs = 等收件人向海关提交申报材料，或者办退运
additional information required | documents required | missing documents | awaiting documents | customs: awaiting documents | additional documents required = 要补材料
received by warehouse | arrived at warehouse | warehouse received | received at warehouse | inbound in warehouse = 仓库已收到
shipped from warehouse | left the warehouse | outbound from warehouse | departed warehouse | shipped out from warehouse | shipped out from the warehouse = 已从仓库发出
arrived in destination country | arrive at destination country | arrived at destination country | arrived in destination country/region | arrived at destination country/region = 已到目的国
departed country of origin | left country of origin | departed from origin country | left from departure country/region = 已离开始发国
out for delivery | out for delivery today | out for physical delivery | on fedex vehicle for delivery | loaded on delivery vehicle | loaded on delivery vehicle for delivery | on vehicle for delivery | on vehicle for delivery today | with delivery courier | out with courier for delivery | with courier | with the courier for delivery | being delivered | delivering | in delivery | on delivery | delivery in progress | courier is out for delivery | loaded into the delivery vehicle | out for delivery with carrier | send item out for physical delivery | Wird zugestellt = 派送中
due to be delivered today | will be delivered today | delivery today | arriving today = 预计今天送到
delivery scheduled | scheduled for delivery | delivery has been scheduled | delivery arranged | physical delivery scheduled = 已安排派送
redelivery scheduled | redelivery scheduled for next business day | rescheduled for delivery | delivery rescheduled | will attempt again next business day | rescheduled to next delivery day | rescheduled delivery | redelivery arranged | the delivery has been rescheduled = 已改约，会再送一次
scheduled for delivery next business day = 下一个工作日派送
delivered | final delivery | successfully delivered | delivery successful | delivered successfully | delivery completed | delivery complete | delivered to recipient | delivered to the recipient | signed | signed for | delivered and signed | proof of delivery | successful delivery | deliver item = 已送达
signed off by the receiver | signed for by the receiver | signed by the receiver | signed by recipient | signed for by recipient | signed off by the recipient | signed by the recipient | signed by customer | signed by receiver = 收件人已签收
delivered, signed by recipient = 已送达，收件人已签收
delivered to agent, front desk/reception/mail room | delivered, front desk/reception/mail room | delivered, front desk/reception = 已送达，由前台或收发室代收
delivered to agent, left with individual = 已送达，由别人代收
delivered, in/at mailbox = 已放进信箱
delivered, left with individual = 已送达，交给了人
delivery attempted | attempted delivery | delivery attempt | unsuccessful delivery | unsuccessful (attempted) delivery | attempted/unsuccessful delivery | attempted / unsuccessful (physical) delivery | delivery failed | failed delivery | delivery unsuccessful | delivery attempt failed | failed delivery attempt | delivery attempt unsuccessful | unsuccessful delivery attempt | unsuccessful item delivery attempt | attempted/unsuccessful (physical) delivery | attempted delivery today | we tried to deliver your item = 送了一次，没送成
customer not available or business closed | recipient not available | recipient not home | recipient unavailable | customer not available | nobody at home | no one at home | receiver not available | addressee not available | addressee absent | recipient absent | recipient was not home | consignee not available | delivery attempted, recipient not home | delivery attempted recipient not home | the customer was not available when ups attempted delivery | the receiver was not available for delivery | the recipient was not available for delivery | customer was not available when ups attempted delivery | tentatively absent = 送的时候没人在
business closed | business is closed | addressee's business is closed | company closed | delivery attempted, consignee premises closed | consignee premises closed | office closed = 送的时候单位没开门
notice left | notice left (no authorized recipient available) | card left | we left a card | left notice | we've left a notice | we left a notice = 没人在，留了通知单
available for pickup | ready for pickup | ready for recipient pickup | ready for collection | available for collection | arrival at collection point for pickup | arrived at collection point | arrived at pickup point | ready for collection by the recipient | held at location for pickup | arrival at collection point for pickup (by recipient) = 可以去自提了
picked up by recipient | collected by recipient | collected by customer | picked up by customer | collected by addressee | picked up at post office | delivered, individual picked up at post office | delivered, individual picked up at postal facility = 收件人已自提
incorrect address | insufficient address | address incorrect | wrong address | bad address | incomplete address | address problem | address issue | incorrect recipient address | address information needed | invalid address | address incomplete = 地址不对或不全
address updated | address corrected | address changed | the address has been corrected = 地址已改
addressee unknown | recipient unknown | unknown addressee | addressee not known = 地址上找不到这个收件人
refused | refused by recipient | recipient refused | refused by the recipient | delivery refused | refused by addressee | addressee refused | recipient refused delivery | refused by the receiver = 收件人拒收
exception | shipment exception | delivery exception | alert | transit exception | operational exception = 有异常
delay | delayed | shipment delayed | delivery delayed | operational delay | transportation delay | unexpected delay | delay in transit | item/shipment delayed | delayed in transit | local delay = 延误
weather delay | delayed due to weather | delay due to weather | severe weather conditions have delayed delivery = 天气原因延误
on hold | held | shipment on hold = 暂停处理
damaged | damage reported | shipment damaged = 包裹有破损
lost | shipment lost = 包裹丢失
missorted | missent | mis sorted | misrouted | missorted, being rerouted = 分错地方了，正在改送
scheduled to depart on the next planned movement = 等下一班发出
returning | sent back to sender | returning to sender | return to sender | being returned to sender | return in progress | on the way back to sender | return initiated | returning package to shipper | return to shipper | being returned = 退回途中
returned | returned to sender | returned to shipper | return completed | delivered to sender | delivered, to original sender = 已退回寄件人
cancelled | canceled | order cancelled | order canceled | shipment cancelled | shipment canceled = 已取消
expired | tracking expired = 太久没有更新
no information | not found | no tracking information available = 还查不到
left = 已离开
received = 已收到包裹
collected = 已取件
sorting | in sorting = 分拣中
processed | processed through facility | processing completed = 已处理
loading = 装车中
unloading = 卸车中
awaiting flight | waiting for flight | waiting for the flight | pending flight = 等航班
customs inspection completed = 海关查验已结束
undelivered | unable to deliver | unable to deliver shipment | unable to deliver item | could not be delivered | undeliverable = 没送成
presumed lost = 包裹可能丢了
awaiting pickup | waiting for pickup | waiting to be collected | awaiting collection = 等待取件
awaiting collection by recipient | awaiting collection by the consignee as requested | awaiting collection by the recipient as requested | awaiting collection by recipient as requested | awaiting recipient pickup = 等收件人自提
ready for delivery = 准备派送
delivered to agent for final delivery | delivered to an agent for final delivery = 已交给代收方，由代收方转交
delivered to agent | delivered, to agent = 已送到代收人
order received | order accepted | order confirmed | order placed | order received successfully = 订单已收到，还没交给承运商
order processed = 订单已处理，还没交给承运商
usps awaiting item = USPS 还没收到货
shipment received, package acceptance pending | shipment received, acceptance pending = 整批已收到，等逐件扫描
sender dispatching item | sender is dispatching item = 寄件人正在寄出
presented to export customs/security = 已交给出口海关、安检
held by export customs/security = 被出口海关、安检留下，等处理
returned from export customs/security | returned from customs/security (export) = 出口海关、安检处理完，已交回邮局
into sorting center = 到达分拣中心
out of sorting center = 离开分拣中心
send item abroad | dispatched to overseas | sent abroad | international dispatch = 已发往国外
receive item from abroad = 已收到国外来的包裹
receive item at office of exchange = 国际互换局已收到
receive item at sorting center = 分拣中心已收到
receive item at delivery office = 派送网点已收到
absence = 没人在
awaiting delivery scan = 等派送扫描
unclaimed = 没人领
unclaimed/being returned to sender = 没人领，退回途中
notice left (no secure location available) = 没有安全的地方放，留了通知单
notice left (business closed) = 送的时候单位没开门，留了通知单
notice left (receptacle full/item oversized) = 信箱放不下，留了通知单
no access to delivery location | unable to access delivery location = 进不去送货的地方
no answer = 没人应门
no such number = 没有这个门牌号
moved, left no address = 收件人搬走了，没留新地址
at customer request | per recipient request | per customer request | at recipient's request = 按收件人的要求
pending release from a government agency = 等政府部门放行
once they release it, your package will be on its way | thank you for using | looking forward to serving you again | thank you for your patience | have a nice day | we're adjusting delivery plans as quickly as possible | we're adjusting plans to deliver your package as quickly as possible =
forwarded for delivery = 已转去派送
further clearance processing is required | further clearance processing required = 还要继续办清关
address inaccessible = 地址进不去
left near the front door or porch | delivered near the front door or porch | left at the front door or porch = 已送到门口
handed directly to a resident | handed directly to resident | handed to resident | it was handed directly to a resident | it was handed to a resident = 已当面交给住的人
last mile tracking number received | lastmile tracking number received | last mile tracking received = 已拿到派送段单号
yanwen pickup scan = 燕文已揽收
yanwen facility outbound = 离开燕文网点
yanwen facility inbound = 到达燕文网点
arrived at facility and measured = 到达网点，已称重量尺寸
ready for shipping from warehouse = 仓库已备好，等发出
arrived at destination area | arrived in destination area = 已到收件地区
insert item into bag = 已装袋
addressee requests own pickup = 收件人要自提
being held = 保管中
addressee notified | recipient notified = 已通知收件人
addressee being contacted | recipient being contacted = 正在联系收件人
retention period expired = 过了保管期
forwarded = 已转寄
delivered to agent, picked up at usps = 代收人已从 USPS 取走
reminder to schedule redelivery of your item = 提醒：可以约再送一次
vacant = 那里没人住
return to sender processed | will be returned to sender | will be returned to the sender = 要退回寄件人
problem with address = 地址有问题
cleared customs and is on the way = 清关完成，运输途中
we'll make a second attempt the next business day | we'll make another attempt the next business day | we'll make a final attempt the next business day = 下一个工作日再送一次
the company or receiver name is incorrect = 收件人名字不对
this may delay delivery = 可能会晚到
a late trailer arrival has caused a delay = 货车晚到，延误
transferred to local post office for delivery = 已交给邮局派送
refused by the receiver and will be returned to the sender = 收件人拒收，要退回寄件人
delivery updated = 派送安排有变动
hold at location request accepted = 已同意留在网点，等收件人自提
received after final location pickup has occurred = 过了当天最后一次收件，下一个工作日再走
future delivery requested = 收件人要求改天送
delivery option requested = 收件人申请改派送方式
signed for by = 有人签收
registered to be processed by customs = 已在海关登记，等处理
forwarded to a third party | forwarded to third party = 已转给别的公司
processing completed at origin = 始发网点已处理
retention = 网点保管中
redelivery = 再送一次
investigation = 查询中
ordered = 已下单
delivery attempted but no secure location was available = 送了一次，没有安全的地方放
delivery appointment scheduled = 已约好派送时间
customs declaration started = 已开始报关
tax id required = 要补税号
Abgeholt | Die Sendung wurde abgeholt = 已取件
Zugestellt | Erfolgreich zugestellt | Sendung zugestellt | Paket zugestellt | Die Sendung wurde erfolgreich zugestellt | Die Sendung wurde zugestellt | Zustellung erfolgreich | Die Sendung wurde an den Empfänger zugestellt | Die Sendung wurde ausgeliefert | Ausgeliefert = 已送达
In Zustellung | Die Sendung wurde in das Zustellfahrzeug geladen | Die Sendung befindet sich in der Zustellung | In das Zustellfahrzeug geladen | Zustellfahrzeug beladen | Heute in Zustellung | Die Sendung ist in Zustellung | Die Sendung befindet sich in Zustellung = 派送中
Unterwegs | Transport | In Transport | Die Sendung ist unterwegs | Die Sendung befindet sich auf dem Weg zum Empfänger = 运输途中
Eingeliefert | Die Sendung wurde eingeliefert | Die Sendung wurde vom Absender in der Filiale eingeliefert = 已揽收
Die Auftragsdaten zu dieser Sendung wurden vom Absender elektronisch an DHL übermittelt | Die Sendung wurde elektronisch angekündigt | Elektronisch angekündigt | Sendungsdaten übermittelt | Auftragsdaten übermittelt = 已收到寄件信息，还没收到货
Die Sendung wurde im Start-Paketzentrum bearbeitet | Im Start-Paketzentrum bearbeitet = 始发包裹中心已处理
Die Sendung wurde im Ziel-Paketzentrum bearbeitet | Im Ziel-Paketzentrum bearbeitet = 目的地包裹中心已处理
Die Sendung wurde im Paketzentrum bearbeitet | Im Paketzentrum bearbeitet = 包裹中心已处理
Die Sendung ist in der Region des Empfängers angekommen | Die Sendung ist in der Region des Empfängers angekommen und wird im nächsten Schritt zur Zustellbasis transportiert = 已到收件地区
Die Sendung ist im Zielland eingetroffen | Die Sendung ist im Zielland angekommen | Sendung im Zielland eingetroffen = 已到目的国
Die Sendung wird für den Weitertransport vorbereitet = 准备继续运输
Die Sendung wird zur Zustellung vorbereitet | Die Sendung wird für die Zustellung vorbereitet = 准备派送
Die Sendung liegt zur Abholung bereit | Zur Abholung bereit | Die Sendung liegt in der Filiale zur Abholung bereit | Die Sendung liegt für den Empfänger zur Abholung bereit | Abholbereit | In der Filiale abholbereit | Im Paketshop abholbereit = 可以去自提了
Verzollung | In Verzollung | Zollabfertigung | Die Sendung befindet sich in der Verzollung | Die Sendung wird verzollt | Die Sendung wurde dem Zoll vorgeführt = 海关处理中
Verzollung abgeschlossen | Sendung verzollt | Verzollt | Zollabfertigung abgeschlossen | Die Zollabfertigung ist abgeschlossen | Die Sendung wurde vom Zoll freigegeben | Vom Zoll freigegeben = 清关完成，海关已放行
Zustellversuch erfolglos = 送了一次，没送成
Empfänger nicht angetroffen | Der Empfänger wurde nicht angetroffen = 送的时候没人在
Zustellung nicht möglich | Die Sendung konnte nicht zugestellt werden = 没送成
Annahme verweigert | Der Empfänger hat die Annahme verweigert | Die Annahme der Sendung wurde verweigert = 收件人拒收
Der Empfänger hat die Sendung in der Filiale abgeholt | Der Empfänger hat die Sendung abgeholt | Vom Empfänger abgeholt = 收件人已自提
Die Sendung wurde im Export-Paketzentrum bearbeitet | Im Export-Paketzentrum bearbeitet = 出口包裹中心已处理
Die Sendung wurde im Import-Paketzentrum bearbeitet | Im Import-Paketzentrum bearbeitet = 进口包裹中心已处理
Rücksendung | Die Sendung wird an den Absender zurückgesandt | Rücksendung an den Absender | Zurück an Absender = 退回途中
Die Sendung wurde an einen Nachbarn zugestellt | Die Sendung wurde beim Nachbarn abgegeben | Zugestellt an Nachbarn | Zustellung an Nachbar | Beim Nachbarn abgegeben = 已送到邻居
Die Sendung wurde an die Packstation geliefert | Die Sendung wurde in die Packstation eingestellt = 已送到自提柜
Die Sendung wurde in die Filiale gebracht | Die Sendung wurde in eine Filiale gebracht = 已送到自提网点
Die Sendung wird in eine Filiale gebracht | Die Sendung wird in die Filiale gebracht = 正送去自提网点
Die Sendung hat das Import-Paketzentrum im Zielland/Zielgebiet verlassen | Die Sendung hat das Import-Paketzentrum im Zielland verlassen = 离开目的国进口包裹中心
Die Zustellung erfolgt voraussichtlich heute | Die Zustellung erfolgt heute = 预计今天送到
Sobald die Sendung von uns bearbeitet wurde, erhalten Sie weitere Informationen =
Versendet | Versandt | Die Sendung wurde versandt | Die Sendung wurde versendet = 已发出
Verspätet | Verzögerung | Die Sendung verspätet sich | Die Zustellung verzögert sich = 延误
Adresse unvollständig | Adresse fehlerhaft | Falsche Adresse = 地址不对或不全
An Zoll übergeben | An den Zoll übergeben | Die Sendung wurde an den Zoll übergeben = 已交给海关
Beschädigt | Die Sendung ist beschädigt | Die Sendung wurde beschädigt = 包裹有破损
Zustellung verschoben = 派送改期了
Die Sendung wurde im Paketshop abgegeben | Im Paketshop abgegeben = 已放到包裹店
差出人から送付 = 寄件人已寄出
引受 | 荷物受付 | 集荷 | 集荷完了 | 荷受け | 荷物お預かり = 已揽收
荷物情報受付 | 伝票番号登録 | 送り状作成 = 已收到寄件信息，还没收到货
発送 | 発送済み | 発送完了 | 発送されました | センター発送 | 出荷済み = 已发出
輸送中 = 运输途中
到着 | 営業所到着 | 到着済み | 郵便局に到着 | 営業所に到着 | センター到着 = 已到站
配達店到着 | 配達店に到着 = 已到派送网点
通過 | 作業店通過 | 中継 | ネコポス通過 = 已经过中转站
中継中 = 中转途中
国際交換局に到着 | 国際交換支店に到着 = 到达国际互换局
国際交換局から発送 | 国際交換支店から発送 = 离开国际互换局
通関手続中 | 通関手続き中 | 通関中 = 海关处理中
通関手続きが完了しました | 通関完了 | 輸入許可 | 通関手続完了 = 清关完成，海关已放行
輸出許可 = 出口清关完成，已放行
税関検査のため税関へ提示 | 税関へ提示 = 已交给海关
税関から受領 = 海关处理完，已交回邮局
国外へ発送 | 国際郵便として発送 = 已发往国外
持ち出し中 | 配達中 | 配達に出発 | 配達員が持ち出し中 | 配達中です | お客様のお荷物を配達中です = 派送中
お届け済み | 配達完了 | 配達済み | お届け先にお届け済み | 投函完了 | 投函完了（宅急便コンパクト） | 窓口でお渡し | 配達しました | 投函済み = 已送达
ご不在のため持ち戻り | 持戻（ご不在） | ご不在 | ご不在のため持ち帰り | ご不在のため営業所に持ち帰りました = 送的时候没人在，已带回
営業所保管 | 郵便局で保管 = 网点保管中
あて所不明 | 宛先不明 = 地址上找不到这个收件人
差出人に返送 | 差出人へ返送 | 返品 = 退回寄件人
差出人に返送済み | 差出人へ返送済み | 返品完了 = 已退回寄件人
住所不明 | 持戻（住所不明） = 地址不对或不全
持ち戻り = 没送成，已带回
受取拒否 = 收件人拒收
配達予定 = 已安排派送
依頼受付（配達日・時間帯変更） | 配達予定日の変更 = 已改派送时间
ご来店予定（保管中） = 等收件人来取
配達完了（宅配ボックス） | 宅配ボックスにお届け済み = 已放进快递柜
伝票番号未登録 = 还查不到
調査中 = 查询中
配達日・時間帯指定（保管中） | 配達日時指定 = 已约时间，等派送
配達希望受付 | 依頼受付（再配達） = 收件人已约再送一次
依頼受付（直接来店引取） = 收件人要去网点自取
持戻（休業・定休日） = 送的时候单位没开门，已带回
調査中（ご不在） = 送的时候没人在，正在处理
出荷準備中 = 寄件人正在准备寄出
配送業者に引き渡し済み = 已交给承运商
置き配完了 = 已送达，放在约好的地方
お受け取り可能です = 可以去自提了
通関保留 = 被海关留下，等处理
国際輸送中 = 国际运输途中
日本に到着 = 到达日本
`);

/** 国家：地名表里没有的也要认，「LEIPZIG - GERMANY」「Leaving the UK」 */
const COUNTRIES = table(`
germany | deutschland = 德国
united kingdom | uk | great britain | england = 英国
united states | usa | united states of america = 美国
japan = 日本
china | mainland china | china, people's republic = 中国
hong kong | hong kong sar | hong kong sar, china = 香港
taiwan | taiwan, china = 台湾
south korea | korea, republic of = 韩国
netherlands | netherlands, the = 荷兰
belgium = 比利时
france = 法国
italy = 意大利
spain = 西班牙
poland = 波兰
austria = 奥地利
switzerland = 瑞士
czech republic = 捷克
denmark = 丹麦
sweden = 瑞典
ireland = 爱尔兰
canada = 加拿大
australia = 澳大利亚
singapore = 新加坡
malaysia = 马来西亚
thailand = 泰国
vietnam = 越南
united arab emirates = 阿联酋
bahrain = 巴林
`);
const ALIAS = new Map(PLACES.flatMap((p) => p.aliases.map((a): [string, string] => [a.toLowerCase(), p.label])));
/** 正好就是这个地方，不多不少 */
const exactPlace = (s: string): string | null => ALIAS.get(s.trim().toLowerCase()) ?? ALIAS.get(s.trim().toLowerCase().replace(/ (?:city|prefecture|province|international airport|airport)$/, "")) ?? COUNTRIES.get(norm(s)) ?? null;

/** 美国的州、加拿大的省 */
const STATE = /,? (?:A[KLRZ]|C[AOT]|D[CE]|FL|GA|HI|I[ADLN]|K[SY]|LA|M[ADEINOST]|N[CDEHJMVY]|O[HKNR]|PA|PR|QC|RI|S[CD]|T[NX]|UT|V[AT]|W[AIVY]|AB|BC)$/;

/** 轨迹后面括号里的地方。只认得出省、国家的，原文更细，就不翻；「Paris, TX」不是巴黎 */
function placeZh(raw: string): string | null {
  const s = raw.trim();
  const hit = placeIn(s);
  if (!hit || hit.tier !== 0) return exactPlace(s);
  const tail = STATE.exec(s)?.[0] ?? /,[^,]{1,40}$/.exec(s)?.[0] ?? "";
  const code = tail.replace(/^[, ]+/, "");
  const there = code.toUpperCase() === hit.country ? hit.country : STATE.test(tail) ? (/^(?:AB|BC|MB|N[BLS]|ON|PE|QC|SK)$/.test(code) ? "CA" : "US") : (placeIn(code)?.country ?? hit.country);
  return there === hit.country ? hit.label : null;
}

/** 「某某 Station」这种带名字的网点 */
const NAMED = /^([^\s].{0,40}?) (stations?|distribution center|sorting center|sort facility|sorting facility|processing center|transit center|transfer center|service depot|service center|service point|delivery center|delivery depot|delivery station|depot|facility|hub|branch|center|post office|warehouse|airport|gateway)$/i;
const KIND: Record<string, string> = { station: "站", stations: "站", airport: "机场", gateway: "口岸", hub: "枢纽", center: "中心", "service point": "服务点", "service depot": "服务网点", "service center": "服务中心", "delivery center": "派送中心" };
/** 名字：几个大写开头的词，或者全大写的「HEBRON, KY」。小写的多半是没认出来的话 */
const NAME = /^\p{Lu}[\p{L}\d.'&-]*(?:,? \p{Lu}[\p{L}\d.'&-]*){0,5}$/u;
/** 说事的词，名字里不会有：每个词都大写的「Arriving Soon」「ARRIVAL DELAYED」别当成地方 */
const PLAIN = new RegExp(`(?<!\\p{L})(?:${[
  "back|away|off|out|up|down|over|not|no|never|none|without|unable|un(?:known|successful|available|claimed|delivered)|with|at|in|on|by|to|for|from|and|or|but|if|when|until|after|before|once|because|due|via|as|is|was|be|been|being|has|have|will|may be|a|an|the|your|our",
  "late|early|earlier|later|soon|today|tomorrow|tonight|yesterday|now|time|(?:mon|tues|wednes|thurs|fri|satur|sun)day|day|week|date|hours?",
  "delay(?:s|ed)?|pending|(?:a|)waiting|cancell?ed|cancell?ation|(?:re)?scheduled?|expected|estimated?|notice|notif\\w+|request(?:s|ed)?|progress|risk|fail(?:s|ed|ure)?|errors?|exception|hold|held|stopped|refused|rejected|missed|missing|invalid|wrong|incorrect|incomplete|damaged?|lost|found|condition|issues?|problem|reason|weather|status|update[ds]?",
  "deliver(?:s|y|ed|ies)?|attempt(?:s|ed)?|returns?|returned|returning|arriv(?:al|ed|es|ing)|depart(?:ure|ed|s|ing)|dispatch(?:ed)?|process(?:ed|ing)?|sorted|sorting|scan(?:s|ned)?|sent|received|released?|cleared|collected|picked|available|ready|required|needed|completed?|final|next|address|recipient|receiver|consignee|customer|sender|shipper|message|voicemail|signature|documents?|information",
].join("|")})(?!\\p{L})`, "iu");
/** 单独拿来当名字不行，「Demo Air Hub」里可以有 */
const COMMON = /(?<!\p{L})(?:air|sea|ocean|road|rail|freight|cargo|parcels?|packages?|shipments?|items?|orders?|mail|customs|clearance|import|export|storage|production|transit|transport|stock|flight|vehicle|truck|card|door|access|behind|bulk|quarantine|inspection|review|error)(?!\p{L})/iu;
const isName = (s: string): boolean => NAME.test(s) && !PLAIN.test(s.replace(STATE, "")) && !COMMON.test(s);

const bare = (s: string): string => s.trim().replace(/^(?:the|an?|our|your)\s+/i, "").replace(/[\s.,;]+$/, "");

/** DHL 的「LEIPZIG - GERMANY」：去掉后面的国家 */
function city(s: string): string {
  const at = / - (\p{L}[\p{L} ,.]{1,40})$/u.exec(s);
  return at && (COUNTRIES.has(norm(at[1]!)) || placeIn(at[1]!)?.tier === 2) ? s.slice(0, at.index) : s;
}

/** 地方、经手的人。free：0 只认表里有的和城市；1 加上「某某 Station」；2 没见过的名字也留着原文用 */
function noun(raw: string, free: 0 | 1 | 2 = 2): string | null {
  // 【】里的就是名字，写成什么样都留着
  const boxed = /^【([^【】]{1,120})】$/.exec(raw.trim());
  const s = city(bare(boxed ? boxed[1]!.split(/[，。]/)[0]! : raw));
  if (!s || s.length > (boxed ? 120 : 80)) return null;
  if (/[【】，。]/.test(s)) return null;
  if (HAN.test(s)) return boxed || !KANA.test(s) ? s : null;
  const known = NOUNS.get(norm(s));
  if (known) return known;
  // Processing Centre (Inward Office of Exchange)
  const extra = /^([^()]+)\(([^()]+)\)$/.exec(s);
  if (extra) {
    const [a, b] = [noun(extra[1]!, 0), noun(extra[2]!, 0)];
    return a && b ? `${a}（${b}）` : boxed ? s : null;
  }
  // FedEx hub、local FedEx facility
  const lead = /^(local|origin|destination) /i.exec(s);
  const local = lead ? { local: "当地", origin: "始发地", destination: "目的地" }[lead[1]!.toLowerCase()]! : "";
  const words = (lead ? s.slice(lead[0].length) : s).split(" ");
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
    const [a, b] = [noun(inside[1]!, 0), noun(inside[2]!, free ? 2 : 0)];
    return a && b ? join(b, "的", a) : boxed ? s : null;
  }
  const place = exactPlace(s);
  if (place) return place;
  if (!free) return null;
  // Sort Facility LEIPZIG
  const kindFirst = /^(.{0,40}?(?:facility|center|hub|station|depot|office|airport|gateway)) (.+)$/i.exec(s);
  const first = kindFirst && isName(kindFirst[2]!) ? noun(kindFirst[1]!, 0) : null;
  if (first) return join(placeZh(kindFirst![2]!) ?? kindFirst![2]!, first);
  const named = NAMED.exec(s);
  if (named && (boxed || (NAME.test(named[1]!) && !PLAIN.test(named[1]!.replace(STATE, ""))))) {
    const kind = named[2]!.toLowerCase();
    return join(exactPlace(named[1]!) ?? named[1]!, KIND[kind] ?? NOUNS.get(kind) ?? "网点");
  }
  if (boxed) return NAME.test(s) ? (placeZh(s) ?? s) : s;
  return isName(s) && (free === 2 || STATE.test(s)) ? (placeZh(s) ?? s) : null;
}

/** 交接的对方：认得的，或者名字里写着是快递公司的。别的可能是人名，地名也不算 */
function company(raw: string): string | null {
  const s = bare(raw);
  if (exactPlace(s)) return null;
  const known = noun(s, 0);
  if (known) return known;
  const m = /^(.+) (?:express|logistics|courier|couriers|post|parcel|cargo|freight|delivery)$/i.exec(s);
  return m && isName(m[1]!) ? s : null;
}
/** 表里这几个是揽件的；「recipient」「customs」不是 */
const CARRIERS = new Set(["承运商", "当地派送公司", "合作物流公司", "航空公司", "干线运输"]);
function carrier(raw: string): string | null {
  const known = NOUNS.get(norm(bare(raw)));
  return known && !CARRIERS.has(known) ? null : company(raw);
}

function drop(raw: string): string | null {
  const s = bare(raw);
  const [first = "", ...rest] = s.split(" ");
  const brand = BRANDS.get(first.toLowerCase());
  const at = brand && DROP.get(norm(rest.join(" ")));
  return DROP.get(norm(s)) ?? (at ? join(brand, at) : null);
}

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

/** 前面没有 at、from 的，生名字多半不是地方 */
const sure = (s: string) => noun(s, 1);

/** 句式。先后有讲究：带两个地方的在前 */
const MOVES: [RegExp, Say][] = [
  [/^(?:left|placed) (?:at|in|with) (.{1,60})$/i, with1(drop, (a) => join("已送到", a))],
  [/^loaded at (.{1,60}?)[ ,]+(?:prepare|prepared|ready|preparing) to (?:be )?(?:send|sent) to (.{1,80})$/i, with2((a, b) => join("在", a, "装车，准备发往", b))],
  [/^(?:departed|departure|left|dispatched|sent)(?: from)? (.{1,60}?)[ ,]+(?:has been |and |and is )?(?:sent|heading|on the way|on its way|en route) (?:to|for) (.{1,80})$/i, with2((a, b) => join("离开", a, "，发往", b))],
  // 中国邮政的英文：mail leave【某地】，ing Send to Next stop【某地】
  [/^(?:left|leave|leaves) (.{1,70}?)[ ,，]+(?:ing )?send to next stop$/i, with1(noun, (a) => join("离开", a, "，发往下一站"))],
  [/^(?:left|leave|leaves) (.{1,70}?)[ ,，]+(?:ing )?send to next stop[ ,，:]+(.{1,80})$/i, with2((a, b) => join("离开", a, "，发往", b))],
  [/^(?:departed|departure|departs?|left|dispatched|dispatch|sent|shipped) (?:from )?(.{1,60}?) (?:to|for) (.{1,80})$/i, with2((a, b) => join("离开", a, "，发往", b))],
  [/^(?:arrival|arrived|arrives?) (?:at|in|into|to) (.{1,130})$/i, with1(noun, (a) => join("到达", a))],
  [/^(?:arrival|arrived|arrives?) (.{1,130})$/i, with1(sure, (a) => join("到达", a))],
  [/^arriving (?:at|in) (.{1,130})$/i, with1(noun, (a) => join("快到", a, "了"))],
  [/^inbound (?:in|at) (.{1,80})$/i, with1(sure, (a) => join("到达", a))],
  [/^outbound (?:in|at|from) (.{1,80})$/i, with1(sure, (a) => join("离开", a))],
  [/^(?:sent|dispatched|forwarded|shipped|transferred|departed|left|leaving|on the way|on its way|en route|in transit|transit|heading) (?:to|for) (.{1,80})$/i, with1(noun, (a) => join("发往", a))],
  [/^(?:dispatched|dispatch|sent|shipped|forwarded) from (.{1,80})$/i, with1(noun, (a) => join("从", a, "发出"))],
  [/^(?:departing|leaving) (?:from )?(.{1,80})$/i, with1(sure, (a) => join("正离开", a))],
  [/^(?:departure|departed|departs?|left|leaves?) from (.{1,80})$/i, with1(noun, (a) => join("离开", a))],
  [/^(?:departure|departed|departs?|left|leaves?) (.{1,80})$/i, with1(sure, (a) => join("离开", a))],
  [/^(?:received|accepted|scanned) (?:at|in) (.{1,80})$/i, with1(noun, (a) => join(a, "已收到"))],
  [/^(?:held|stored|on hold|kept) (?:at|in) (.{1,80})$/i, with1(noun, (a) => join("留在", a, "，等处理"))],
  [/^(?:sorted|sorting completed|sorting complete|sort completed) (?:at|in|from|by) (.{1,80})$/i, with1(noun, (a) => join(a, "已分拣"))],
  [/^sorting (?:at|in) (.{1,80})$/i, with1(noun, (a) => join(a, "分拣中"))],
  [/^(?:processed) (?:at|in|by|through) (.{1,80})$/i, with1(noun, (a) => join(a, "已处理"))],
  [/^(?:processing|being processed|in process|in processing) (?:at|in|by) (.{1,80})$/i, with1(noun, (a) => join(a, "处理中"))],
  [/^(?:customs )?clearance processing complete at (.{1,80})$/i, with1(noun, (a) => join(a, "清关完成"))],
  [/^(?:collected|picked up|accepted|received) by (.{1,60})$/i, with1(carrier, (a) => join(a, "已揽收"))],
  [/^received by (.{1,60})$/i, with1(company, (a) => join(a, "已收到"))],
  [/^delivered[ ,]+(?:to |at |in |left (?:at|in|with) )?(.{1,60})$/i, with1(drop, (a) => join("已送到", a))],
  [/^(?:handed over|hand over|handover|passed|transferred|tendered|given|delivered) to (.{1,60})$/i, with1(company, (a) => join("已交给", a))],
  // DHL 的「Delivered - Signed for by: 人名」
  [/^signed (?:for )?by:? (.{1,60})$/i, ([a]) => (isName(a!.trim()) ? "有人签收" : null)],
  [/^(.{1,40}?) (?:has )?picked up (?:(?:the|your) )?(?:shipment|package|parcel|item)$/i, with1(carrier, (a) => join(a, "已揽收"))],
  [/^(.{1,60}?) (?:- )?inbound$/i, with1(sure, (a) => join("到达", a))],
  [/^(.{1,60}?) (?:- )?outbound$/i, with1(sure, (a) => join("离开", a))],
  [/^(?:ready|available) for (?:collection|pick[- ]?up) (?:at|from) (.{1,60})$/i, with1(sure, (a) => join("可以去", a, "自提了"))],
  [/^held at (.{1,60}?) for (?:recipient )?(?:collection|pick[- ]?up)$/i, with1(sure, (a) => join("可以去", a, "自提了"))],
  [/^tendered at (.{1,60})$/i, with1(sure, (a) => join("已交到", a))],
  [/^(?:processed|being processed|processing) for (?:customs )?clearance at (.{1,60})$/i, with1(sure, (a) => join(a, "清关处理中"))],
  [/^transferred through (.{1,60})$/i, with1(noun, (a) => join("经过", a))],
  [/^reminder to pick up your item(?: before [a-z]{3,9} \d{1,2}, \d{4})?$/i, () => "提醒：该去自提了"],
  [/^expected delivery (?:today )?by (\d{1,2}:\d{2} ?[ap]m)$/i, ([a]) => `预计 ${a} 前送到`],
  [/^(?:please )?contact (.{1,40})$/i, with1((s) => BRANDS.get(s.trim().toLowerCase()) ?? null, (a) => join("要联系", a))],
  [/^(?:currently )?(?:at|in) (.{1,80})$/i, with1(sure, (a) => join("在", a))],
  [/^thank you for (?:using|choosing) .{1,60}$/i, () => ""],
];

/** 开头的「The shipment has been」「Your package is」「Item」。will be、being 留着：那是还没办好的 */
const SUBJECT = /^(?:(?:the|your|this|an?) )?(shipment|package|parcel|item|consignment|mail|goods|order)s? (?:(?:has|have|had)(?: now| already| just)?(?: been)? |(?:is|are|was|were)(?: now| currently| still)? )?/i;

/** 一段话。认不出是 null；是客套话，返回空字 */
function clause(text: string): string | null {
  const s = text.trim().replace(/[.!]+$/, "");
  if (!s) return "";
  const head = SUBJECT.exec(s);
  const cut = head ? s.slice(head[0].length) : "";
  // 「Your order has been received」先按「order received」找：收到的是订单，不是包裹
  const whole = PHRASES.get(norm(s)) ?? (cut ? (PHRASES.get(norm(`${head![1]} ${cut}`)) ?? PHRASES.get(norm(cut))) : undefined);
  if (whole !== undefined) return whole;
  for (const t of cut ? [s, cut] : [s])
    for (const [re, say] of MOVES) {
      const m = re.exec(t);
      const zh = m && say(m.slice(1));
      if (zh != null) return zh;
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
    if (!zh || said.includes(zh)) continue;
    // 「运输途中，运输途中，会比原来说的晚到」只说一遍
    if (said.length && zh.startsWith(`${said.at(-1)!}，`)) said.pop();
    said.push(zh);
  }
  return said.join("，");
}

const KNOWN = new Map<string, string | null>();

/** 括号里不是地方，是又说了一句没办成 */
const FAILED = /\b(?:not?|fail\w*|attempt\w*|pending|cancel\w*|return\w*|exception|delay\w*|await\w*|refus\w*|hold|held)\b|[未没不拒待]|失败|异常|取消|退回/i;

/** 一条轨迹的中文。已经是中文的、拿不准的是 null。后面「（Shanghai City）」这样的地方认得就一起翻，不认得就不重复写。 */
export function trackZh(text: string | null | undefined): string | null {
  const s = String(text ?? "")
    .replace(/\bcentre/gi, "center")
    .replace(/\bdespatch/gi, "dispatch")
    .replace(/[™®]/g, "")
    // 【】里逗号后面是电话、地址：不是地名，太长了还会让整句对不上
    .replace(/【([^【】，。]+)[，。][^【】]*】/g, "【$1】")
    .replace(/([【】])/g, " $1 ")
    .replace(/\s+/g, " ")
    .trim();
  if (!s || s.length > LONGEST) return null;
  const had = KNOWN.get(s);
  if (had !== undefined) return had;
  const at = /^([^（）]{2,300}) ?（(.{1,80})）$/.exec(s);
  // 菜鸟把地方写在前面：[Shanghai] Departed from sorting center
  const front = /^\[([^[\]]{2,40})\] ?(.{2,300})$/.exec(s);
  // 日文的括号可能是话的一部分：整句先对一遍
  const whole = PHRASES.get(norm(s));
  const [body, place] = whole !== undefined ? [s, ""] : at ? [at[1]!, at[2]!] : front ? [front[2]!, front[1]!] : [s, ""];
  const foreign = KANA.test(body) || PHRASES.has(norm(body)) || (LETTER.test(body) && !HAN.test(body.replace(/【[^】]{0,120}】/g, "")));
  const zh = foreign ? whole || sentence(body) || null : null;
  const where = zh && place ? placeZh(place) : null;
  const out = zh && !(place && !where && FAILED.test(place)) && (where && !zh.includes(where) ? `${zh}（${where}）` : zh) || null;
  if (KNOWN.size > 2000) KNOWN.clear();
  KNOWN.set(s, out);
  return out;
}
