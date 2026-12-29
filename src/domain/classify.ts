import { mailBody } from "../../shared/domain/mailBody.ts";
import { germanAmazonMail, type GermanKind } from "../../shared/domain/mailGerman.ts";
import { isCancelMail } from "../../shared/domain/mailItems.ts";
import { readNeedsAction } from "../../shared/domain/needsAction.ts";
import type { MailClassification } from "./types.ts";

export interface ClassifyInput {
  subject?: string | null;
  from?: string | null;
  bodyText?: string | null;
  /** 发件人，只用来认「要人去办」的信；from 会当成正文一起找关键词 */
  sender?: string | null;
}

/** Classifications that should enter extract / review (not ignore). */
const ACTIONABLE: ReadonlySet<MailClassification> = new Set([
  "order",
  "shipment",
  "tracking",
  "consolidation",
  "action_required",
]);

/** 标题里说了要人去办的事（清关、补证件、取件）。只看标题：正文页脚里常带这些字。 */
export const subjectNeedsAction = (subject?: string | null): boolean => ACTION.some((r) => r.test(String(subject ?? "")));

export function isActionableMailClassification(
  c: MailClassification | string | null | undefined,
): boolean {
  return Boolean(c && ACTIONABLE.has(c as MailClassification));
}

/** Subject-only marketing veto — body logistics keywords must not revive these. */
const MARKETING_SUBJECT = [
  /% off/i,
  /\d\s*%\s*off/i,
  /save\s+\d+\s*%/i,
  /days?\s+left\s+to\s+save/i,
  /black\s*friday/i,
  /ブラックフライデー/,
  /flash\s*sale/i,
  /limited\s+restock/i,
  /don't miss out/i,
  /savings are still here/i,
  /won't last/i,
  /おすすめストア/,
  /中奖通知/,
  /抽奖/,
  /积分返还/,
  /评论吧/,
  /达到您的预期了吗/,
  /购物车好物/,
  /会员日促销/,
  /优惠券/,
  /Well Informed/i,
  /Instapaper Weekly/i,
];

const NON_LOGISTICS = [
  /newsletter/i,
  /促销/,
  /优惠券/,
  /会员日/,
  /unsubscribe/i,
  /marketing/i,
  /限时优惠/,
  /% off/i,
  /\d\s*%\s*off/i,
  /save\s+\d+\s*%/i,
  /days?\s+left\s+to\s+save/i,
  /black\s*friday/i,
  /flash\s*sale/i,
  /中奖通知/,
  /抽奖/,
  /积分返还/,
  /评论吧/,
  /leave a review/i,
  /rate your (purchase|order|product)/i,
  /how was your (order|purchase)/i,
  /达到您的预期了吗/,
  /购物车好物/,
  /额外惊喜/,
  /Well Informed/i,
  /Instapaper Weekly/i,
];

const PAYMENT = [
  /信用管家/,
  /账单/,
  /还款提醒/,
  /消费明细/,
  /信用卡/,
  /银联卡/,
  /提现有更新/,
  /电子发票/,
  /退款通知/,
  /退款/,
];

const CONSOLIDATION = [
  /集运/,
  /合箱/,
  /转运/,
  /Buy&Ship/i,
  /Buy\s*&\s*Ship/i,
  /可进行集运/,
  /海外仓库/,
  /香港仓库/,
];

const ACTION = [
  /清关/,
  /待提交/,
  /身份证/,
  /未申报/,
  /付款被拒/,
  /请取件/,
  /驿站/,
  /Delivery window passed/i,
  /长期未更新/,
  /需在\s*\d+\s*天内/,
];

const SHIPMENT = [
  /已发货/,
  /Shipped/i,
  /発送/,
  /出荷/,
  /出库/,
  /合单发货/,
  /has shipped/i,
  /配送开始/,
  /(?<!Your .*?)Your .+ has (been )?shipped/i,
];

const TRACKING = [
  /追踪/,
  /跟踪/,
  /追跡/,
  /tracking\s*(number|no\.?|#|update)/i,
  /运单号/,
  /运单[:：]/,
  /配達完了|配達中|本日配達/,
  /配送途中/,
  /已签收/,
  /送达/,
  /派送/,
  /Delivered/i,
  /お届け完了|お届け済み|本日お届け|お荷物をお届け/,
  /伝票番号/,
  /轨迹/,
];

const ORDER = [
  /订单确认/,
  /订单更新/,
  /订单状态/,
  /订单编号/,
  /Order Confirmation/i,
  // Require order# / status verb after "Your … order" (avoid "Your … it order")
  /Your .{2,50}? order(?:\s+(?:has|was|is|#|[A-Z0-9]))/i,
  /ご注文/,
  /注文番号/,
  /下单成功/,
  /订单号/,
  /Order\s*#/i,
  /已订购/,
  /已取消/,
  /was canceled/i,
  /商品已取消/,
  /Gift Card order/i,
  /^Ordered:/i,
  /\bOrdered:\s*[「"']/i,
];

/** 德国亚马逊的德文信，每一种归哪类；取消的在前面认过了，没取消成的不用管 */
const GERMAN: Partial<Record<GermanKind, MailClassification>> = {
  ordered: "order", waiting: "order", returned: "order",
  shipped: "shipment",
  out: "tracking", delivered: "tracking", missed: "tracking", eta: "tracking",
  pickup: "action_required",
  noise: "non_logistics",
};

type Rule = { label: MailClassification; patterns: RegExp[] };

const LOGISTICS_RULES: Rule[] = [
  { label: "consolidation", patterns: CONSOLIDATION },
  { label: "action_required", patterns: ACTION },
  { label: "shipment", patterns: SHIPMENT },
  { label: "tracking", patterns: TRACKING },
  { label: "order", patterns: ORDER },
];

function firstMatch(
  text: string,
  rules: Rule[],
): MailClassification | null {
  for (const rule of rules) {
    if (rule.patterns.some((r) => r.test(text))) return rule.label;
  }
  return null;
}

/**
 * Rule-first mail classifier (MVP §2 / P2-2).
 * Marketing subjects are vetoed before body scanning; otherwise logistics
 * buckets beat footer noise (e.g. 已发货 + unsubscribe).
 */
export function classifyMail(input: ClassifyInput): MailClassification {
  const subject = String(input.subject || "");
  const from = String(input.from || "");
  const body = mailBody(input.bodyText, 8000);
  const full = [subject, from, body].filter(Boolean).join("\n");

  // 德文、日文的取消信，下面的规则认不出
  if (isCancelMail(subject) && /订单|注文|bestell|\border\b/i.test(full)) return "order";
  // 要资料、要补税的信，下面的规则只认中文标题
  if (readNeedsAction({ subject, body: input.bodyText, sender: input.sender ?? from })) return "action_required";

  const german = germanAmazonMail({ subject, body, sender: input.sender ?? from });
  if (german && GERMAN[german]) return GERMAN[german];

  const subjectLogistics = firstMatch(subject, LOGISTICS_RULES);
  if (
    !subjectLogistics &&
    MARKETING_SUBJECT.some((r) => r.test(subject))
  ) {
    return "non_logistics";
  }

  const logistics = firstMatch(full, LOGISTICS_RULES);
  if (logistics) return logistics;

  if (PAYMENT.some((r) => r.test(full))) return "payment";
  if (NON_LOGISTICS.some((r) => r.test(full))) return "non_logistics";
  return "non_logistics";
}
