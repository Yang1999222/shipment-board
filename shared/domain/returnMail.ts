/**
 * 退货、退款、换货、取消的信。只看标题：正文里「30 天内可以退货」「未发货前可取消」这类话，确认信、发货信也有。
 *
 * 要不要建单看它，所以宁可少认：
 * - 商品名里的字不算：「Your Replacement Filter has shipped」「ご注文の発送：交換用フィルター」「Versandt: Ersatzfilter」。
 * - 顺口提到的不算：「Order confirmed | Free returns」「订单确认（7天无理由退货）」（mailAsides.ts）。
 */
import { BREAK, dropAsides, dropPolicy, USUAL } from "./mailAsides.ts";
import { GERMAN_RETURN, GERMAN_RETURN_DONE, germanKind, isGermanSwap } from "./mailGerman.ts";
import { subjectFrame, unquoted } from "./mailSubject.ts";
import { calmSubject } from "./mailText.ts";

/** 核实队列里的原因：退货、退款、换货的信，看板里没有这一单 */
export const RETURN_NO_ORDER = "return_no_order";

const STOP = "\\s*(?:$|[^\\p{L}\\p{N}\\s])";
/** 说的就是退货、退款、换货、取消。return、replacement、exchange 后面要到头了，或者跟着这些字，不然是商品名 */
const SURE = new RegExp([
  "\\brefund(?:s|ed|ing)?\\b",
  `\\breturn(?:s|ed|ing)?(?:(?=${STOP})|(?=\\s+(?:\\d|request|label|mailing|tracking|drop|instruction|authori[sz]|confirm|receipt|received|deadline|reminder|status|update|details?\\b|shipment|package|parcel|items?\\b|order|started|initiated|approved|complete|processed|pick-?up|(?:code|due|your|this|these|it|them)\\b|(?:did|has|have|is|are|was|were|will|can|could)(?:n['’]?t)?\\b)))`,
  `\\b(?:replacement|exchange)s?(?:(?=${STOP})|(?=\\s+(?:order|item|product|shipment|package|parcel|request|confirm|approved|sent|shipped|dispatched|on (?:its|the) way|(?:has|have|is|was|will)\\b)))`,
  `\\bcancel(?:l?ed|l?ing|l?ation|s)?(?:(?=${STOP})|(?=\\s+(?:order|item|request|confirm|(?:your|the|this|an?|has|have|is|was|will|by|for|on|due|from)\\b)))`,
  "返品|返金|代替品|キャンセル",
  `交換(?:(?=${STOP})|(?=商品|品(?!番)|[のをがはにでとや]|リクエスト|依頼|受|申請|手続|対応|完了|処理|済|いただ|希望))`,
  "退货|退貨|退款|退换|退換|退回|换货|換貨|取消",
  `${GERMAN_RETURN}|storniert`,
  "^\\s*return (?:of|for)\\b.*\\b(?:confirmed|received|approved|completed?|processed|accepted)\\b",
].join("|"), "iu");
/** 「Your replacement for DEMO has shipped」「Replacement for your item」；大写的「Your Replacement for DEMO」是商品名 */
const YOURS = /\b[Yy]our (?:return|replacement|exchange) (?:of|for|to|from)\b|\b(?:[Rr]eturn|[Rr]eplacement|[Ee]xchange) (?:of|for) your\b/;
/** 后面跟着别的字的 return、cancel：同一段没说下单、发货的才算，「Your return of DEMO」是，「Your Return Address Stamp has shipped」不是 */
const LIKELY = /\b(?:return(?:s|ed|ing)?|cancel(?:s|l?ed|l?ing|l?ation)?)\b/i;
/** 写明是「你的退货」，或者说了办到哪一步 */
const DONE = new RegExp([
  "\\byour (?:returns?|refunds?|replacement|exchange)\\b(?!\\s+(?:window|policy|period|options?|rights?)\\b)",
  "\\b(?:issued|processed|received|(?<!s\\s)accepted|approved|started|initiated|requested|completed?|confirmed|sent|declined|denied|rejected)\\b|\\b(?:has|have|was|were|is|are) (?:been |being )?(?:refunded|returned|exchanged|cancell?ed)\\b",
  "\\brefund (?:notice|notification|confirmation|receipt)\\b",
  // 单独一段就写「退款」的，说的就是它；单独写「退货」「换货」的多半是顺口
  "^[^\\p{L}\\p{N}]*(?:refunds?|退款|返金)[^\\p{L}\\p{N}]*$",
  // 开门见山的：「Refund for order 77 – your card will be credited」
  "^\\P{L}*(?:(?:partial|full|advance) )?(?:refund|return) (?:of|for|on|to|from)\\b|の(?:ご)?返金\\s*$|返金額|退款金额",
  "受け?付けました|受付(?:完了|済)|完了|受領|受け取りました|承認|しました|済み|返金(?:処理|手続き?)?(?:の|に関する)?(?:お知らせ|通知|ご連絡)",
  "您的(?:退|换货|換貨)|已|批准|通过|通過|收到|完成|成功|到账|退款(?:通知|确认|提醒)",
  GERMAN_RETURN_DONE,
].join("|"), "iu");

/** 「Your Amazon.com order of 商品名 has shipped」：商品名没有引号，到最后一个动词为止 */
const ORDER_OF = /^(.{0,80}?\border of\s)(.*)$/iu;
const VERBS = [" has ", " have ", " is ", " are ", " was ", " were ", " will ", " could "];
const QUIET = /\b(?:noise|echo|sound)[\s-]{1,3}cancel\w*|ノイズ[・\s-]?キャンセル\p{L}*/giu;
function dropNames(text: string): string {
  const m = ORDER_OF.exec(text);
  const rest = m ? ` ${m[2]} ` : "";
  const at = m ? Math.max(...VERBS.map((v) => rest.lastIndexOf(v))) : -1;
  return (m ? `${m[1]}${at < 0 ? "" : rest.slice(at)}` : text).replace(QUIET, " ");
}

const says = (part: string): boolean => SURE.test(part) || YOURS.test(part) || (LIKELY.test(part) && !USUAL.test(part));

/** 冒号前面说的是下单、发货的，后面是商品名；是一句话的（「Delivered: Your return」）另外看 */
const SPOKEN = /^\s*(?:(?:your|our|we|you|it|this)\s|ご|お客様|您|你|我们|我們)/i;
const BACK_FIRST = /^\s*(?:refund(?:s|ed)?\b|returns?(?=\s*$|\s+(?:package|parcel|shipment|items?|request|of|approved|accepted|received|confirmed|requested|started|initiated|processed|completed?)\b)|(?:返品|返金|代替品|交換)(?:$|商品|品(?!番)|[のがを]|済|完了|処理|受付)|(?:退货|退貨|退款|退换货|换货|退回)(?:$|的|包裹|商品|货件|快递|申请|单|已|成功|完成|通知))/i;
function sentences(text: string): string[] {
  let from = 0;
  for (const m of text.matchAll(/[:：]/g)) {
    const label = text.slice(from, m.index);
    if (USUAL.test(label) && !says(label)) {
      const rest = text.slice(m.index + 1);
      return [text.slice(0, m.index), ...(SPOKEN.test(rest) || BACK_FIRST.test(rest) ? [rest] : [])];
    }
    from = m.index + 1;
  }
  return [text];
}

const clean = (sentence: string): string => dropPolicy(dropNames(sentence));
const partsOf = (sentence: string): string[] => dropAsides(clean(sentence), says, DONE);
const gists = (subject: string | null | undefined): string[] => sentences(unquoted(calmSubject(subject))).flatMap(partsOf);

/** 标题去掉引号里的商品名和顺口提到的退货政策；冒号后面的留着：「订单确认：发票已开具」 */
export const subjectGist = (subject: string | null | undefined): string => partsOf(subjectFrame(calmSubject(subject))).join(" ");
/** 只去掉没有引号的商品名 */
export const withoutNames = (frame: string): string => sentences(frame).map(dropNames).join(" ");

/** 退货、退款、取消、换货的信 */
export const isReturnMail = (subject: string | null | undefined): boolean => gists(subject).some(says) || germanKind(subject) === "returned";

/** 退货、退款的信，标题里还有一段说的是正常的发货、送达：「订单已送达，退款已到账」。信里的单号多半是买的那个包裹 */
export const alsoUsual = (subject: string | null | undefined): boolean => clean(sentences(unquoted(calmSubject(subject))).at(-1)!).split(BREAK).some((p) => USUAL.test(p) && !says(p));

const SWAP = /\b(?:replacement|exchange)\b|交換|代替品|换货|換貨/i;
const SENT = /\b(?:shipped|dispatched|sent|arriving|delivered)\b|\bon (?:its|the) way\b|out for delivery|発送|出荷|配達|お届け|已发货|已發貨|已寄出|派送|已送达|已送達|已签收|已簽收/i;
const BACK = /\breturn|返品|退货|退貨|退回/i;
/** 换货寄来的新包裹：信里的单号是要到手的，不是寄回去的 */
export function isExchangeParcel(subject: string | null | undefined): boolean {
  if (germanKind(subject)) return isGermanSwap(calmSubject(subject));
  const gist = gists(subject).join(" ");
  return isReturnMail(subject) && SWAP.test(gist) && SENT.test(gist) && !BACK.test(gist);
}
