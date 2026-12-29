/** 邮件标题里除了商品名以外的字：商品名常带「Noise Cancelling」「Return」这类词，不能拿来判断这封信是干什么的。 */
const QUOTED = /[“"「『‘][^”"」』’\n]*(?:[”"」』’]|$)|(?<![A-Za-z])'[^'\n]*(?:'(?![A-Za-z])|$)/g;
/**
 * 德文的引号是「„…“」「»…«」：结尾那个「“」，在中文里是开头，所以先去掉。
 * 别的引号里面的不动，留给 QUOTED：商品名截短了，「„」「»」常只剩半边，不能从那里一直吃到最后。
 */
const GERMAN_QUOTED = /"[^"\n]*"|“[^”\n]*”|「[^」\n]*」|『[^』\n]*』|‘[^’\n]*’|„(?:[^“\n]*“|[^”"\n]*(?:[”"]|$))|»[^«\n]*«/g;
const dropGermanQuotes = (text: string): string => text.replace(GERMAN_QUOTED, (q) => (/^[„»]/.test(q) ? " " : q));
const NAMED = /(Ordered|Shipped|Dispatched|Delivered|Bestellt|Versandt|Versendet|Verschickt|In Zustellung|Zugestellt|Geliefert|Abholbereit|Versuchte Zustellung|Zustellversuch|已订购|已发货|已送达|注文済み|発送済み|配達済み)(?:\s\d{1,3}\sitems?)?\s*[:：].*$/i;

/** 标题没有这么长的，再长只看前面 */
const MAX = 2000;

/** 「Ihre Amazon.de Bestellung von 商品名 wurde versandt」：商品名没有引号，到最后一个动词为止 */
const GERMAN_OF = /^(.{0,40}?(?<!\p{L})Ihre (?:Amazon\.de[- ])?Bestellung (?:von|über))\s(?!")(.*)$/iu;
const GERMAN_VERBS = [" wurde ", " ist ", " wird ", " konnte ", " kann ", " verspätet "];
function dropGermanName(text: string): string {
  const m = GERMAN_OF.exec(text);
  if (!m) return text;
  const at = Math.max(...GERMAN_VERBS.map((v) => ` ${m[2]}`.lastIndexOf(v)));
  return at < 0 ? m[1]! : `${m[1]}${` ${m[2]}`.slice(at)}`;
}

/** 只去掉引号里的商品名；「Shipped:」后面的还在 */
export const unquoted = (subject: string | null | undefined): string => dropGermanName(dropGermanQuotes(String(subject ?? "").slice(0, MAX))).replace(QUOTED, " ");

export function subjectFrame(subject: string | null | undefined): string {
  return unquoted(subject).replace(NAMED, "$1");
}
