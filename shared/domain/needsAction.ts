/**
 * 要人去办事的信：转运商、快递、海关来信要清关资料或身份信息、付款凭证、税费。
 *
 * 宁可少认。先看标题，标题看不出再一句一句看正文；一句里要同时写着要什么、做什么，还要是在请人办：
 * 「如需…」「可能要…」「怎么上传」「不要发给别人」这种说明，「已收到」「已付款」「清关完成」、广告、退款都不算。
 */
import { foldHan } from "./hanFold.ts";
import { mailBody } from "./mailBody.ts";
import { carrierOfDomain, mailFrom, type MailFrom } from "./mailCompanies.ts";
import { subjectFrame } from "./mailSubject.ts";
import { calmSubject } from "./mailText.ts";
import type { TrackNeed } from "./packageLight.ts";

/** docs 清关资料、身份信息；proof 付款、购买凭证；tax 税费 */
export type NeedKind = "docs" | "proof" | "tax";
const KINDS: readonly NeedKind[] = ["docs", "proof", "tax"];
/** 首页、运单详情、核实队列都从这里取，说法一样。declare 只有轨迹里有：信里要申报资料的算 docs */
export type Errand = NeedKind | TrackNeed;
const ERRANDS: readonly Errand[] = ["docs", "proof", "declare", "tax"];
export const NEED_TEXT: Record<Errand, string> = { docs: "上传清关资料或身份信息", proof: "补付款或购买凭证", declare: "办理清关申报", tax: "补缴税费" };
export const needsText = (needs: readonly Errand[]): string => ERRANDS.filter((k) => needs.includes(k)).map((k) => NEED_TEXT[k]).join("、");

/** 固定写的一句：资料很敏感，看板里不放信里的链接，也不给去上传的按钮 */
export const NEEDS_SAFETY = "从转运商官网或 App 进去办，别直接点信里的链接";
/** 轨迹说的那几件：没有「办好了」，办没办好等轨迹说 */
export const NEEDS_BY_TRACK = "从快递官网或 App 进去办，办好以后等快递更新";

/** 首页、列表里的标题不带信里的网址，换成这几个字；没写 http 的（「xx.com/upload」）也换 */
const LINK = /(?:\bhttps?:\/\/|\bwww\.)[^\s/<>"'，。、；：！？（）()【】「」]+(?:\/[!-~]*)?|(?<![\w@.-])[\w-]{1,63}(?:\.[\w-]{1,63}){0,5}\.[a-z]{2,20}\/[!-~]*/gi;
export const hideLinks = (text: string): string => text.replace(LINK, "（网址）");

export type MailRef = { label: "转运单" | "订单" | "运单" | "编号"; no: string };
export type NeedsAction = { needs: NeedKind[]; ref: MailRef | null; from: MailFrom };

type Need = { thing: string; act: string; /** 写着「待上传」「缺」「未缴」，不用再说「请」 */ lack: string };
type Lang = {
  /** 从哪个字起后面都是「否则…」「如已提交请忽略」，去掉再看 */
  tail: RegExp;
  soft: RegExp;
  no: RegExp;
  done: RegExp;
  /** 收到了但还要再来一次，照样算 */
  again: RegExp;
  ask: RegExp;
  /** 正文里「缺」「待」这类话，还要写着是你的才算 */
  mine: RegExp;
  /** 东西和动作最多隔几个字 */
  gap: number;
  needs: Record<NeedKind, Need>;
};

const SEND_ZH = "上传|提交|递交|补交|补传|补齐|补全|补充|提供|完善|填写|回传|重传|发送|发给|发到|回复";
const LACK_ZH = "待(?:您)?(?:上传|提交|补交|补充|补全|完善|提供|补)|缺少|缺失|尚未(?:上传|提交|提供|完善|收到)|还没有?(?:上传|提交|提供|收到)|仍未(?:上传|提交|提供|收到)|未(?:上传|提交|提供|完善|收到)|不全|不齐|不完整|不清晰|不合格|不符合|有误|模糊|过期|未通过|不通过|被(?:拒|退回|驳回)";
const SEND_EN = "\\b(?:upload|re-?upload|submit|re-?submit|provide|send|supply|attach|complete|email|return|verify)\\b";
const LACK_EN = "\\b(?:missing|incomplete|rejected|invalid|unclear|unreadable|expired|awaiting|outstanding|required|needed|requested|pending)\\b|\\bnot\\s(?:yet\\s)?(?:been\\s)?(?:received|provided|submitted|uploaded|accepted|approved)\\b";
const SEND_DE = "hochladen|hochzuladen|\\bladen\\b|einreichen|einzureichen|nachreichen|nachzureichen|\\breichen\\b|übermitteln|\\bsenden\\b|\\bschicken\\b|zusenden|zukommen|vorlegen|bereitstellen|ergänzen|vervollständigen";
const LACK_DE = "\\bfehl(?:en|t|end\\w{0,2})\\b|benötig(?:t|en)|erforderlich|unvollständig|ausstehend|abgelehnt|unleserlich|ungültig|nicht\\s(?:erhalten|eingegangen)";
const SEND_JA = "提出|アップロード|送付|お送り|ご提供|返送|ご?記入|登録";
const LACK_JA = "未提出|不足|不備|不鮮明|期限切れ|確認できて(?:おり)?ませ|届いて(?:おり)?ませ|提出が必要";

/** 中文先转成简体再看 */
const ZH: Lang = {
  tail: /[,(](?:但?如|若|倘若|假如|否则|以免|避免|逾期|超时|不然|不要|请勿|切勿|勿|感谢|谢谢).*$/,
  soft: /(?<!例|诸|比)如(?!下|实|期)|若|假如|一旦|的话|届时|可能|或许|必要时|部分(?:国家|地区|包裹|商品)|抽查/,
  no: /无需|无须|不需|不用|不必|毋须|毋需|免(?:交|缴|提交|税)|勿|不要|不会|绝不|从不|如何|怎么|怎样|为什么|为何|常见问题|假冒|诈骗|冒充|包税|退税|退款|含税|包含|自提|取件|签收时|代购开抢/,
  done: /已(?:经)?(?:成功)?(?:(?:收到|收悉)(?!您?的?(?:包裹|货|快件|订单))|提交|上传|补交|补齐|审核|核实|验证|认证|缴|支付|付款|付清|代缴|通过)|已完成.{0,8}(?:上传|提交|认证|验证|缴|付)|(?:上传|提交|认证|验证|支付|付款|缴纳|缴费|审核|补缴|清关|通关)(?:已)?(?:成功|通过|完成|完毕)|(?:感谢|谢谢)您?的?(?:提交|上传|提供|付款|支付)/,
  again: /重新(?:上传|提交|提供|补)(?!的|后|了)|再次(?:上传|提交)(?!的|后|了)|仍需|还需|尚未|还没|仍未|未通过|不通过|有误|不清晰|不完整|不全|不齐|驳回/,
  ask: /请(?!注意|放心|知悉|留意|查收|确认|问)|需要?(?:您|你|收件人|贵方)|需要?(?:补|重新)|须(?!知)|麻烦|劳烦|烦劳|务必|尽快|及时|限时/,
  mine: /您|你|收件人|贵方/,
  gap: 30,
  needs: {
    docs: {
      thing: "(?:清关|报关|通关|申报|海关)(?:所需|需要|用)?的?.{0,4}(?:资料|文件|材料|信息|单证|证明)|身份证|身份(?:证明|信息|资料|文件|验证)|(?:有效|个人|收件人)证件|证件(?:照|资料|信息|号)|实名(?:认证|登记|验证|信息|资料)|护照|委托书|(?:所需|相关|必要|补充)(?:资料|文件|材料)",
      act: `${SEND_ZH}|完成`,
      lack: LACK_ZH,
    },
    proof: {
      thing: "(?:付款|支付|缴费|转账|汇款|购买|购物|交易|消费|价格|价值|金额)(?:凭证|证明|截图|凭据|水单)|(?:订单|购物|网站|商品)(?:页面)?(?:价格)?截图|(?:商业|购物|采购|购买|形式)发票|小票|付款单据",
      act: SEND_ZH,
      lack: LACK_ZH,
    },
    tax: {
      thing: "(?:关|行邮|进口|综合)税|税[费金款]|增值税|消费税|清关费|海关费用",
      act: "补缴|补交|缴纳|缴付|缴清|支付|付款|付清|缴费|缴税|补税|补付",
      lack: "待(?:您)?(?:缴|支付|付|补)|未(?:缴|支付|付)|欠缴",
    },
  },
};

const EN: Lang = {
  tail: /[,(]\s*(?:if|otherwise|or else|in case|unless|once|so that|to avoid|as failure)\b.*$|\s(?:otherwise|to avoid)\b.*$|\sor\s(?:your|the)\s(?:parcel|shipment|package|order)\b.*$|\sif\syou\shave(?:n'?t|\snot|\salready)\b.*$/i,
  soft: /\b(?:if|in case|might|could be|where applicable|unless|once|whenever|some (?:shipments|parcels|countries))\b|\bshould\s(?:you|the|your|customs)\b|\bmay\s(?:be|need|require|have|ask|request|also)\b|\bwhen\s(?:requested|required)\b/i,
  no: /\bno\s(?:further\s)?(?:action|documents?|documentation|payment)\b|\bnot\s(?:required|needed|necessary)\b|\b(?:never|do not|don'?t|won'?t|why|scam|fraud|phishing|refund(?:ed)?|pick\s?up|(?:duty|tax)[- ]free|already included|included in)\b|\bhow\s(?:to|do|can)\b|\bwhat\s(?:is|are)\b|\bwe(?:'ll|\swill)\s(?:send|provide|email)\b/i,
  done: /\b(?:have|has|'ve|was|were|been|is|are)\s(?:(?:now|been|successfully)\s)*(?:received(?!\s(?:your|the|an?)\s(?:parcel|package|shipment|order|item))|uploaded|submitted|approved|accepted|verified|paid|completed|cleared|released)\b|\bthank\syou\sfor\s(?:submitting|uploading|providing|sending|paying|your\s(?:payment|submission|documents?))|\bsuccessful(?:ly)?\b|\b(?:documents?|ID|information|payment|identity)\s(?:received|approved|accepted|verified|completed?|confirmed)\b|\bclear(?:ed|ance)\s(?:customs|completed?)\b/i,
  again: /\bre-?(?:upload|submit|send)\b|\bagain\b|\b(?:not|n't)\s(?:yet\s)?(?:been\s)?(?:received|accepted|approved|verified|uploaded|submitted|paid|completed)\b|\bstill\s(?:need|missing|waiting|require|outstanding)|\b(?:rejected|unclear|unreadable|but|however)\b/i,
  ask: /\b(?:please|kindly|must|asap|immediately|urgently)\b|\bneed(?:s|ed)?\s(?:you\s)?to\b|\b(?:have|required|requested|asked)\sto\b|\bwe\s(?:still\s)?(?:need|require)\b|\baction\s(?:is\s)?(?:required|needed)\b|^\W*(?:upload|submit|provide|pay|send)\b/i,
  mine: /\byour?\b/i,
  gap: 80,
  needs: {
    docs: {
      thing: "\\b(?:customs|clearance|import|importer|identity|identification|ID)[\\s-](?:clearance\\s)?(?:documents?|documentation|docs|information|paperwork|forms?|details|declaration|verification|card|copy|number|photo|proof)\\b|\\bproof\\sof\\sidentity\\b|\\bpassport\\b|\\b(?:your|valid|government|photo|national|recipient'?s?)\\s(?:ID|identity)\\b|\\bpower\\sof\\sattorney\\b|\\b(?:required|requested|missing|supporting|necessary|additional)\\s(?:documents?|documentation|paperwork)\\b",
      act: SEND_EN,
      lack: LACK_EN,
    },
    proof: {
      thing: "\\bproof\\sof\\s(?:payment|purchase|value)\\b|\\b(?:payment|purchase|transaction)\\s(?:proof|receipts?|slip|screenshot|evidence)\\b|\\b(?:commercial|merchant|purchase|sales|store|vendor|order)\\s(?:invoices?|receipts?)\\b|\\binvoices?\\b",
      act: "\\b(?:upload|re-?upload|submit|re-?submit|provide|send|supply|attach|email)\\b",
      // 「invoice outstanding / pending」是没付款，不是缺发票
      lack: "\\b(?:missing|incomplete|rejected|invalid|unclear|unreadable|required|needed|requested)\\b|\\bnot\\s(?:yet\\s)?(?:been\\s)?(?:received|provided|submitted|uploaded|accepted)\\b",
    },
    tax: {
      thing: "\\b(?:import|customs)\\s(?:dut(?:y|ies)|tax(?:es)?|charges?|fees?|VAT)\\b|\\bdut(?:y|ies)\\b",
      act: "\\b(?:pay|settle|remit)\\b|\\bpayment\\b",
      lack: "\\b(?:outstanding|unpaid|overdue|due(?!\\sto)|payable)\\b|\\bpayment\\s(?:required|pending)\\b",
    },
  },
};

const DE: Lang = {
  tail: /[,(]\s*(?:falls|sofern|wenn|damit|sonst|andernfalls|ansonsten|sobald|um)\s.*$|\s(?:andernfalls|ansonsten)\s.*$/i,
  soft: /\b(?:falls|sofern|wenn|sollten?|ggf|eventuell|kann|sobald)\b|gegebenenfalls|möglicherweise|unter Umständen/i,
  no: /nicht\s(?:erforderlich|notwendig|nötig|benötigt)|\bkeine?r?\s(?:weiteren?\s)?(?:Unterlagen|Dokumente|Aktion|Handlung|Zahlung|Zollgebühren)|\b(?:niemals|nie|warum|Betrug|Phishing|zollfrei|Abholung|abholen|inklusive)\b|\bwie\s(?:lade|kann|reiche)|Rückerstattung/i,
  done: /\b(?:wurden?|haben|ist|sind)\s(?:.{0,60}\s)?(?:erhalten|eingegangen|hochgeladen|übermittelt|geprüft|akzeptiert|genehmigt|bezahlt|beglichen|abgeschlossen|verzollt|freigegeben)|erfolgreich|vielen\sdank\sfür\s(?:Ihre\s(?:Zahlung|Unterlagen|Dokumente)|die\s(?:Zahlung|Übermittlung|Zusendung))|(?:Unterlagen|Dokumente|Zahlung)\s(?:erhalten|eingegangen|akzeptiert|bestätigt)|Verzollung\sabgeschlossen/i,
  again: /\berneut\b|\bnochmals\b|benötigen|\bfehl(?:en|t|end\w{0,2})\b|\bnicht\s(?:erhalten|eingegangen|hochgeladen|bezahlt)/i,
  ask: /\bbitte\b|\bmüssen\b|benötigen|\bbrauchen\b|umgehend|dringend|Handlungsbedarf|Aktion\serforderlich/i,
  mine: /\bIhr\w{0,2}\b|\bSie\b/,
  gap: 80,
  needs: {
    docs: {
      thing: "Zoll(?:unterlagen|dokumente?n?|papiere|angaben|informationen|erklärung|inhaltserklärung)|Zoll-?\\s?(?:Unterlagen|Dokumente|Angaben)|\\bAusweis(?:kopie|dokument|daten)?|Personalausweis|Reisepass|Identitätsnachweis|\\bVollmacht\\b|\\b(?:fehlende|erforderliche|benötigte|notwendige|weitere)n?\\s(?:Unterlagen|Dokumente|Angaben)|\\bUnterlagen\\b",
      act: SEND_DE,
      lack: LACK_DE,
    },
    proof: { thing: "Zahlungsnachweis|Zahlungsbeleg|Kaufbeleg|Kaufnachweis|Wertnachweis|Handelsrechnung|Rechnungskopie|\\bRechnung\\b", act: SEND_DE, lack: "\\bfehl(?:en|t|end\\w{0,2})\\b|benötig(?:t|en)|erforderlich|unvollständig|unleserlich" },
    tax: {
      thing: "Zollgebühr|Zollabgaben|Zollkosten|Zollbetrag|Einfuhrabgaben|Einfuhrumsatzsteuer|Einfuhrsteuer|Einfuhrgebühr",
      act: "\\b(?:be)?zahlen\\b|begleichen|entrichten|überweisen|\\bZahlung\\b",
      lack: "\\bfällig\\b|\\boffene?n?\\b|ausstehend|unbezahlt|nicht\\s(?:bezahlt|beglichen)",
    },
  },
};

const JA: Lang = {
  tail: /(?<=ください|下さい|願いします|願いいたします|願い致します)[、,(].*$/,
  soft: /場合|もし|ことがあり|可能性|おそれ|恐れ/,
  no: /不要|必要(?:は|が)?(?:ありませ|ございませ|ない)|しないで|お控え|お願いすることは|お尋ねすることは|方法(?:について|は)|よくある|免税|詐欺|フィッシング|なりすまし|受け?取りの?(?:際|時)|店頭|返金/,
  done: /(?:受領|受付|確認|承認|完了|受理)(?:いた|致|を)?しました|受け付けました|受け取りました|承りました|(?:いただき|頂き)ました|完了(?:の|し|い|致)|済みです|済み?[】\])]|(?:提出|送付|支払い?|アップロード).{0,12}ありがとう/,
  again: /再提出|再度|不備|不足|未提出|未払|未納|まだ|ておりませ|できませ/,
  ask: /ください|下さい|くださいますよう|お願い(?:いた|致|申|し)|必要(?:です|があります|とな)|至急|(?:いただ|頂)く必要/,
  mine: /お客様|ご?提出|お荷物/,
  gap: 40,
  needs: {
    docs: { thing: "通関.{0,6}(?:書類|資料|情報)|税関.{0,6}(?:書類|資料)|本人確認(?:書類|資料|情報)|身分証|パスポート|委任状|必要(?:な)?書類", act: SEND_JA, lack: LACK_JA },
    proof: { thing: "支払い?(?:証明|明細|完了画面)|領収書|レシート|購入(?:証明|明細)|インボイス|注文明細|振込(?:明細|控え)|価格(?:の|が)(?:分|わ)かる", act: SEND_JA, lack: LACK_JA },
    tax: { thing: "関税|輸入(?:消費)?税|輸入諸税|税金|立替(?:金|税)", act: "支払|納付|納税|納入|振込|振り込", lack: "未払|未納|未決済" },
  },
};

type Tests = Record<NeedKind, { act: RegExp; lack: RegExp }>;
const near = (a: string, b: string, gap: number) => new RegExp(`(?:${a}).{0,${gap}}?(?:${b})|(?:${b}).{0,${gap}}?(?:${a})`, "i");
const LANGS = [ZH, EN, DE, JA].map((lang) => ({
  lang,
  tests: Object.fromEntries(KINDS.map((k) => [k, { act: near(lang.needs[k].thing, lang.needs[k].act, lang.gap), lack: near(lang.needs[k].thing, lang.needs[k].lack, lang.gap) }])) as Tests,
}));

const AD = /优惠|折扣|促销|特惠|大促|立减|满减|免运费|返现|返利|红包|抽奖|会员日|积分|新人礼|coupon|voucher|promo|\bsale\b|discount|%\s?off|newsletter|Rabatt|Gutschein|\bAngebote?\b|クーポン|セール|キャンペーン|お得/i;
/** 标题说的是办完了、付好了、退款取消了：正文再写什么都不算 */
const OVER = /(?:清关|通关|报关)(?:手续)?(?:已经?)?(?:完成|放行|通过|成功)|已(?:完成)?(?:清关|放行)|税[费金款]?已经?(?:支付|缴|付|代|结)|退款|已取消|clear(?:ed|ance)\s(?:customs|complete)|customs\sclear(?:ed|ance\scomplete)|refund|\b(?:been|was|is)\scancell?ed|\bcancell?ation|Verzollung\sabgeschlossen|storniert|通関(?:手続き)?(?:が)?完了|返金|キャンセル(?:の|しま|され|完了|いた|を)/i;
/** 银行、办证的信也会要身份证 */
const OTHER = /银行|信用卡|贷款|开户|证券|基金|签证|社保|\bbank\b|credit card|\bloan\b|\bvisa application\b|\bKonto\b|銀行|口座|カード/i;
const LOGISTICS = /包裹|转运|集运|清关|通关|报关|海关|快件|快递|运单|货件|物流|parcel|package|shipment|consignment|customs|courier|paket|sendung|zoll|einfuhr|荷物|通関|税関|関税|転送|配送|货物/i;
const REPLY = /^\s*(?:re|aw|回复|答复|返信)\s*[:]/i;
const QUOTED = /^(?:-{2,}.{0,20}(?:原始邮件|原邮件|original message|ursprüngliche nachricht|元のメッセージ)|on .{5,120} wrote:|am .{5,120} schrieb|在 ?.{5,120}写道|>)/im;

const clean = (s: string) => s.normalize("NFKC").replace(/\p{Cf}/gu, "").replace(/[’‘]/g, "'").replace(/https?:\/\/\S+/gi, " ").replace(/[^\S\n]+/g, " ");
/** 一封信里要办的事都写在前面，后面是条款和页脚。先去掉排版和网址再截，不然它们占满了 */
const BODY_MAX = 8000;
const LINE_MAX = 400;

/** 一行写不下折成几行的接回去；一句一个，问句留着问号 */
function sentences(body: string): string[] {
  const text = body.replace(/([^\n。.!?:]{50})\n(?=[^\s\-*•·\d])/g, "$1 ").replace(/([A-Za-zäöüß,])\n(?=[a-zäöüß])/g, "$1 ");
  return (text.match(/[^\n。!?]+[。!?]?/g) ?? []).flatMap((line) => line.split(/(?<=[a-zäöüß)\d]{2}\.)\s(?=[A-ZÄÖÜ])/)).map((s) => s.trim()).filter((s) => s && s.length <= LINE_MAX);
}

function ask(text: string, title: boolean): NeedKind[] {
  const found = new Set<NeedKind>();
  for (const { lang, tests } of LANGS) {
    const s = (lang === ZH ? foldHan(text) : text).replace(lang.tail, "");
    if (lang.no.test(s) || lang.soft.test(s) || /\?$/.test(s) || (lang.done.test(s) && !lang.again.test(s))) continue;
    for (const k of KINDS) {
      if ((tests[k].act.test(s) && (title || lang.ask.test(s))) || (tests[k].lack.test(s) && (title || lang.mine.test(s)))) found.add(k);
    }
  }
  return KINDS.filter((k) => found.has(k));
}
const isDone = (text: string) => LANGS.some(({ lang }) => {
  const s = lang === ZH ? foldHan(text) : text;
  return lang.done.test(s) && !lang.again.test(s);
});

const NO = "([A-Z0-9](?:[A-Z0-9-]{3,38}[A-Z0-9]))(?![A-Za-z0-9])";
const SEP = "\\s?(?:号码?|编号|单号|番号|no\\.?|number|nr\\.?|nummer|id|#)?\\s?[:#(\\[]*\\s*";
/** 先认转运单，再订单，再快递单；一样的先认标题里的 */
const REFS: [MailRef["label"], RegExp][] = [
  ["转运单", new RegExp(`(?:转运|集运|出库|发货单|合箱|转送|転送|consolidation|forwarding)(?:订?单|编|request)?${SEP}${NO}`, "gi")],
  ["订单", new RegExp(`(?:订单|注文|\\border|Bestell|Auftrags)-?${SEP}${NO}`, "gi")],
  ["运单", new RegExp(`(?:运单|快递|物流|包裹|货件|追踪|跟踪|送り状|伝票|追跡|お?荷物|お[問问]い?合わ?せ|tracking|waybill|shipment|parcel|package|consignment|Sendungs|Paket)-?${SEP}${NO}`, "gi")],
  ["编号", new RegExp(`(?:参考|案件|受理|受付|管理|单据|reference|\\bref|\\bcase|Referenz|Vorgangs)-?${SEP}${NO}`, "gi")],
];
const BARE = /(?<![A-Za-z0-9-])(?=[A-Z0-9-]*[A-Z])(?=(?:[A-Z-]*\d){6})[A-Z0-9][A-Z0-9-]{6,38}[A-Z0-9](?![A-Za-z0-9-])/;
const isNumber = (no: string) => (no.match(/\d/g) ?? []).length >= 4 && !/^20\d{2}-?\d{1,2}-?\d{1,2}$/.test(no);

function refIn(subject: string, body: string): MailRef | null {
  for (const raw of [subject, body]) {
    const text = foldHan(raw);
    for (const [label, re] of REFS) {
      for (const m of text.matchAll(re)) if (isNumber(m[1]!)) return { label, no: m[1]!.toUpperCase() };
    }
    const bare = raw === subject ? BARE.exec(text)?.[0] : undefined;
    if (bare && isNumber(bare)) return { label: "编号", no: bare };
  }
  return null;
}

/** 转运商信里的「订单编号」是它自己的单，不是买东西的订单；亚马逊的订单号一眼认得出，不改 */
export const ownRef = (ref: MailRef | null, from: Pick<MailFrom, "kind">): MailRef | null =>
  ref?.label === "订单" && from.kind === "forwarder" && !/^\d{3}-\d{7}-\d{7}$/.test(ref.no) ? { ...ref, label: "转运单" } : ref;

export function readNeedsAction(mail: { subject?: string | null; body?: string | null; sender?: string | null }): NeedsAction | null {
  const whole = clean(calmSubject(mail.subject));
  const subject = clean(subjectFrame(whole)).trim();
  const folded = foldHan(subject);
  if (AD.test(folded) || OVER.test(folded)) return null;
  let body = clean(mailBody(mail.body)).slice(0, BODY_MAX);
  const reply = REPLY.test(folded);
  if (reply) {
    const quote = QUOTED.exec(body);
    if (quote) body = body.slice(0, quote.index);
  }
  const lines = sentences(body);
  const inTitle = ask(subject, true);
  // 「回复：请上传…」正文是「已收到」的，办完了
  if (inTitle.length && reply && lines.some(isDone)) return null;
  const needs = inTitle.length ? inTitle : KINDS.filter((k) => lines.some((s) => ask(s, false).includes(k)));
  if (!needs.length) return null;
  const from = mailFrom({ sender: mail.sender, subject, body });
  if (!from.company && (OTHER.test(folded) || !LOGISTICS.test(foldHan(`${subject}\n${body}`)))) return null;
  return { needs, ref: ownRef(refIn(whole, body), from), from };
}

/** 外文名字两边空一格，中文名不空 */
const spaced = (name: string) => (/^[!-~]/.test(name) ? ` ${name} ` : name);

/**
 * 发件人不是这家自己的：可能是它委托的快递，也可能是假的。没什么要提醒的返回 null。
 * 用的是另一家快递自己的域名，写明是哪家，问转运商是不是它委托的；不认识的域名只写域名。
 * 发件地址能伪造，哪一种都不写「可信」。
 */
export function senderWarning(list: readonly { needs: readonly NeedKind[]; from: MailFrom }[]): string | null {
  const strange = [...new Set(list.flatMap((m) => m.from.strange))];
  if (!strange.length && !list.some((m) => m.from.unknown)) return null;
  const from = (list.find((m) => m.from.kind === "forwarder") ?? list.find((m) => m.from.kind) ?? list[0]!).from;
  const whom = from.kind === "carrier" || from.kind === "shop" ? `${spaced(from.company!)}客服` : from.kind === "customs" ? "海关" : from.company ? "转运商客服" : "转运商或快递客服";
  const some = list.some((m) => !m.from.strange.length && !m.from.unknown) ? "有的信" : "";
  const couriers = strange.map(carrierOfDomain);
  if (from.kind === "forwarder" && couriers.length && couriers.every(Boolean) && !list.some((m) => m.from.unknown)) {
    const who = [...new Set(couriers)].map((name) => `${name}（${strange.filter((_, i) => couriers[i] === name).join("、")}）`).join("、");
    return `${some}发件人是 ${who}，不是${spaced(from.company!).trimEnd()}，先问${spaced(from.company!)}客服是不是它委托的`;
  }
  const then = list.every((m) => m.needs.every((k) => k === "tax")) ? "再付" : "再传";
  return `${some}${strange.length ? `发件人是 ${strange.join("、")}` : "没记下发件人"}，先问${whom}${then}`;
}
