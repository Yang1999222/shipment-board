/** 邮件标题里除了商品名以外的字：商品名常带「Noise Cancelling」「Return」这类词，不能拿来判断这封信是干什么的。 */
const QUOTED = /[“"「『‘][^”"」』’\n]*(?:[”"」』’]|$)|(?<![A-Za-z])'[^'\n]*(?:'(?![A-Za-z])|$)/g;
/** 德文的引号是「„…“」「»…«」：结尾那个「“」，在中文里是开头，所以先去掉 */
const GERMAN_QUOTED = /„(?:[^“\n]*“|[^”"\n]*(?:[”"]|$))|»[^«\n]*(?:«|$)/g;
const NAMED = /(Ordered|Shipped|Dispatched|Delivered|Bestellt|Versandt|Versendet|Verschickt|In Zustellung|Zugestellt|Geliefert|Abholbereit|Versuchte Zustellung|Zustellversuch|已订购|已发货|已送达|注文済み|発送済み|配達済み)\s*[:：].*$/i;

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

export function subjectFrame(subject: string | null | undefined): string {
  return dropGermanName(String(subject ?? "").slice(0, MAX).replace(GERMAN_QUOTED, " ")).replace(QUOTED, " ").replace(NAMED, "$1");
}
