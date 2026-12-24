/**
 * 转运商（Buy&Ship 一类）的信里写的费用：是到仓、待付款还是已发出，哪些单号，多重，多少钱。
 *
 * 宁可少认：金额前面要写明是运费、应付或合计，还要写清币种；优惠、折扣、申报价值、保险、
 * 「每天 / 每磅」这类单价都不算；几个金额分不清哪个是要付的就不给。
 *
 * 「已发出」的信是一张账单转成的文字，金额后面不带币种，单独一套读法（见 billIn）。繁体先转成简体再认。
 */
import { parseMoneyNumber } from "./money.ts";
import { subjectFrame } from "./mailSubject.ts";
import { calmSubject } from "./mailText.ts";

/** arrived 到仓；payable 等你付款；paid 已经付了；shipped 已发出 */
export type ForwarderMailKind = "arrived" | "payable" | "paid" | "shipped";
export type ForwarderMail = {
  kind: ForwarderMailKind;
  /** 信里像单号的：带字母，或者同一行、上一行写了「单号、包裹」 */
  trackingNos: string[];
  /** 其中写明是寄到仓库的包裹的（「入库包裹」「货件」）；转运商自己的单号、派送单号不在里面 */
  parcels: string[];
  weightText: string | null;
  amount: number | null;
  currency: string | null;
  /** 写了钱但不能用的原因 */
  problem: string | null;
  /** 是「总转运费用 … 付款总数」那种账单版式 */
  bill: boolean;
};

/** 只收这类信里用得到的字，一个换一个，位置不变 */
const TRADITIONAL = "貨準備單編號實費應總轉運蹤數儲點幣額務發達倉庫簽優還預約價險員續兩計處遞據訂請繳個於內關會動時領獎滿減華歐鎊訊認帳賬戶後併裝稅積兌換";
const SIMPLIFIED = "货准备单编号实费应总转运踪数储点币额务发达仓库签优还预约价险员续两计处递据订请缴个于内关会动时领奖满减华欧镑讯认账账户后并装税积兑换";
const FOLD = new Map([...TRADITIONAL].map((c, i) => [c, SIMPLIFIED[i]!]));
const fold = (s: string) => s.replace(/[\u4e00-\u9fff]/g, (c) => FOLD.get(c) ?? c);

const AD_SUBJECT = /优惠|折扣|促销|特惠|大促|立减|满减|减免|免运费|返现|返利|红包|抽奖|积分|会员日|活动|限时|新人|邀请|推荐|coupon|voucher|promo|\bsale\b|discount|\boff\b|newsletter|referral/i;
/** 退款、作废的信，里面的钱不是要付的 */
const VOID_SUBJECT = /退款|退回|取消|作废|refund|cancell?ed/i;

/** 先看标题，标题看不出再看正文。同一段文字里排前面的先认。 */
const KINDS: [ForwarderMailKind, RegExp][] = [
  ["paid", /付款成功|支付成功|已付款|已支付|已收到(?:您的)?(?:付款|款项)|付款确认|收据|payment (?:received|successful|confirmed)|receipt/i],
  ["payable", /待付款|待支付|未付款|请(?:尽快|及时)?(?:付款|支付|缴费)|付款提[示醒]|应付|可(?:以)?进行集运|集运操作|payment (?:due|required)|amount due|ready to (?:consolidate|ship)/i],
  ["shipped", /(?:货[物件])?已?准备好(?:派送|[,，。!]|$)|派送中|正在派送|已(?:经)?(?:发货|发出|寄出|出库|派送)|待(?:出库|寄出|派送)|has (?:been )?shipped|dispatched|out for delivery|on its way/i],
  ["arrived", /已(?:经)?(?:到达|到仓|入库|抵达|签收)|到货|入仓|arrived|received at/i],
];

const CODE: Record<string, string> = {
  JPY: "JPY", 円: "JPY", 日元: "JPY", "JP¥": "JPY", CNY: "CNY", RMB: "CNY", "CN¥": "CNY", 元: "CNY", 人民币: "CNY",
  HKD: "HKD", HK$: "HKD", 港币: "HKD", 港元: "HKD", USD: "USD", US$: "USD", 美元: "USD", EUR: "EUR", "€": "EUR", 欧元: "EUR", GBP: "GBP", "£": "GBP", 英镑: "GBP",
};
/** 只写这两个分不清是哪国的钱 */
const VAGUE = ["¥", "$"];
const BEFORE = "JP¥|CN¥|US\\$|HK\\$|JPY|CNY|RMB|HKD|USD|EUR|GBP|人民币|[¥$€£]";
const AFTER = "JPY|CNY|RMB|HKD|USD|EUR|GBP|日元|人民币|港[币元]|美元|欧元|英镑|円|元";
const NUM = "\\d[\\d.,]*\\d|\\d";
/** 应付、实付、合计排在运费前面：几样加起来的才是要付的 */
const FEE_LABELS = [
  "应付(?:总额|金额|款)?|实付(?:款|金额|总额)?|(?:待)?(?:支付|付款|缴费)(?:总额|总数|金额)|(?:总)?费用(?:总额|合计|总计)|总费用|总(?:运费|计|额|价)|合[计計]|(?:Total )?amount (?:due|paid|payable)|Grand total|(?<!sub)Total",
  "(?:国际|集运|转运|派送|配送)?(?:运费|费用)|(?:集运|转运|派送|配送|处理|服务)费|Shipping (?:fee|cost|charge)s?|Forwarding fee",
];
const FEE = FEE_LABELS.map((words) => new RegExp(`(?<![A-Za-z])(?:${words})[ \\t]*(?:\\([^()\\n]{0,20}\\))?[\\s:]{0,20}(-)?(?:(${BEFORE})\\s*(${NUM})|(${NUM})\\s*(${AFTER}))(?![\\d.,]*\\d)`, "giu"));
/** 储存费、退款、积分、优惠券、关税：后面跟着「费用」「合计」「总额」也不是运费。「退款金额合计」「Storage fee total」这种隔一层的也算 */
const NOT_FEE_ITEM = /(?:储存|存储|仓储|保管|滞纳金?|退款|退费|退税|积分|点数|兑换|[优惠礼金]券|代金|红包|余额|关税|进口税|增值税|消费税|(?<!含)税[费金款]?|storage|refund(?:ed)?|points?|coupons?|vouchers?|credits?|dut(?:y|ies)|customs|tax(?:es)?)[ \t]*(?:费用?|金额|款|数|券|抵扣|兑换|fees?|charges?|amount)?[ \t]*$/i;
/** 名目前面紧挨着这些字，说的不是要付的运费 */
const NOT_FEE_BEFORE = /(?:优惠|折扣|减免?|节省|省下?|抵扣|返还?|退还?|满|免|首单|新用户|申报|声明|保险|保价|货值|价值|商品|首重|续重|首磅|续磅|每\S{0,3}|超期|超时|逾期|仓租|预计|预估|约|estimated|sub|declared|insurance|save|saved|discount)[ \t]*$/i;
/** 金额后面跟着这些字，是单价、门槛或优惠，不是一笔费用 */
const NOT_FEE_AFTER = /^\s*(?:\/|每|起|以上|以下|优惠|减|折|per\b|off\b|and up)/i;

const UNIT = "(kgs?|公斤|千克|lbs?|磅|g|克)(?![A-Za-z])";
/** 单号后面直接写重量：「货物追踪编号 TBA… 3磅」 */
const WEIGHT_AFTER_NO = new RegExp(`(?<![A-Za-z0-9-])[A-Z0-9-]{8,40}[ \\t(]+(\\d{1,4}(?:\\.\\d+)?)\\s*${UNIT}`, "gi");
const WEIGHT = [
  new RegExp(`(?:计费重(?:量)?|收费重量|体积重(?:量)?|chargeable weight|billable weight)[\\s:]{0,10}(\\d+(?:\\.\\d+)?)\\s*${UNIT}`, "i"),
  new RegExp(`(?:重量|weight)[\\s:]{0,10}(\\d+(?:\\.\\d+)?)\\s*${UNIT}`, "i"),
];
/** 单号：8 位以上的大写字母、数字和横线，至少 4 个数字。 */
const NUMBER = /(?<![A-Za-z0-9-])(?=(?:[A-Z-]*\d){4})[A-Z0-9][A-Z0-9-]{6,38}[A-Z0-9](?![A-Za-z0-9-])/g;
const DATE = /^\d{4}-?\d{2}-?\d{2}$/;
/** 账单里包裹单号后面括号写着各自的重量：「TBA… (1.2lb)」。派送单号没有。 */
const OWN_WEIGHT = new RegExp(`^\\s*\\(\\s*\\d+(?:\\.\\d+)?\\s*${UNIT}`, "i");
const PARCEL_LABEL = /入库|包裹|追踪|货件|inbound|parcel/i;
const NUMBER_LABEL = /单号|运单|包裹|快递|货件|集运单|转运单|tracking|waybill|parcel|package/i;

function numbersIn(text: string): Pick<ForwarderMail, "trackingNos" | "parcels"> {
  const all = new Set<string>();
  const parcels = new Set<string>();
  const weighed = new Set<string>();
  for (const m of text.matchAll(NUMBER)) {
    const line = text.lastIndexOf("\n", m.index - 1);
    const from = text.lastIndexOf("\n", line - 1) + 1;
    const own = OWN_WEIGHT.test(text.slice(m.index + m[0].length, m.index + m[0].length + 20));
    if (own) weighed.add(m[0]);
    if (DATE.test(m[0]) || !(own || /[A-Z]/.test(m[0]) || NUMBER_LABEL.test(text.slice(from, m.index)))) continue;
    all.add(m[0]);
    const label = text.slice(line + 1, m.index).trim() || text.slice(from, line);
    if (PARCEL_LABEL.test(label) && !/出库/.test(label)) parcels.add(m[0]);
  }
  return { trackingNos: [...all], parcels: [...(weighed.size ? weighed : parcels)] };
}

export function readForwarderMail(mail: { subject?: string | null; body?: string | null }): ForwarderMail | null {
  const subject = fold(subjectFrame(calmSubject(mail.subject)));
  if (AD_SUBJECT.test(subject) || VOID_SUBJECT.test(subject)) return null;
  const text = fold(`${mail.subject ?? ""}\n${mail.body ?? ""}`).normalize("NFKC").replace(/\p{Cf}/gu, "").replace(/https?:\/\/\S+/gi, " ").replace(/[^\S\n]/g, " ").slice(0, 20_000);
  const kind = (KINDS.find(([, re]) => re.test(subject)) ?? KINDS.find(([, re]) => re.test(text)))?.[0];
  if (!kind) return null;
  const loose = [...text.matchAll(WEIGHT_AFTER_NO)];
  const bill = billIn(text);
  const weight = WEIGHT.map((re) => re.exec(text)).find(Boolean) ?? (loose.length === 1 ? loose[0] : undefined);
  return {
    kind,
    ...numbersIn(text),
    weightText: weight ? `${weight[1]} ${weight[2]!.toLowerCase()}` : null,
    ...(bill ?? feeIn(text)),
    bill: Boolean(bill),
  };
}

type Money = Pick<ForwarderMail, "amount" | "currency" | "problem">;
const amountsOf = (text: string, label: string) =>
  [...text.matchAll(new RegExp(`${label}[\\s:]{0,20}(?:(${BEFORE})\\s*)?(${NUM})(?![\\d.,]*\\d)(?:[ \\t]*(${AFTER}))?`, "giu"))].map((m) => ({ at: m.index, amount: parseMoneyNumber(m[2]!), mark: CODE[(m[1] ?? m[3] ?? "").toUpperCase()] }));

/**
 * 账单版式：「应付费用 (RMB): 3」（后面那个是重量）…「总转运费用: 70」…「付款总数: 70」。
 * 币种在前面那个括号里；两个数一样才算。不是这种版式、或者没写币种，返回 null 照平常的读。
 */
function billIn(text: string): Money | null {
  const [fees, paid] = [amountsOf(text, "总(?:转运|集运)费用"), amountsOf(text, "付款总数")];
  if (!fees.length || !paid.length) return null;
  const marks = [...text.slice(Math.max(0, fees[0]!.at - 600), paid.at(-1)!.at).matchAll(/应付费用[ \t]*\(\s*([A-Z]{2,3}[¥$]?|人民币|港币|日元|美元)\s*\)/giu)].map((m) => CODE[m[1]!.toUpperCase()]);
  const currency = marks[0];
  if (!currency) return null;
  const none = { amount: null, currency: null };
  if (new Set([...marks, ...[...fees, ...paid].flatMap((m) => m.mark ?? [])]).size > 1 || new Set(fees.map((f) => f.amount)).size > 1 || new Set(paid.map((p) => p.amount)).size > 1) return { ...none, problem: "信里有几个金额，分不清哪个是要付的" };
  if (!paid[0]!.amount || paid[0]!.amount !== fees[0]!.amount) return { ...none, problem: "信里的「付款总数」和「总转运费用」不一样，看不出转运费是多少" };
  return { amount: paid[0]!.amount, currency, problem: null };
}

function feeIn(text: string): Money {
  const none = { amount: null, currency: null, problem: null };
  for (const re of FEE) {
    const found = new Map<string, { amount: number; mark: string }>();
    for (const m of text.matchAll(re)) {
      if (m[1] || [NOT_FEE_BEFORE, NOT_FEE_ITEM].some((not) => not.test(text.slice(Math.max(0, m.index - 24), m.index))) || NOT_FEE_AFTER.test(text.slice(m.index + m[0].length))) continue;
      const amount = parseMoneyNumber((m[3] ?? m[4])!);
      const mark = (m[2] ?? m[5])!.toUpperCase();
      if (amount) found.set(`${amount} ${CODE[mark] ?? mark}`, { amount, mark });
    }
    if (found.size > 1) return { ...none, problem: "信里有几个金额，分不清哪个是要付的" };
    const [fee] = found.values();
    if (!fee) continue;
    if (VAGUE.includes(fee.mark)) return { ...none, problem: `信里只写了「${fee.mark}${fee.amount}」，看不出是哪种钱` };
    return { amount: fee.amount, currency: CODE[fee.mark]!, problem: null };
  }
  return none;
}
