/**
 * 正文里写明的商品名。写成标签的才算：
 * - 「商品：DEMO」「Item(s): DEMO」「【商品】DEMO」「商品 | DEMO」；名字写在下一行的也算
 * - 「商品」自己在一行开头：「商品 DEMO」
 * - 独占一行的小标题：「注文商品」「Item」，下一行是名字（网页里的表格转成文字是这样）
 * - 后面紧跟着引号：「您的商品“DEMO”已发货」
 *
 * 一句话中间的不算：「收到以下商品后，我们会退款」「以下の商品を受け取り次第」「Once we receive the item below, …」，后面跟的是半句话。
 */
const LABEL = /(?<!件)商品(?:名称|名稱|名|信息|情報|详情|詳細|内容|明细|明細)?|品名|(?<![\p{L}\p{N}])(?<!(?:more|other|this|that|each|per|any|every)\s)items?(?:\(s\))?(?:\s(?:name|title|description))?(?![\p{L}\p{N}])/giu;
/** 「商品1：」「Item #2:」里的序号 */
const ORDINAL = /^\s?[#＃]?\d{1,2}(?=\s?[:：】\]])/;
/** 行首可以有的记号 */
const BULLET = /^[\s\p{P}\p{S}]*$/u;
const OPEN = /[【[（(〔<《]\s?$/;
const CLOSE = /^\s?[】\]）)〕>》]\s?[:：]?/;
const COLON = /^\s{0,3}[:：]/;
/** 行首的「商品 | DEMO」「Item - DEMO」 */
const BAR = /^\s{0,3}(?:[|｜]|[-–—]\s)/;
const QUOTED = /^\s?(?:“([^”\n]{2,240})”|「([^」\n]{2,240})」|『([^』\n]{2,240})』|"([^"\n]{2,240})"|‘([^’\n]{2,240})’)/;
/** 小标题：前面只能有这几个字。「查看更多商品」「为您推荐的商品」下面的不是买的 */
const HEADING = /^[\s\p{P}\p{S}]*(?:(?:ご?(?:注文|購入)|お買い?上げ|お届け|発送|出荷|配送|返品|返金|交換|(?:您|你)?(?:的|订购|購買|购买|买)?|本次|订单|订购|购买|所购|已购|发货|寄出|包裹|退货|退款|换货)(?:の|的|内|中|内の)?|(?:your|the)?\s?(?:order(?:ed)?|purchased|shipped|delivered|returned|refunded|exchanged)?\s?)$/iu;
/** 下一行是别的栏目，或者又是一个标签：「运单号: …」「商品名称：…」 */
const FIELD = /^(?:[^\s:：]{1,12}\s?[:：]|商品|品名|items?(?![\p{L}\p{N}]))/iu;

/** 表头、别的栏目：「商品 数量 价格」「Item Subtotal」 */
const COLUMN = "(?:数量|數量|個数|点数|价格|價格|価格|単価|单价|單價|金额|金額|代金|合计|合計|小计|小計|总价|總價|总额|總額|総額|税|编号|編號|番号|コード|代码|型番|状态|狀態|状態|信息|情報|详情|詳細|明细|明細|quantity|qty|price|unit price|sub ?total|total|amount|number|no|id|sku|asin|jan|url|status|condition|colou?r|size|details?|description|information|ordered|shipped|delivered|returned|refunded|cancell?ed|received)";
const ONLY_COLUMN = new RegExp(`^${COLUMN}\\s*(?:[:：#]|$)`, "i");
const STARTS_COLUMN = new RegExp(`^${COLUMN}(?!\\p{L})`, "iu");
/** 只有数字、钱、件数的不是名字 */
const NO_NAME = /^(?:[\s\d\p{P}\p{S}]|JPY|USD|EUR|GBP|CNY|RMB|円|元|日元|日圆|件|个|個|点|點)*$/iu;
/** 没有冒号的，后面要像个名字：小写英文、助词开头的，带着「我们」「您」「ます」的，是一句话。「iPhone」不算小写 */
const LOWER = /^[a-z]+(?![A-Za-z\d])/;
const SENTENCE = /^(?:を|[がはにでとへもの](?![ぁ-ん])|から|まで|より|について|につき|により|后[，,、]|以后|之后)|我们|我們|您|请|請|将于|將於|将会|會為|会为|如果|如有|即可|正在|まし?た[。.]?$|ます(?:。|\.|$)|です(?:。|\.|$)|ません|ください|\b(?:you|your|we|our|will|please)\b/iu;
/** 下一行开头是这些字的，是接着上一行说的半句话；别的小写开头是牌子：「eufy …」 */
const GOES_ON = /^(?:below|above|listed|shown|within|before|after|until|will|would|can|may|must|should|has|have|had|is|are|was|were|been|and|or|of|for|in|on|at|to|from|by|with|that|which|as|if|when|once|arrives?|arrived|delivered|shipped)\b/;

const MAX = 300;
/** 名字前面的点、星号 */
const DOTS = /^[\s・●■◆◇○▼▶*•|｜–—-]+/u;
/** 下一行；空行、画的横线跳过 */
function lineAfter(lines: readonly string[], i: number): string {
  const next = (lines.slice(i + 1, i + 4).find((l) => /[\p{L}\p{N}]/u.test(l.slice(0, MAX))) ?? "").slice(0, MAX).replace(DOTS, "").trim();
  return FIELD.test(next) || GOES_ON.test(next) || SENTENCE.test(next) ? "" : next;
}

function valueAt(lines: readonly string[], i: number, from: number, to: number): string | undefined {
  const line = lines[i]!;
  const before = line.slice(Math.max(0, from - 20), from);
  const head = from <= 12 && BULLET.test(before);
  const rest = line.slice(to, to + MAX);
  const after = rest.slice(ORDINAL.exec(rest)?.[0].length ?? 0);
  const mark = COLON.exec(after) ?? (OPEN.test(before) ? CLOSE.exec(after) : null) ?? (head ? BAR.exec(after) : null);
  if (mark) {
    const same = after.slice(mark[0].length).trim();
    const value = same || lineAfter(lines, i);
    return value && !ONLY_COLUMN.test(value) && !NO_NAME.test(value) ? value : undefined;
  }
  const quoted = QUOTED.exec(rest)?.slice(1).find(Boolean);
  if (quoted) return NO_NAME.test(quoted) ? undefined : quoted;
  const alone = BULLET.test(rest) && from <= 20 && HEADING.test(before);
  // 中文、日文的字连着写，隔开了才是标签：「商品 DEMO」是，「商品签收后」不是
  if (!alone && !(head && (/^\s/.test(rest) || /^[A-Za-z]/.test(rest)))) return undefined;
  const value = alone ? lineAfter(lines, i) : rest.trim();
  if (!alone && (LOWER.test(value) || SENTENCE.test(value))) return undefined;
  return value && !STARTS_COLUMN.test(value) && !NO_NAME.test(value) ? value : undefined;
}

/** 第一个写明的商品名；到行尾为止，没有再收拾。 */
export function labeledItem(text: string): string | undefined {
  const lines = text.split("\n");
  for (const [i, line] of lines.entries()) {
    for (const m of line.matchAll(LABEL)) {
      const value = valueAt(lines, i, m.index, m.index + m[0].length);
      if (value) return value;
    }
  }
  return undefined;
}
