/** 邮件标题里除了商品名以外的字：商品名常带「Noise Cancelling」「Return」这类词，不能拿来判断这封信是干什么的。 */
const QUOTED = /[“"「『‘][^”"」』’\n]*(?:[”"」』’]|$)|(?<![A-Za-z])'[^'\n]*(?:'(?![A-Za-z])|$)/g;
const NAMED = /(Ordered|Shipped|Dispatched|Delivered|Bestellt|Versandt|Geliefert|已订购|已发货|已送达|注文済み|発送済み|配達済み)\s*[:：].*$/i;

/** 标题没有这么长的，再长只看前面 */
const MAX = 2000;

export function subjectFrame(subject: string | null | undefined): string {
  return String(subject ?? "").slice(0, MAX).replace(QUOTED, " ").replace(NAMED, "$1");
}
