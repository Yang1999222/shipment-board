/**
 * 包裹状态灯（R1.10，docs/REQUIREMENTS_ARCHITECTURE_v3.md §2.2.1）。
 *
 * 一个包裹走到哪一步、停没停更、亮什么灯，全看板只在这里判断：首页五列、清单、我的转运、
 * 物流动态检测、运单详情、库存、地图、待办、AI 都用它，不各写一套。
 * 只看包裹自己的：阶段、当前单号、最新那条轨迹。不看商品名，也不看订单的状态和最新动态。
 */

import { foldHan } from "./hanFold.ts";

/** 超过这么久没有新轨迹，也没换过单号，就是停更。 */
export const STALE_AFTER_MS = 48 * 3_600_000;
/** 比现在晚这么多以上的轨迹（承运商时区写错了）不算最新。 */
export const FUTURE_GRACE_MS = 3_600_000;

export type PackagePhase =
  | "awaiting_inbound"
  | "at_warehouse"
  | "intl_transit"
  | "customs"
  | "domestic"
  | "awaiting_pickup"
  | "delivered"
  | "cancelled";

export const PHASE_LABEL: Record<PackagePhase, string> = {
  awaiting_inbound: "待入仓",
  at_warehouse: "已入仓",
  intl_transit: "国际运输",
  customs: "清关中",
  domestic: "国内派送",
  awaiting_pickup: "待取件",
  delivered: "已签收",
  cancelled: "已取消",
};

/** none = 空心圈：没有状态可看 */
export type LightColor = "gray" | "blue" | "purple" | "yellow" | "red" | "green" | "none";

export type LightPackage = {
  /** packages.stage */
  stage: string | null | undefined;
  trackingNo: string | null | undefined;
  /** 包裹自己最新那条轨迹的字 */
  latest: string | null | undefined;
  /** 最后一条轨迹的时间 */
  lastEventAt: string | null | undefined;
  /** 换上当前单号的时间（合箱发出、填后续单号）；一直是第一个单号的、新单号已经查到轨迹的没有 */
  trackingSince?: string | null;
};

const CUSTOMS = /清关|通关|报关|海关|口岸|查验|放行|进口|customs|clearance|\bimport(?!an)|zoll(?!stra(?:ß|ss)e)|通関|税関|輸入許可/i;
const CUSTOMS_WORD = /清关|通关|报关|海关|查验|customs|clearance|zoll|通関|税関|輸入許可/i;
/** 出口那头的口岸：还没到清关 */
const ORIGIN_PORT = /(离开|驶离|始发|出口|起运).{0,6}口岸/;

const any = (flags: string, ...parts: string[]) => new RegExp(parts.join("|"), flags);

/**
 * 判断前先去掉的：出口那头的清关（货还没出发国，不用用户管，算国际运输）和机场安检。
 * 中文后面多去几个字，遇到「进、到、目的」就停，免得把后半句的进口清关也去掉。
 */
const ELSEWHERE = any(
  "gi",
  "(?:海关|报关)?(?:(?<!进)出口|(?:始发|起运|启运|发件|寄件|发货)[国地]|始发|起运|启运)[^，。；,;进到目]{0,4}(?:清关|报关|通关|海关|口岸|查验|检查|放行|申报)[^，。；,; 进到抵目]{0,6}",
  "安检[^，。；,;]{0,4}放行",
  "\\b(?:export|origin(?: country)?)[ -](?:customs(?: clearance)?|clearance)(?: (?:is|has|been|was|started|completed?|cleared|released|finished)\\b){0,3}",
  // Clearance delay - Export、Returned from customs (export)
  "\\b(?:customs(?: clearance)?|clearance)(?: delay(?:ed)?)?[ -]{1,3}\\(?(?:for |at )?(?:the )?(?:export|origin)\\b",
  "(?:zollabfertigung|verzollung) (?:im|in der|für die|für den|zur|zum) (?:ausfuhr|export|ursprung)\\S*",
  "export-?(?:zoll|verzoll)\\S*",
  "ausfuhr\\S*",
  "輸出[^。、 ]{0,6}(?:通関|税関)",
);

/**
 * 判断前先去掉的：收件人自己看货的「查验」，像「签收前请当面查验」「支持开箱查验」。说得清是收件人在看才去掉。
 * 同一小句里提到海关、口岸的，叫人去配合、去办的，光写「开箱查验」「现场查验」的，照旧算清关。
 */
const AT_CUSTOMS = "海关|[清通报]关|口岸|进口|监管|关员";
const OWN = (n: number) =>
  `(?:(?!${AT_CUSTOMS}|[等待被]|放行|方可|才|[派配]送(?!员)|配合|协助|前往|安排|预约|申请|携带|提[供交]|(?<!收)到(?!货|手|门|店|驿站))[^，。；,;]){0,${n}}`;
const TAKING = "签收|收货|取件(?!码)|取货|领取|自提|验收";
const OWN_CHECK = new RegExp(
  `(?<!(?:${AT_CUSTOMS})[^，。；,;]{0,12})(?:${[
    // 请当面查验、当着快递员的面开箱查验
    `当(?:着[^，。；,;]{0,8})?面${OWN(6)}查验`,
    // 签收前请查验、取件时请仔细查验；已签收，请及时查验、派送中，请查验
    `(?:${TAKING})${OWN(8)}查验`,
    `(?:${TAKING}|送达|妥投|[派配]送|派件)${OWN(6)}[，,] ?请${OWN(6)}查验`,
    // 请查验后签收、请查验，确认无误后签收；没写「请」的只认签收、收货：「需查验后领取」是海关的说法
    `请${OWN(8)}查验${OWN(8)}(?:[，,]${OWN(8)})?(?:${TAKING})`,
    `(?<![等待被])查验${OWN(6)}(?:签收|收货)`,
    // 请现场查验、支持开箱查验、客户开箱查验后拒收
    `(?:请|支持|允许|可以?(?!能)|(?:收件人|客户|顾客|用户|买家|本人|您)(?!的))${OWN(8)}(?:开箱|拆[箱包封]|开包|现场|当场)${OWN(4)}查验`,
    `请${OWN(6)}查验${OWN(6)}(?:包装|外观|完好)`,
  ].join("|")})(?!中)`,
  "g",
);

/**
 * 清关这一关「过了」和「还没过」的说法，中、英、德、日各一份。
 * DONE 是过了；前面有 WAIT 那些词（等待放行、not released），或者后面跟着「…后将」「once…」「待ち」，就是还没过。
 * 中间隔几个字都有上限，字再长也不慢。
 */
const PAPERS = "资料|材料|文件|信息|申报";
const WAIT = {
  zh: "未|没|尚|不予|不能|不可|不得|不准|暂不|无法|拒绝|待|等候|(?<![无不])[需须]|才[能会可]|[方即]可|预计|预期|尽快|申请|一旦|如(?!期)|正在|即?将",
  en: "\\bnot\\b|n['’]t\\b|\\bcannot\\b|\\bunable\\b|\\bnever\\b|\\bfailed\\b|\\b(?:once|when|until|before|if|will|must|should|expected|pending|waiting|being)\\b|\\bawait\\w{0,3}\\b|\\bto be\\b",
  de: "\\b(?:nicht|wartet|warten|sobald|wird|werden|muss|kann|bevor)\\b",
};
const DONE = {
  zh: [
    "放行(?!中)",
    `[清通]关(?:(?!${WAIT.zh}|${PAPERS})[^，。；,;]){0,6}(?:完成|成功|完毕|完结|结束|通过|办结)`,
    `完成[^，。；,;]{0,6}[清通]关(?!${PAPERS})`,
    `已经?(?:进口)?[清通]关(?!${PAPERS})`,
    "(?:查验|检查)已?通过",
    "通过了?(?:进口)?(?:海关)?(?:查验|检查|清关)",
    "(?:离开|驶离)[^，。；,;]{0,4}海关",
  ].join("|"),
  en: [
    "\\b(?:released(?! to customs)|cleared)\\b",
    // FedEx：International shipment release - Import
    "\\b(?:shipment|customs|import) release\\b",
    "\\brelease (?:by|from) (?:the )?(?:import )?customs\\b",
    // 邮政：海关看完，交回邮局了（和「税関から受領」一样）
    "\\breturned from (?:the )?(?:import )?customs\\b",
    `\\bclearance\\b(?:(?!${WAIT.en})[^.,;]){0,20}\\b(?:completed?|finished|success(?:ful(?:ly)?)?)\\b`,
    "\\b(?:completed|finished|passed) (?:the )?(?:import )?(?:customs )?clearance\\b",
    "\\b(?:left|departed|exited|passed|out of) (?:from |through |the )?(?:import )?customs\\b",
  ].join("|"),
  de: [
    "(?<!un)verzollt",
    "freigegeben",
    "freigabe (?:ist |wurde )?(?:erteilt|erfolgt|erhalten)",
    `(?:verzollung|zollabfertigung)(?:(?!${WAIT.de})[^.,;]){0,20}(?:abgeschlossen|beendet|erfolgreich|ist erfolgt)`,
    "\\bzoll verlassen",
  ].join("|"),
  ja: "通関(?:(?!未)[^。、 ]){0,8}(?:完了|許可|終了|終え|済)|輸入許可|税関から受領|税関(?:検査)?を?通過",
};
const CUSTOMS_DONE = any("i", DONE.zh, DONE.en, DONE.de, DONE.ja);
const CUSTOMS_WAIT = any(
  "i",
  `(?:${WAIT.zh})[^，。；,;已]{0,10}(?:${DONE.zh})`,
  // 「清关完成后将安排派送」是还没完成；「放行后已交快递」是过了
  `(?:${DONE.zh})[之以]?后(?!续)(?![^。；;]{0,12}已)`,
  `(?:${WAIT.en})[^.,;]{0,40}(?:${DONE.en})`,
  `(?:${DONE.en}) (?:is |was |has been )?(?:once|when|if|upon|until|pending|scheduled|expected|requested|required|delayed|not)\\b`,
  `(?:${WAIT.de})[^.,;]{0,40}(?:${DONE.de})`,
  `(?:${DONE.ja})(?:[^。、 ]{0,6}(?:待|ませ|ない|次第|申請|必要)|予定|見込|前|中)`,
);

/** 国外的地名：在那边揽收、派送不算国内派送 */
const ABROAD =
  "海外|境外|国外|日本|东京|東京|成田|羽田|大阪|关西|千叶|埼玉|横滨|名古屋|福冈|神户|札幌|冲绳|(?<![南北])京都|韩国|首尔|仁川|釜山|美国|纽约|新泽西|洛杉矶|旧金山|西雅图|芝加哥|特拉华|俄勒冈|加州|德国|法兰克福|柏林|汉堡|慕尼黑|科隆|莱比锡|英国|伦敦|曼彻斯特|伯明翰";
const DOMESTIC = /派送|揽收|营业点|网点|顺丰|中通|圆通|韵达|申通|极兔|京东快递/;
/** 同一句里紧接着的几个字；「国际运输中，预计派送」这种不算紧接着 */
const NEAR = "[^，。；,;预等待后将 ]{0,12}";
/** 还在国际段。「上海浦东营业点」「顺丰国际快件正在派送」是国内的 */
const INTL = any(
  "",
  "航班|离港|中转机场|货站|安检放行|JFK|仁川|特拉华",
  `浦东(?!${NEAR}(?:派送|揽收|营业点|网点))`,
  `国际(?!${NEAR}(?:派送|营业点|网点))`,
  `(?:${ABROAD})(?:[^】，。；,;]{0,10}】[^，。；,;]{0,16}|[^，。；,;的发到达往至转]{0,8})(?:派送|揽收|营业点|网点)`,
);

/** 没有这些字的不用细看；库里先粗筛也用它，两边的写法都认 */
export const PAPERS_HINT = "身份|[证證]件|[资資]料|材料|文件|信息|資訊|information|document|paperwork|details|identi|passport|(^|[^a-z])id([^a-z]|$)";
const MAY_SAY_PAPERS = new RegExp(PAPERS_HINT, "i");
const PAPER = "身份证|证件|身份(?:信息|资料|证明|文件)|(?:补充|清关|报关|通关|相关|所需)(?:的)?(?:资料|信息|材料|文件)";
const PAPER_EN =
  "(?:(?:additional|further|missing|supporting) (?:\\w{1,20} )?(?:information|documents?|documentation|paperwork|details)|(?:customs|clearance|import) (?:documents?|documentation|paperwork)|(?:identity|identification|ID) (?:information|documents?|number|card|proof|verification|copy)|proof of identity|passport|(?:consignee|recipient|receiver|importer|customer)(?:['’]s)? (?:ID|identity|identification|documents?))";
const PAPERS_WAIT = any(
  "i",
  `(?:等待|等候|待|(?<![无不])[需须]要?|请|尚未|未|还没|缺少?)[^，。；,;已]{0,14}(?:提供|上传|提交|补充|补交|补齐|完善)[^，。；,;]{0,14}(?:${PAPER})`,
  `(?:${PAPER})[^，。；,;已]{0,10}(?:待(?!清关|放行|海关)|尚未|未|缺失|缺少|不全|不齐|不符|有误|不通过|不清晰|过期)`,
  `\\b${PAPER_EN}\\b[^.;]{0,30}\\b(?:required|needed|requested|missing|pending|incomplete|not (?:yet )?(?:been )?(?:received|provided|submitted))\\b`,
  `\\b(?:awaiting|waiting (?:for|on)|requires?|needs?|missing|requesting)\\b[^.;]{0,40}\\b${PAPER_EN}\\b`,
);
const PAPERS_DONE = any(
  "i",
  `已经?(?:成功)?(?:上传|提交|提供|补充|补交|补齐|收到|验证|核实|审核)[^，。；,;]{0,14}(?:${PAPER}|收[货件]人信息)`,
  `(?:${PAPER}|收[货件]人信息)[^，。；,;未不待]{0,8}(?:已经?(?:成功)?(?:上传|提交|提供|补交|补齐|收到|验证|核实|审核|通过)|(?:上传|提交|验证|核实|审核)(?:成功|通过|完成))`,
  `\\b${PAPER_EN}\\b[^.;]{0,20}\\b(?:received|provided|uploaded|submitted|verified|accepted|approved|completed)\\b`,
  "\\b(?:identity|ID) (?:has been |was |is )?(?:successfully )?verified\\b",
  `\\b(?:received|verified|uploaded|submitted)\\b[^.;]{0,20}\\b${PAPER_EN}\\b`,
);
/** 要寄件人补的、只是「可能要」的，不用收件人管 */
const PAPERS_OTHER = /[寄发]件人|[寄发]货人|卖家|商家|\bshipper\b|\bsender\b|如需|可能|\b(?:may|might|if)\b|\bno (?:additional|further)\b|\bnot (?:required|needed)\b/i;

/** 这句话说收件人的证件、补充资料：wait 还在等，done 交了或者验过了，null 没提。 */
export function papersState(text: string | null | undefined): "wait" | "done" | null {
  const raw = String(text || "");
  if (!MAY_SAY_PAPERS.test(raw)) return null;
  const t = foldHan(raw).replace(/\s+/g, " ");
  if (PAPERS_OTHER.test(t)) return null;
  return PAPERS_WAIT.test(t) ? "wait" : PAPERS_DONE.test(t) ? "done" : null;
}

/** 和 PAPERS_HINT 一样，库里先粗筛也用它 */
export const OWES_HINT = "申[报報]|[税稅]|dut(y|ies)|tax|(^|[^a-z])(vat|gst)([^a-z]|$)|declaration";
const MAY_OWE = new RegExp(OWES_HINT, "i");
const ASKED = "(?<![无不毋免])[需须]要?|要求|请(?!勿)|待|未|等候|通知|重新";
const BIT = (n: number) => `[^，。；,;已]{0,${n}}`;
const TAX = "(?<![免包含退完])税(?![务局关関])";
const TAX_EN = "(?:dut(?:y|ies)|tax(?:es)?|VAT|GST)";
const PAID_NOT_YET = "not (?:yet )?(?:been )?(?:paid|received|submitted)";
// 请补缴税款、待缴税、税费未付、请完税；税单已生成，请尽快缴纳
const TAX_DUE = [
  `(?:${ASKED})${BIT(10)}[补缴交付]${BIT(6)}${TAX}`,
  `(?:${ASKED})${BIT(6)}完税`,
  `${TAX}${BIT(6)}(?:${ASKED})${BIT(6)}[补缴交付]`,
  `(?:税单(?!已[缴交付])[^。；;]{0,16}|${TAX}[^。；;已]{0,16})(?:${ASKED}|尽快|及时)${BIT(6)}[缴付]`,
];
// until duties are paid
const TAX_PAID_FIRST = `\\b(?:until|once|after|when)\\b[^.,;]{0,20}\\b${TAX_EN}\\b[^.,;]{0,12}\\bpaid\\b`;
const OWES = any(
  "i",
  // 邮件需申报、请前往办理申报、未申报；申报有误
  `(?:${ASKED})${BIT(10)}(?<!如实)申报(?!已)`,
  `申报${BIT(6)}(?:有误|不符|异常|失败|退回|驳回|[不未]通过|不合格|不全|缺)`,
  ...TAX_DUE,
  // Awaiting payment of duties、Duties and taxes due、until duties are paid
  `\\b(?:await\\w{0,3}|waiting (?:for|on)|pending|requires?|needs?|unpaid|outstanding|overdue|please pay|to pay|must pay)\\b[^.,;]{0,30}\\b${TAX_EN}\\b(?! (?:ha(?:ve|s) been |are |were |is |was )?(?:already )?paid\\b)`,
  `\\b${TAX_EN}\\b(?:(?! paid\\b)[^.,;]){0,30}\\b(?:pending|required|needed|unpaid|outstanding|overdue|payable|due(?! to)|${PAID_NOT_YET}|(?:must|to) be paid)\\b`,
  TAX_PAID_FIRST,
  // Waiting for the recipient to submit declaration materials
  "\\b(?:await\\w{0,3}|waiting for|requires?|needs?|missing|pending)\\b[^.,;]{0,40}\\bdeclaration\\b",
  `\\bdeclaration\\b[^.,;]{0,30}\\b(?:required|needed|pending|missing|incomplete|${PAID_NOT_YET})\\b`,
);
const OWES_NOT = any(
  "i",
  "正在[派配投]|[派配投][送递]中|派件中|[派配]送[员时]|派件员|快递员|上门|到付|签收时|已(?:签收|妥投|投递|送达)|妥投",
  "仓库|海外仓|转运仓|[入到]仓|入库|未申报货件|认领|预报|集运|\\bwarehouse\\b",
  "\\bout for delivery\\b|\\b(?:up)?on delivery\\b|(?<!\\b(?:be|not) )\\bdelivered\\b|\\bno (?:dut|tax|VAT|GST|declaration)|\\bincluded\\b|\\b(?:duty|tax)[- ]free\\b|\\b(?:heavy|off|on)[- ]duty\\b",
);
/** 「逾期将退回寄件人」是在催，不是寄件人的事 */
const RETURN_LATER = /(?:逾期|否则|将|会)[^，。；;]{0,6}退[回还运](?:给|至|到)?(?:[寄发][件货]人|卖家|商家)|\bwill be returned to (?:the )?(?:sender|shipper)\b/gi;
const plain = (raw: string) => foldHan(raw).replace(/\s+/g, " ").replace(ELSEWHERE, " ");
/**
 * 要先去申报、补税，还没办的：和等证件一样卡在清关这一关，哪怕没写「清关」两个字。没说谁去办的（「申报有误」「税费未付」）也算。
 * 办过的、不用办的不算；上门收、签收以后才来收的不算，那时候东西已经过了清关。
 * 转运仓叫人填申报的（「未申报货件通知」）也不算：信归到单上，标题会当成包裹的最新一条，那时候货还没出仓。
 */
export const owes = (text: string | null | undefined): boolean => {
  const raw = String(text || "");
  if (!MAY_OWE.test(raw)) return false;
  const t = plain(raw);
  return OWES.test(t) && !OWES_NOT.test(t) && !PAPERS_OTHER.test(t.replace(RETURN_LATER, " "));
};

/** 轨迹里要收件人办的：docs 交证件、资料，declare 去申报，tax 去缴税 */
export type TrackNeed = "docs" | "declare" | "tax";
const YOU = "(?<![为替帮代给])(?:收[件货][人方]|买家|顾客|客户|用户|本人|[您你](?!的))";
const YOU_EN = "(?:recipient|consignee|receiver|addressee|customer|importer|buyer|you)";
/** 「请联系客服」「请等待」不是叫人去缴、去申报；「请准备」是派送时再付 */
const PLEASE = `请(?!勿|${BIT(10)}(?:联系|咨询|查看|等|准备))`;
const PAY = "(?:缴|支付|付[清款费]|补交|交[清税])";
const FORMS = "的?(?:资料|材料|信息|文件|表)";
const DECLARING = `(?<!如实)申报(?!已|单|要素|${FORMS}|[^，。；;]{0,6}(?:有误|不符|异常|失败|退回|驳回|[不未]通过|不合格|不全|缺))`;
/** 请补缴税款；税单已生成，请尽快缴纳；等待收件人缴税；税款需由收件人缴纳 */
const PAY_IT = any(
  "i",
  `${PLEASE}${BIT(16)}(?:[补缴交付]${BIT(6)}${TAX}|完税)`,
  `${TAX}[^。；;]{0,20}${PLEASE}${BIT(14)}(?:${PAY}|办理|处理)`,
  `${YOU}${BIT(12)}(?:[补缴交付]${BIT(6)}${TAX}|完税)`,
  `${TAX}[^。；;]{0,20}${YOU}${BIT(8)}${PAY}`,
  `${YOU}${BIT(10)}${TAX}${BIT(8)}(?:${PAY}|付)`,
  `\\b(?:please|kindly)\\b[^.;]{0,40}\\bpay(?:ment)?\\b[^.;]{0,40}\\b${TAX_EN}\\b`,
  `\\b${TAX_EN}\\b[^;]{0,60}\\b(?:please|kindly)\\b[^.;]{0,30}\\bpay(?:ment)?\\b`,
  `\\b${YOU_EN}\\b[^.;]{0,40}\\bpay(?:ment)?\\b[^.;]{0,40}\\b${TAX_EN}\\b`,
  `\\b${YOU_EN}\\b[^.;]{0,40}\\b${TAX_EN}\\b[^.;]{0,20}\\bpay(?:ment)?\\b`,
  `\\b${TAX_EN}\\b[^.;]{0,50}\\b(?:by|from) (?:the )?${YOU_EN}\\b`,
);
/** 只写着税还没缴、没说谁去缴的：用户说都是自己去缴（v3.17.1）。英文要写明是付款，「Pending tax assessment」还在算，不是叫人付 */
const UNPAID = any(
  "i",
  ...TAX_DUE,
  TAX_PAID_FIRST,
  `\\b(?:unpaid|outstanding|overdue|(?:to|must) pay)\\b[^.,;]{0,30}\\b${TAX_EN}\\b`,
  `\\b(?:await\\w{0,3}|waiting (?:for|on)|pending|requires?|needs?)\\b[^.,;]{0,30}\\bpayment\\b[^.,;]{0,30}\\b${TAX_EN}\\b`,
  `\\b(?:await\\w{0,3}|waiting (?:for|on)|pending|requires?|needs?)\\b[^.,;]{0,30}\\b${TAX_EN}\\b[^.,;]{0,15}\\bpayment\\b`,
  `\\b${TAX_EN}\\b[^.,;]{0,12}\\bpayment\\b[^.,;]{0,20}\\b(?:required|needed|pending|due)\\b`,
  `\\b${TAX_EN}\\b[^.,;]{0,30}\\b(?:unpaid|outstanding|overdue|payable|due(?! to)|${PAID_NOT_YET}|(?:must|to) be paid)\\b`,
);
/** 写明别人缴的（寄件人、卖家的在 PAPERS_OTHER）、「若需缴税」还说不准的、已经退走或放行的 */
const NOT_MINE = any(
  "i",
  "代[^，。；;]{0,6}[缴付]|垫[付缴]|[为替帮](?:[您你]|客户|买家|收[件货][人方])[^，。；;]{0,6}[补缴付交]",
  "[如若]果?[需须有]|是否",
  "(?<!联系|咨询|向)(?:平台|承运[商人]|(?:快递|物流|货代|转运)(?:公司|商)|我司|报关行|清关行)[^，。；;]{0,8}[补缴付交]",
  "(?<!(?:将|会|逾期|否则|可能)[^，。；;]{0,4})(?:退回(?:给|至|到)?(?:寄|发|原|卖|商|始)|退运|销毁)",
  "\\b(?:by|from) (?:the )?(?:seller|merchant|broker|carrier|courier|platform|fedex|dhl|ups)\\b|\\b(?:seller|merchant|broker|carrier|courier|platform) (?:to|will|must) pay\\b|\\bbehalf\\b|\\bbilled to\\b",
  "(?<!\\b(?:be|not) )\\breleased\\b",
);
/** 「请提交税号」「需提供完税证明」要的是号码、单据，不是钱 */
const TAX_PAPER = /税号|完税(?:证明|凭证|单)|\b(?:tax|VAT|GST) (?:id|number|identification|code|invoice)\b/gi;
/** 请前往办理申报；邮件需申报，请前往办理；收件人尚未申报 */
const DECLARE_IT = any("", `${PLEASE}${BIT(16)}${DECLARING}`, `申报[^。；;]{0,12}${PLEASE}${BIT(10)}(?:办理|补办)`, `${YOU}${BIT(12)}${DECLARING}`);
/** 换个说法，也是去申报：请收件人前往海关办理通关手续、等待收件人报关。「客户指定报关行报关」「您包裹正在报关」不是 */
const GO = `(?:${YOU}|尚?未|还没|[需须]要?|应|尽快|及时|自行|亲自|前往|前来|[到去来]|海关|现场|补?办理?|完成|进行|进口)`;
const CLEAR_IT = any("", `(?:${PLEASE}|${YOU})${GO}{0,8}(?:报关(?![单行员中]|${FORMS})|(?:清关|通关|验关|海关)的?(?:相关)?手续)`);
/** 要交申报资料的，和来信一样算交资料：等收件人提交申报材料 */
const DECLARE_FORMS = any(
  "i",
  `(?:${PLEASE}|${YOU})${BIT(16)}申报${FORMS}`,
  `\\b(?:please|kindly|${YOU_EN})\\b[^.;]{0,40}\\bdeclaration\\b`,
  `\\bdeclaration\\b[^.;]{0,40}\\b(?:by|from) (?:the )?${YOU_EN}\\b`,
);
const NO_NEED = "(?:[无不][需须用]|免)[^，。；,;]{0,4}";
const PAID = any(
  "i",
  `已[^，。；,;未]{0,8}(?:[补缴交付][^，。；,;未]{0,6}税|完税)`,
  `税[^，。；,;未待]{0,6}(?:已[^，。；,;未]{0,4}(?:[缴交付]|结清)|(?:缴纳|支付|缴费|付款)(?:成功|完成|完毕))`,
  `(?:缴税|补税|缴费|缴款|付款|支付)已?(?:成功|完成|完毕)`,
  `${NO_NEED}(?:[补缴交付][^，。；,;]{0,4})?税`,
  `\\b${TAX_EN}\\b[^.;]{0,30}\\b(?:paid|settled|collected)\\b|\\bpaid\\b[^.;]{0,20}\\b${TAX_EN}\\b`,
  "\\bpayment\\b[^.;]{0,30}\\b(?:received|confirmed|completed?|successful|accepted|processed)\\b",
);
const DECLARED = any(
  "i",
  `已[^，。；,;未]{0,8}申报(?![^，。；;]{0,6}(?:有误|不符|异常|失败|退回|驳回|[不未]通过|不合格|不全|缺))`,
  "申报[^，。；,;未不]{0,6}(?:已(?:完成|通过|提交|受理|接受)|成功|完成|通过|受理)",
  `${NO_NEED}申报`,
  "\\bdeclaration\\b[^.;]{0,30}\\b(?:received|submitted|accepted|completed?|approved|registered|lodged)\\b",
);
const NOT_DONE_EN = /\b(?:not|await\w*|waiting|pending|until|once|if|when|unpaid|to be|required|needed|due)\b/i;

/**
 * 这句话里，wait：要收件人办的；done：已经办好、不用再办的。首页「要你办的」和运单详情的下一步照它写。
 * 税没说谁去缴的，算收件人自己去缴；「申报有误」这种没说谁去办的申报，只亮黄灯。
 */
export function trackNeeds(text: string | null | undefined): { wait: TrackNeed[]; done: TrackNeed[] } {
  const raw = String(text || "");
  const [papers, owing, t] = [papersState(raw), owes(raw), plain(raw)];
  const wait = new Set<TrackNeed>();
  const done = new Set<TrackNeed>();
  if (papers === "wait" || (owing && DECLARE_FORMS.test(t))) wait.add("docs");
  else if (owing ? DECLARE_IT.test(t) : CLEAR_IT.test(t) && inCustoms(raw) && !OWES_NOT.test(t) && !PAPERS_OTHER.test(t)) wait.add("declare");
  const bill = t.replace(TAX_PAPER, " ");
  if (owing && (PAY_IT.test(bill) || (UNPAID.test(bill) && !NOT_MINE.test(t)))) wait.add("tax");
  const over = !owing && papers !== "wait" && !NOT_DONE_EN.test(t);
  if (over && PAID.test(t)) done.add("tax");
  if (papers === "done" || (over && DECLARED.test(t))) done.add("docs").add("declare");
  // 到了缴税这一步，申报已经过了
  if (wait.has("tax") || done.has("tax")) done.add("declare");
  return { wait: [...wait], done: [...done].filter((k) => !wait.has(k)) };
}

/**
 * 这句话说清关到了哪：in 正在清关，done 已经过了，null 没提清关（出口那头的也是）。
 * 灯、详情的清关时间、地图、送达估算都用它。拿不准的算还在清关：黄灯只是提醒，漏掉更糟。
 * begun：前面的轨迹已经提过清关。那以后只写「Released」「Cleared」的也算过了。
 */
export function customsState(text: string | null | undefined, begun = false): "in" | "done" | null {
  const raw = String(text || "");
  // 等收件人交证件、去申报、去补税，就是卡在清关这一关，哪怕没写「清关」两个字
  if (papersState(raw) === "wait" || owes(raw)) return "in";
  if (!begun && !CUSTOMS.test(raw)) return null;
  const t = raw.replace(/\s+/g, " ").replace(ELSEWHERE, " ").replace(OWN_CHECK, " ");
  const said = CUSTOMS.test(t);
  if ((said || begun) && CUSTOMS_DONE.test(t) && !CUSTOMS_WAIT.test(t)) return "done";
  return said && (CUSTOMS_WORD.test(t) || !ORIGIN_PORT.test(t)) ? "in" : null;
}

/** 这条轨迹说的是正在清关（已经放行的不算）。 */
export const inCustoms = (text: string | null | undefined): boolean => customsState(text) === "in";

/** 包裹走到哪一步。先看记下的阶段，在路上的再看最新那条轨迹。 */
export function packagePhase(p: Pick<LightPackage, "stage" | "latest">): PackagePhase {
  const stage = p.stage || "";
  if (stage === "delivered" || stage === "cancelled" || stage === "at_warehouse" || stage === "awaiting_pickup") return stage;
  const text = String(p.latest || "");
  if (stage === "customs" || inCustoms(text)) return "customs";
  if (DOMESTIC.test(text) && !INTL.test(text)) return "domestic";
  if (stage === "pending_ship" && !INTL.test(text)) return "awaiting_inbound";
  return "intl_transit";
}

const time = (iso: string | null | undefined): number | null => {
  const t = Date.parse(iso || "");
  return Number.isFinite(t) && t > 0 ? t : null;
};

/** 停更从哪一刻算起：最后一条轨迹和换上当前单号，取晚的。没单号的没有；没轨迹、也没换过单号的没有。 */
export function quietSince(p: Omit<LightPackage, "latest">, nowMs: number): number | null {
  if (!String(p.trackingNo || "").trim()) return null;
  const at = time(p.lastEventAt);
  const since = Math.max(at != null && at <= nowMs + FUTURE_GRACE_MS ? at : 0, time(p.trackingSince) ?? 0);
  return since || null;
}

/** 停更了多少小时；没停更的 null。已入仓、已签收、已取消的不算停更。 */
export function staleHours(p: Omit<LightPackage, "latest">, nowMs: number, afterMs = STALE_AFTER_MS): number | null {
  if (p.stage === "delivered" || p.stage === "cancelled" || p.stage === "at_warehouse") return null;
  const since = quietSince(p, nowMs);
  return since != null && nowMs - since >= afterMs ? Math.floor((nowMs - since) / 3_600_000) : null;
}

/** 「停更 72 小时」；96 小时起写天。 */
export const staleText = (hours: number) => (hours < 96 ? `停更 ${hours} 小时` : `停更 ${Math.floor(hours / 24)} 天`);

export type PackageLight = {
  color: LightColor;
  phase: PackagePhase;
  /** 「清关中」 */
  label: string;
  /** 停更了多少小时；没停更 null */
  staleHours: number | null;
  /** 标签上的字：「清关中 · 停更 72 小时」 */
  text: string;
  /** 鼠标放上去、读屏念的：比 text 多说一句为什么是空心 */
  title: string;
};

const MOVING = new Set<PackagePhase>(["intl_transit", "customs", "domestic"]);

export function packageLight(p: LightPackage, nowMs: number): PackageLight {
  const phase = packagePhase(p);
  const label = PHASE_LABEL[phase];
  const hours = staleHours(p, nowMs);
  if (hours != null) {
    const text = `${label} · ${staleText(hours)}`;
    return { color: "red", phase, label, staleHours: hours, text, title: text };
  }
  const lit = (color: LightColor, title = label): PackageLight => ({ color, phase, label, staleHours: null, text: label, title });
  if (phase === "delivered") return lit("green");
  if (phase === "cancelled") return lit("none");
  if (phase === "at_warehouse") return lit("purple");
  if (phase === "awaiting_inbound") return lit("gray");
  if (phase === "awaiting_pickup") return lit("yellow");
  if (MOVING.has(phase) && !String(p.trackingNo || "").trim()) return lit("none", `${label}，还没填单号`);
  const at = time(p.lastEventAt);
  // 换了单号（合箱发出、填后续单号），最新那条还是上一个单号的
  if ((time(p.trackingSince) ?? 0) > (at ?? 0)) return lit("none", `${label}，新单号还没查到物流`);
  if (at == null) return lit("none", `${label}，还没查到物流`);
  return lit(phase === "customs" ? "yellow" : "blue");
}

/** 还没有包裹的单：等着发货。 */
export const NO_PACKAGE_LIGHT: PackageLight = {
  color: "gray",
  phase: "awaiting_inbound",
  label: PHASE_LABEL.awaiting_inbound,
  staleHours: null,
  text: PHASE_LABEL.awaiting_inbound,
  title: "还没有包裹",
};

/** 一行里有几个包裹：按最急的亮。 */
const URGENCY: LightColor[] = ["red", "yellow", "blue", "gray", "none", "purple", "green"];

export function combineLights(lights: readonly PackageLight[]): PackageLight {
  const live = lights.filter((l) => l.phase !== "cancelled");
  if (!live.length) return lights[0] ?? NO_PACKAGE_LIGHT;
  // 同色的取停更最久的
  const worst = live.reduce((a, b) => {
    const d = URGENCY.indexOf(b.color) - URGENCY.indexOf(a.color);
    return d < 0 || (d === 0 && (b.staleHours ?? 0) > (a.staleHours ?? 0)) ? b : a;
  });
  if (live.length === 1) return worst;
  const count = (phase: PackagePhase) => live.filter((l) => l.phase === phase).length;
  const done = count("delivered");
  const inWarehouse = count("at_warehouse");
  const more =
    done && done < live.length
      ? `${done}/${live.length} 已签收`
      : inWarehouse && inWarehouse < live.length
        ? `${inWarehouse}/${live.length} 已入仓`
        : live.some((l) => l.phase !== worst.phase)
          ? `共 ${live.length} 个包裹`
          : "";
  return more ? { ...worst, text: `${worst.text} · ${more}`, title: `${worst.title} · ${more}` } : worst;
}
