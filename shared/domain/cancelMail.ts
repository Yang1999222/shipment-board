/** 取消信：订单或者其中的商品真的取消了没有，取消的是哪样。只看标题。 */
import { dropAsides, withoutPolicy } from "./mailAsides.ts";
import { germanCancelled, germanItem, germanKind, HAD_TO_CANCEL, isGermanPart } from "./mailGerman.ts";
import { subjectFrame } from "./mailSubject.ts";
import { calmSubject } from "./mailText.ts";
import { withoutNames } from "./returnMail.ts";

const CANCEL = /取消|キャンセル|cancell?ed|cancell?ation|storniert|Stornierung/i;
/** 在申请、办不成、以后才取消的；退货、换货、配送、订阅被取消的，单子还在。 */
const NOT_CANCELLED = /无法|不能|未能|失败|申请|请求|即将|将被|将会|可能|リクエスト|できません|できない|できなかった|cannot|can['’]?t|could not|unable|not be|no longer be|\bnot cancel|request|will be|may be|konnte|nicht|anfrage|antrag|gewünscht|\bwird\b|\bwerden\b|\bkann\b|können|zustellung|abholung|lieferung|mitglied|\babo(?:s|nnements?)?\b|退货|退貨|返品|换货|換貨|交換|\breturn|exchange|replacement|rückgabe|rücksend|retoure|umtausch|配送|派送|取件|集荷|delivery|pick-?up|订阅|会员|定期|subscri|membership|\bprime\b/i;
/** 写明取消了的。「（キャンセルは発売日前日まで）」「（取消请联系客服）」跟在正常的下单、发货后面，只是顺口一提 */
const CANCELLED_NOW = /\bcancell?ed\b|cancell?ation (?:confirm|notice|notification|complete|success|of (?:your|the)\b)|^\P{L}*(?:cancell?ation|キャンセル|取消|stornierung)\P{L}*$|キャンセル(?:の?(?:手続き?|処理))?(?:が|を|は)?(?:完了|済|しました|されました|(?:いた|致)しました|と?に?なりました|の?(?:お知らせ|ご?通知|ご連絡))|已(?:被|经|成功|自动)*取消|(?:被|并|成功)取消|取消(?:成功|了|通知|确认|完成)|(?:订单|商品|注文)(?:の)?(?:取消|キャンセル)\s*$|storniert|stornierungsbestätigung|stornierung (?:ihrer|deiner)(?!\p{L})/iu;
/** 「已取消：商品名」 */
const CANCELLED_NAME = /(已取消|キャンセル済み|cancell?ed|storniert)\s*[:：]\s*(.*)$/i;
const MORE = /(?:另外|其他|ほか|他)\s*\d+\s*[件点個]|\d+\s+(?:more|other|weitere)/i;
const PART = /部分|一部|partial|teilweise|商品|\bitems?\b|artikel/i;

/**
 * 取消信：订单，或者其中的商品，真的取消了。只看标题，商品名里的字不算：
 * 正文里「发货前可以取消」「已取消的订单不扣款」这类话，确认信、发货信也有。
 */
export function isCancelMail(subject: string | null | undefined): boolean {
  const frame = dropAsides(withoutPolicy(withoutNames(subjectFrame(calmSubject(subject)).replace(CANCELLED_NAME, "$1"))), (p) => CANCEL.test(p), CANCELLED_NOW).join(" ");
  if (germanKind(subject)) return (HAD_TO_CANCEL.test(frame) || (CANCEL.test(frame) && !NOT_CANCELLED.test(frame))) && germanCancelled(subject);
  return CANCEL.test(frame) && !NOT_CANCELLED.test(frame);
}

/** 整封在说取消：真取消了的，还有德文里在申请、被拒、快要取消的（别的语言的这几种，isReturnMail 认得） */
export const aboutCancel = (subject: string | null | undefined): boolean => isCancelMail(subject) || germanKind(subject) === "cancel";

/** 取消信的标题：写了哪样商品；partly = 说的是一部分，不是（或不止是）写出来的那样。 */
export function cancelSubject(subject: string | null | undefined): { name?: string; partly: boolean } {
  const s = calmSubject(subject);
  const german = germanKind(s) !== null;
  const quoted = (german && germanItem(s)) || /[“"「『‘']([^”"」』’'\n]{2,240})/.exec(s)?.[1];
  const name = (quoted ?? (german ? undefined : CANCELLED_NAME.exec(s)?.[2]))?.trim();
  return { ...(name ? { name } : {}), partly: MORE.test(s) || (!name && (german ? isGermanPart(s) : PART.test(s))) };
}
