/** 核实队列的一条该问什么：是哪一单、能不能新建、按钮怎么写。 */
import { orderNoKey, wholeOrderNo } from "../../shared/domain/orderNo.ts";
import { RETURN_NO_ORDER } from "../../shared/domain/returnMail.ts";
import type { ApiReviewItem, ReviewChoice } from "./reviewApi.ts";
import { normalizeReviewProposed, reviewSaysCancelled } from "./reviewProposed.ts";

const ASK_WHICH = new Set(["same_order_unclear", "split_parts_only", RETURN_NO_ORDER]);

export type ReviewAsk = {
  /** 要人点是哪一单；一张都不预选 */
  picking: boolean;
  choices: ReviewChoice[];
  /** 来信说取消了：只能点是哪一单，或者收起 */
  cancelling: boolean;
  /** 只有拆开记的「号-2」：再建一张整单，两边都算 */
  split: boolean;
  /** 正好有一张同号的：点确认是并进去，不会新建 */
  merging: boolean;
  /** 退货、退款、换货的信，看板里没有这一单：一般看过收起，还是能新建 */
  returned: boolean;
  head: string;
  hint: string;
  dismiss: string;
};

/** 信里写的商品：「保温杯 ×1」 */
export function mailGoods(proposed: unknown): string[] {
  const items = (proposed as { items?: unknown } | null | undefined)?.items;
  if (!Array.isArray(items)) return [];
  return (items as { name?: unknown; quantity?: unknown }[]).flatMap((i) => (i?.name ? [`${String(i.name)} ×${Number(i.quantity) || 1}`] : []));
}

export function reviewAsk(item: ApiReviewItem): ReviewAsk {
  const cancelling = reviewSaysCancelled(item.proposed);
  const choices = !cancelling && item.sameTracking ? [] : (item.choices ?? []);
  const no = orderNoKey(normalizeReviewProposed(item.proposed).orderNo);
  const whole = choices.some((c) => orderNoKey(c.name) === no);
  const split = !cancelling && (item.reason === "split_parts_only" ? choices.length > 0 : Boolean(no) && !whole && choices.some((c) => orderNoKey(wholeOrderNo(c.name)) === no));
  const picking = cancelling || split || choices.length > 1 || (choices.length > 0 && ASK_WHICH.has(item.reason));
  const merging = !picking && Boolean(no) && whole;
  const returned = !cancelling && !item.sameTracking && item.reason === RETURN_NO_ORDER;
  const base = { picking, choices, cancelling, split, merging, returned };
  if (cancelling) {
    const what = mailGoods(item.proposed).length ? "只取消信里写的那几样" : "整单都取消";
    return {
      ...base,
      head: choices.length ? `来信说取消了，是哪一单？点了才取消，${what}。` : "来信说取消了，看板里没找到这一单。",
      hint: choices.length ? "取消错了，到订单详情里点「没有取消，恢复」。都不是就收起，看板不动。" : "知道是哪一单，点「填订单号」；不用管的就收起，看板不动。",
      dismiss: choices.length > 1 ? "都不是，收起" : choices.length ? "不是这一单，收起" : "看过了，收起",
    };
  }
  if (split) {
    return {
      ...base,
      head: "这个订单是拆开记的，信里说的是哪一单？",
      hint: "点「是这一单」只记信里的快递单号，金额和件数不改；想补金额，点单号去填。信里说的是还没记的那一箱，才新建。",
      dismiss: "看过了，收起",
    };
  }
  if (returned) {
    // 换货寄来的新包裹写着单号，要挂到单子上，不自己归过去
    const parcel = Boolean(normalizeReviewProposed(item.proposed).trackingNo);
    return {
      ...base,
      head: "退货、退款的信说的是哪一单？",
      hint: choices.length
        ? `点了哪一单，${parcel ? "信里的快递单号就记到" : "这封信就归到"}哪一单，商品、金额和件数不改。都不是就收起，看板不动。`
        : `退货、退款的信不会自动建单。以后看板里有了这个订单号，${parcel ? "这里会列出来，点一下就把信里的快递单号记上去" : "这封信会自己归过去"}；不用管的就收起，看板不动。`,
      dismiss: choices.length > 1 ? "都不是，收起" : choices.length ? "不是这一单，收起" : "看过了，收起",
    };
  }
  return { ...base, head: "信里说的是哪一单？", hint: "点了哪一单，信里的快递单号就记到哪一单，金额和件数不改。都不是就收起，看板不动。", dismiss: choices.length > 1 ? "都不是，收起" : "不是这一单，收起" };
}

/** 看板里已经有这个订单号的单，还要再建一单：先说清楚会重复算。 */
export function createAgainText(orderNo: string, choices: readonly ReviewChoice[]): string {
  return `再建一单${orderNo ? ` ${orderNo}` : ""}？\n\n看板里已经有 ${choices.map((c) => c.name).join("、")}。再建的这单会和它${choices.length > 1 ? "们" : ""}重复算，件数和金额都多一份。\n信里说的是还没记的那一箱，才新建。`;
}
