/**
 * 轨迹写着到了国内自提点的，按「已签收」算（用户 2026-12-29 定的）。
 *
 * - 只看轨迹写的字，不看查询供应商给的状态：有的供应商把「正在派送」和「待取件」写成同一个。
 * - 要两样都有：① 最新一条说东西已经到了自提点 / 放进了快递柜，等收件人去拿；② 在国内。
 * - 国外的自提点、寄去转运仓的那一程、认不出在哪的，都不算，阶段照旧。
 * - 被海关扣着、要先补税交证件、在机场货站等着提的，也写「请收件人领取」，都不算：那是有事要办，不能藏起来。
 * - 拿不准就不算：少算一个，点一下「已签收」就行；多算一个，还没到的包裹会从看板上消失。
 */
import { eventPlace } from "../../src/domain/places.ts";
import { foldHan } from "./hanFold.ts";
import { inCustoms } from "./packageLight.ts";

const any = (...parts: string[]) => new RegExp(parts.join("|"), "i");

/** 收件人自己去拿的地方 */
const SPOT_ZH = "自提[点柜网站处]|[取提][件货]点|代[收取]点|驿站|快递柜|智能柜|包裹柜|丰巢|速递易|快递超市";
const SPOT = new RegExp(SPOT_ZH);
/** 还没发生的、有条件的、没成的，已经退走的，或者是寄件那头叫快递员来取 */
const NOT_YET_ZH = any(
  "即将|(?<!已|已经)将[要会]?(?=[^，。；]{0,4}[送放存派投到由])|预计|准备|正在|[派配运]送中|派件中|投递中|[送发转派运]往",
  "尚未|还没|未能|没能|未[到抵放存送投入]|没有?[到抵放存送投入]|无法|不能|不了|失败|[如若]需|[如若]要|如果|假如|也可|可选|要求|预约|申请|改[送派投放到为]",
  "上门|(?:待|等候?)[^，。；]{0,4}(?:快递员|小哥|业务员|揽收员)|(?:快递员|小哥|业务员|揽收员)[^，。；]{0,6}(?:取件|收件|揽)|揽[收件]",
  "(?:逾期|超时|超期)未[取领](?!取?[^，。；]{0,3}[将会则])|已退|退回[中寄发商]|正在退|退件",
  // 去领的是单据，不是包裹
  "领取[^，。；,;]{0,4}(?:通知|单证|单据|证明|发票|文件|凭证(?!件)|补偿)",
  // 驿站自己的中转场、仓库：还要再派一程；没放成，又安排派送
  `(?:${SPOT_ZH})[^，。；,;]{0,8}(?:中转|分拨|分拣|转运|集散|仓库|处理中心)|下一站`,
  `等待[^，。；,;]{0,2}(?:分拨|分拣|中转|转运|派送|配送|投递|装车)|(?:${SPOT_ZH})[^。；;]{0,20}(?:重新|再次|二次|安排)[派配投]`,
);
/** 判断前先去掉的：「如有破损请拒收」这种假设的话，地名里带海关、进口的 */
const ASIDE_ZH = new RegExp(
  [
    "[如若][有遇对][^，。；,;请]{0,8}(?:疑问|问题|异议|破损|丢失|遗失|损坏|异常)[^，。；,;请]*(?:[，,]? ?请[^，。；,;]*)?",
    "(?:海关|口岸)(?:路|街|宿舍|小区|新村|社区|花园|公寓)|进口(?:超市|商品|食品|零食|水果|母婴)",
  ].join("|"),
  "g",
);
/** 有事要办的：在机场货站、监管仓，扣着，要先补税、审核；拒收、放不下、又拿走了、丢了。整条都看，写在哪一句都不算 */
const STUCK_ZH = any(
  "(?<!百)货站(?!点)|监管[仓库场]|保税[仓库]|[互交]换局|检疫|扣[留押]|[暂查]扣",
  "(?<![国地完含免包]|已[^，。；,;]{0,5})税(?!务|局|[^，。；,;]{0,3}已)|(?<!已[^，。；,;]{0,3})缴|审核(?!已?(?:通过|完成))",
  // 要先去申报、办完手续、等处理好才能领。「办理取件」「办理入库」不是
  "(?<!已[^，。；,;]{0,3}|免|[无不][需用必])申报(?!已?(?:完成|通过))",
  "(?<!已[^，。；,;]{0,3})(?:补办|办(?:理|完|好|妥|手续))(?!(?:快件|包裹|邮件|本人|自助)?(?:取件|取货|提货|自提|自取|领取|取走|签收|收货|代收|代存|寄存|暂存|入库|入柜|出库))",
  "(?:处理|解决)[^，。；,;]{0,4}后[^，。；,;]{0,4}(?:取件|取货|提货|自提|自取|领取)",
  "拒收|拒签|柜满|满柜|已满(?!足| ?\\d)|(?:已|(?<![将会])被)[^，。；,;请]{0,6}(?:取出|取回|取走|收回)|已(?:失效|作废)",
  "(?:快件|包裹|邮件|货物|物品)[^，。；,;]{0,4}(?:丢失|遗失|破损|损坏)(?![^，。；,;]{0,4}[不自])|(?<!不[^，。；,;]{0,6})赔[偿付]|理赔",
);
/** 只说机场、码头，没说哪个自提点的，是在等着提货。「机场路驿站」不是 */
const PORT_ZH = /机场(?![东西南北]?路|大道|新村|镇|街)|航站楼|码头|港口/;
const THERE_ZH = any(
  // 已到达【XX 驿站】、已放入丰巢快递柜、暂存至 XX 代收点
  `(?:到达|抵达|放[入至到在置]|存[入放至到]|暂存|寄存|(?:已|被)[^，。；,;]{0,6}(?:送[达至到抵]|投[递放入至到]))[^，。；,;]{0,30}(?:${SPOT_ZH})`,
  // 由 XX 驿站代收、【XX 驿站】已代收
  `(?:${SPOT_ZH})[^，。；,;]{0,10}(?:代收(?!点)|代存|保管)`,
  // 请凭取件码 1-2-3456 取件、请及时到 XX 领取
  "请(?!等|耐心|稍)[^。；;]{0,40}(?:取件|取货|提货|自提|自取|领取|取走)",
  "(?:待|等候?)(?:收件人|客户|顾客|用户|买家|您)?(?:本人)?(?:前来|到店)?(?:自提|自取|领取)",
  "(?:待|等候?)(?:收件人|客户|顾客|用户|买家|您)(?:本人)?(?:前来|到店)?(?:取件|取货|提货)",
  "(?:已|成功)[入投]柜|[入投]柜成功",
);

const SPOT_EN = "pickup (?:point|location|station|shop|store|locker|counter)|collection (?:point|shop|store|locker)|lockers?|parcel ?shop|access point|cainiao (?:post |pickup )?station|hive ?box";
const NOT_YET_EN = /\b(?:pending (?!(?:[a-z]+ )?(?:pickup|collection))|upon (?!present|show|produc)|after (?=customs|clearance|payment|paying|inspection|\d))|\b(?:not|no longer|unable|cannot|can't|couldn't|will|shall|if|once|when|expected|scheduled|arranged|en route|in transit|on (?:its|the) way|heading|out for|fail(?:ed|ure|s)?|refused|return(?:ed|ing|s)?|sorting|distribution|transfer|hub|expired|unclaimed|overdue|to be (?:delivered|placed|sent))\b/i;
/** 和 STUCK_ZH 一样，整条都看 */
const STUCK_EN = /\b(?:dut(?:y|ies)|tax(?:es)?|unpaid|payment|documents|paperwork|declaration|formalit(?:y|ies)|detained|seized|confiscated|quarantine|inspection|airport|cargo|bonded|warehouse|terminal|exchange office|office of exchange|lost|damaged|compensation|refused|rejected|re ?deliver(?:y|ed)|removed)\b/i;
const RECIPIENT = "(?:recipient|addressee|consignee|customer|receiver|you)";
/** 等着来取的是快递员、清关行、航空公司，不是收件人。by 后面是日子的不算 */
const BY_OTHERS = new RegExp(`\\bby (?:the |a |an |our |local )?(?!(?:the|an?|our|local)\\b|${RECIPIENT}|(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec|today|tomorrow|end)[a-z]*\\b)[a-z]`, "i");
const THERE_EN = any(
  // Item arrival at collection point for pick-up
  `\\barriv(?:al|ed|es) (?:at|in|to) (?:[a-z]+ ){0,4}(?:${SPOT_EN})\\b`,
  `\\b(?:delivered|placed|put|stored|deposited|dropped off|left) (?:to|in|into|at) (?:[a-z]+ ){0,4}(?:${SPOT_EN})\\b`,
  // Ready for collection、Available for pick up at…、Held for pickup
  "\\b(?:ready|available|held|holding) (?:for|to be) (?:[a-z]+ ){0,2}(?:pickup|collection|collected|picked up)\\b",
  `\\b(?:held|holding) at (?:[a-z]+ ){1,5}for (?:${RECIPIENT} )?(?:pickup|collection)\\b`,
  // Awaiting collection by recipient。只写 Awaiting pickup 的，多半是寄件那头在等快递员
  `\\b(?:awaiting|waiting for|waiting to be) (?:${RECIPIENT} (?:pickup|collection)|(?:pickup|collection|collected|picked up) by (?:the )?${RECIPIENT})\\b`,
  // Please collect 后面跟的要是包裹，不是钱、文件：please collect it / within 3 days / your parcel / from the locker
  "\\bplease (?:pickup|pick it up|collect)(?= ?(?:$|[,.(（[])| (?:it|and|within|at|in|on|by|before|with|using|as|asap|soon|promptly|today)\\b)",
  "\\bplease (?:pickup|collect) (?:(?:your|the|this) )?(?:[a-z]+ )?(?:parcel|package|item|shipment|order|mail|goods)\\b",
  `\\bplease (?:pickup|collect) from (?:[a-z]+ ){0,4}(?:${SPOT_EN}|post office|store|shop|station|branch|counter)\\b`,
);

/** 这句话说东西已经到了自提点，等收件人去拿。只看字，不管在哪个国家。 */
export function atPickupPoint(text: string | null | undefined): boolean {
  // 轨迹没有这么长的；再长不看，免得慢
  const t = foldHan(String(text || "").slice(0, 400)).replace(/[-–—_]/g, " ").replace(/\bpick up\b/gi, "pickup").replace(/\s+/g, " ").trim();
  const sure = t.replace(ASIDE_ZH, "");
  // 清关和状态灯用同一份判断：写着还在清关、等证件的，就不是在等收件人来拿
  if (!sure || STUCK_ZH.test(sure) || STUCK_EN.test(sure) || inCustoms(sure)) return false;
  // 一句一句看：前一句写「派送中」不碍事
  return sure.split(/[。；;!！]|(?<=[a-z]{2})\. /i).some((s) => atSpotZh(s) || atSpotEn(s));
}

const atSpotZh = (s: string) => THERE_ZH.test(s) && !NOT_YET_ZH.test(s) && (SPOT.test(s) || !PORT_ZH.test(s));
const atSpotEn = (s: string) => THERE_EN.test(s) && !NOT_YET_EN.test(s) && !BY_OTHERS.test(s);

/** 只有国内才有的自提点 */
const ONLY_HOME = /驿站|丰巢|兔喜|速递易|快递超市/;
/** 地名认不出，但写了国家代码：（YIWU, CN） */
const CODE_CN = /[\s,，（(](?:CN|CHN)[）)]?$/;
/** 摘要最后括号里的，是这条轨迹发生的地方 */
const WHERE = /[（(]([^（）()]{2,60})[）)]$/;
/** 出口那头写的地方不算：东西已经往国外走了 */
const LEAVING = /出口|离境|出境|\b(?:export|outward|outbound)\b/i;

/** 按这几条轨迹（新的在前），东西现在是不是在国内：最近一条认得出地方的说了算；认不出 false。 */
export function trackInChina(newestFirst: readonly string[]): boolean {
  for (const text of newestFirst) {
    // 「Delivered to parcel locker（HANGZHOU）」的 to 不是要去别处，看括号里的
    const place = eventPlace(text) ?? (atPickupPoint(text) ? eventPlace(WHERE.exec(text.trim())?.[1]) : null);
    if (place) return place.country === "CN" && !LEAVING.test(text);
    if (ONLY_HOME.test(foldHan(text)) || CODE_CN.test(text.trim())) return true;
  }
  return false;
}

/**
 * 现在这个单号的轨迹（新的在前）是不是说到了国内自提点。
 * 是的话，返回连着说在自提点的一共几条（后面的「提醒取件」也算进来）；不是返回 0。
 */
export function pickupLines(newestFirst: readonly string[]): number {
  const other = newestFirst.findIndex((t) => !atPickupPoint(t));
  const count = other < 0 ? newestFirst.length : other;
  return count && trackInChina(newestFirst) ? count : 0;
}
