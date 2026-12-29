/** 从购物邮件正文里读每件商品的名字、数量、标价（亚马逊各站的格式：「* 商品名 / 数量: 1 / 1,980 JPY」）。 */
import { dropAsides, withoutPolicy } from "./mailAsides.ts";
import { germanCancelled, germanItem, germanKind, HAD_TO_CANCEL, isGermanPart } from "./mailGerman.ts";
import { findTotalAmount, readMoneyLine } from "./money.ts";
import { subjectFrame } from "./mailSubject.ts";
import { calmSubject } from "./mailText.ts";
import { subjectGist, withoutNames } from "./returnMail.ts";
import { normalizeTrackingNo } from "./tracking.ts";

export { isReturnMail } from "./returnMail.ts";

export type MailLine = { name: string; quantity: number; unitPrice?: number; currency?: string };

const QTY_WORD = "(?:数量|數量|個数|Quantity|Qty|Menge|Anzahl)";
/** 名字和数量挤在一行：「* 商品名 数量: 1 1234 JPY」 */
const QTY_TAIL = new RegExp(`^(.*?\\S)\\s+(${QTY_WORD}\\s*[:：]\\s*\\d{1,3}(?!\\d).*)$`, "i");
const QTY_LINE = new RegExp(`^${QTY_WORD}\\s*[:：]\\s*(\\d{1,3})(?!\\d)\\s*(.*)$`, "i");
/** 商品名被折成几行时最多接几行；再多就不是商品名了。 */
const NAME_LINES = 4;
/** 一封信里最多认这么多种商品：真的订单没有这么多，超过的是乱写的信。 */
const ITEMS_MAX = 200;

export function readMailLines(body: string): MailLine[] {
  const lines = body.split("\n").map((l) => l.trim());
  const out: MailLine[] = [];
  for (let i = 0; i < lines.length && out.length < ITEMS_MAX; i++) {
    const head = /^\*\s+(.+)$/.exec(lines[i]!);
    if (!head) continue;
    const tail = QTY_TAIL.exec(head[1]!);
    const name = [tail?.[1] ?? head[1]!];
    let qty = tail ? QTY_LINE.exec(tail[2]!) : null;
    let j = tail ? i : i + 1;
    for (; !tail && j < lines.length && name.length <= NAME_LINES; j++) {
      const l = lines[j]!;
      if (!l) continue;
      qty = QTY_LINE.exec(l);
      if (qty || /^\*\s|https?:/.test(l)) break;
      name.push(l);
    }
    const quantity = Number(qty?.[1]);
    if (!quantity) continue;
    const price = qty![2] ? readMoneyLine(qty![2], true) : readMoneyLine(lines.slice(j + 1, j + 4).find(Boolean) ?? "");
    out.push({ name: name.join(" "), quantity, ...(price ? { unitPrice: price.amount, currency: price.currency } : {}) });
    i = j;
  }
  return unitPrices(merge(out), findTotalAmount(body)?.amount ?? null);
}

/** 同名又同价的几段是同一种商品。 */
function merge(lines: MailLine[]): MailLine[] {
  const seen = new Map<string, MailLine>();
  for (const l of lines) {
    const k = `${itemKey(l.name)}|${l.unitPrice ?? ""}`;
    const had = seen.get(k);
    if (had) had.quantity += l.quantity;
    else seen.set(k, { ...l });
  }
  return [...seen.values()];
}

/** 数量后面的价格一般是单价；加起来更接近合计的那种算法才算数，免得把「3 件共多少」当成单价。 */
function unitPrices(lines: MailLine[], total: number | null): MailLine[] {
  if (total == null || !lines.some((l) => l.quantity > 1 && l.unitPrice != null)) return lines;
  const asUnit = lines.reduce((a, l) => a + (l.unitPrice ?? 0) * l.quantity, 0);
  const asLine = lines.reduce((a, l) => a + (l.unitPrice ?? 0), 0);
  if (Math.abs(total - asUnit) <= Math.abs(total - asLine)) return lines;
  return lines.map((l) => (l.unitPrice == null ? l : { ...l, unitPrice: Math.round((l.unitPrice / l.quantity) * 100) / 100 }));
}

const itemKey = (v: string) => v.normalize("NFKC").toLowerCase().replace(/[\s\p{P}\p{S}]+/gu, "");

/** 是不是同一件商品：邮件标题里的名字常被截断，一个是另一个的开头也算。 */
export const sameItem = (a: string, b: string): boolean => sameKey(itemKey(a), itemKey(b));

function sameKey(x: string, y: string): boolean {
  if (!x || !y) return false;
  return x === y || (Math.min(x.length, y.length) >= 6 && (x.startsWith(y) || y.startsWith(x)));
}

type Row = { name: string; quantity: number; unitPrice: string | number | null };

/**
 * 信里的每样对上单里的哪一行。自动改件数、补标价和「按邮件核对」都按这一条。
 *
 * - 名字一样的先对，再对一个是另一个开头的（标题里的名字常被截断）；不然「保温杯」会占掉「保温杯 蓝色」那一行。
 * - 结果里没有的，是单里没有这一样；null 是有几行都像、分不清，不能当成没有。
 * - pair：两边都只有一样时，名字对不上也当同一样。
 */
export function matchLines<T extends Row, L extends Pick<MailLine, "name" | "quantity" | "unitPrice">>(own: readonly T[], lines: readonly L[], pair = true): Map<L, T | null> {
  const out = new Map<L, T | null>();
  const free = new Set(own);
  const give = (l: L, row: T | undefined) => {
    if (row) out.set(l, row);
    if (row) free.delete(row);
    return Boolean(row);
  };
  const like = (l: L) => [...free].filter((i) => sameItem(i.name, l.name));
  let rest = lines.filter((l) => {
    const key = itemKey(l.name);
    const named = key ? [...free].filter((i) => itemKey(i.name) === key) : [];
    const priced = named.filter((i) => i.unitPrice != null && Number(i.unitPrice) === l.unitPrice);
    const as = (list: T[]) => list.find((i) => i.quantity === l.quantity);
    // 名字、标价都一样的几行没有分别，对哪一行都行
    return !give(l, as(priced) ?? priced[0] ?? as(named) ?? (named.length === 1 ? named[0] : undefined));
  });
  // 对上一样，剩下的就可能只有一行像了：对到没有新的为止
  for (let size = -1; size !== rest.length; ) {
    size = rest.length;
    rest = rest.filter((l) => {
      const hits = like(l);
      return !give(l, hits.length === 1 ? hits[0] : undefined);
    });
  }
  for (const l of rest) {
    if (like(l).length) out.set(l, null);
    else if (pair && lines.length === 1 && own.every((i) => itemKey(i.name) === itemKey(own[0]!.name))) give(l, own[0]);
  }
  return out;
}

/** 一封信里列的商品。confirmed：是下单确认信（列的是整单）；trackingNo：这封信说的包裹；shopParcel：商家自己给这个包裹的编号（shopParcel.ts）；returned：退货、退款、取消、换货的信。 */
export type MailRead = { confirmed: boolean; returned?: boolean; trackingNo?: string | null; shopParcel?: string | null; items: MailLine[] };
/** quantity 是能确定的最少件数；exact 是 false 时可能不止这些，只能往上加，不能据此改少。 */
export type OrderLine = MailLine & { exact: boolean };

const parcelKey = (v: string | null | undefined) => normalizeTrackingNo(String(v ?? "")).replace(/[^A-Za-z0-9]/g, "").toUpperCase();
const longer = (a: string, b: string): string | undefined => (b.length > a.length ? b : a);

/**
 * 每封信说的是哪个包裹，同一个包裹的给一样的记号；看不出的是空的。
 * 商家自己的编号最准；只写了快递单号的，看有没有别的信把两个写在一起。
 */
export function parcelMarks(reads: readonly Pick<MailRead, "trackingNo" | "shopParcel">[]): string[] {
  const shopOf = new Map(reads.flatMap((r) => (r.shopParcel && parcelKey(r.trackingNo) ? [[parcelKey(r.trackingNo), r.shopParcel] as const] : [])));
  return reads.map((r) => {
    const no = parcelKey(r.trackingNo);
    const shop = r.shopParcel || shopOf.get(no);
    return shop ? `shop:${shop}` : no;
  });
}

/**
 * 一单的几封信合起来是哪些商品、各几件。自动建单和「按邮件核对」都按这一条。
 *
 * - 有下单确认信：它列的是整单，只看它；重发的几封取最多的。
 * - 只有发货信：不同包裹的件数相加；同一个包裹发了几封（发出、派送中、签收）取最多的。是不是同一个，看商家自己的编号和快递单号（parcelMarks）。
 * - 两个都没有的信，看不出是另一个包裹还是同一个又发了一封：只当「至少这么多」，exact 是 false。
 *   整单只有这一封信列了这件商品时没有这个问题，照它写的算。
 * - 退货、退款、取消、换货的信也列商品、也带单号，但不是又买的一箱：不看。
 *
 * 传进来的要是这一单收到过的全部信，只传最新一封会少算。
 */
export function orderLinesFromMails(reads: readonly MailRead[], fuller: (a: string, b: string) => string | undefined = longer): OrderLine[] {
  const useful = reads.filter((r) => r.items.length && !r.returned);
  const confirmed = useful.filter((r) => r.confirmed);
  const whole = confirmed.length > 0;
  type Seen = { line: MailLine; key: string; parcels: Map<string, number>; loose: number[] };
  const out: Seen[] = [];
  const marks = whole ? [] : parcelMarks(useful);
  for (const [n, r] of (whole ? confirmed : useful).entries()) {
    // 一封信里的两行是两种商品，不能认成同一种
    const used = new Set<Seen>();
    const parcel = whole ? "order" : marks[n]!;
    for (const l of r.items) {
      const key = itemKey(l.name);
      const free = out.filter((x) => !used.has(x));
      const named = free.filter((x) => x.key === key);
      let hit = named.find((x) => x.line.unitPrice === l.unitPrice) ?? named[0] ?? free.find((x) => sameKey(x.key, key));
      if (!hit) out.push((hit = { line: { ...l }, key, parcels: new Map(), loose: [] }));
      used.add(hit);
      hit.line.name = fuller(hit.line.name, l.name) || hit.line.name;
      hit.key = itemKey(hit.line.name);
      if (hit.line.unitPrice == null && l.unitPrice != null) Object.assign(hit.line, { unitPrice: l.unitPrice, currency: l.currency });
      if (parcel) hit.parcels.set(parcel, Math.max(hit.parcels.get(parcel) ?? 0, l.quantity));
      else hit.loose.push(l.quantity);
    }
  }
  return out.map(({ parcels, loose, line }) => {
    const sure = [...parcels.values()].reduce((n, q) => n + q, 0);
    return { ...line, quantity: Math.max(sure, ...loose), exact: loose.length === 0 || (sure === 0 && loose.length === 1) };
  });
}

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

/** 取消信的标题：写了哪样商品；partly = 说的是一部分，不是（或不止是）写出来的那样。 */
export function cancelSubject(subject: string | null | undefined): { name?: string; partly: boolean } {
  const s = calmSubject(subject);
  const german = germanKind(s) !== null;
  const quoted = (german && germanItem(s)) || /[“"「『‘']([^”"」』’'\n]{2,240})/.exec(s)?.[1];
  const name = (quoted ?? (german ? undefined : CANCELLED_NAME.exec(s)?.[2]))?.trim();
  return { ...(name ? { name } : {}), partly: MORE.test(s) || (!name && (german ? isGermanPart(s) : PART.test(s))) };
}

const LABELLED = new RegExp(`(?<![A-Za-z])${QTY_WORD}\\s*(?:[:：]\\s*)?(\\d{1,3})(?![\\d.,]*\\d)`, "i");
/** 「×2」「x2」要独立成词：网址里的「x7」、网页编码「&#x27;」、尺寸「30×40cm」、型号「X100」都不是数量。 */
const TIMES = /(?:^|[\s)）\]】」』\p{sc=Han}\p{sc=Hira}\p{sc=Kana}])[×✕x][ \t]?(\d{1,3})(?![\p{L}\p{N}.×✕-])/mu;

/** 整段文字里的件数；读不准就不给。网址里的「qty7」「x7」不算。 */
export function findQuantity(raw: string): number | undefined {
  const text = raw.replace(/(?:https?:\/\/|www\.)[^\s<>"]+/gi, " ");
  const n = Number(LABELLED.exec(text)?.[1] ?? TIMES.exec(text)?.[1]);
  return n >= 1 ? n : undefined;
}

const CONFIRMED = /已订购|订单确认|确认订单|ご注文の確認|注文確認|注文済み|\bOrdered\b|order confirm|order of|Bestellbestätigung|Bestellt\b|Ihre Bestellung/i;
/** 「Ihre Bestellung wurde versandt」「Your order of … has been dispatched」是发货信，不是确认信 */
const LATER = /versandt|verschickt|versendet|unterwegs|zugestellt|geliefert|dispatched|shipped|on its way|out for delivery|delivered|発送|出荷|配達|已发货|发货|配送|派送|送达|cancell?ed|storniert|取消|キャンセル|refund|退款|返金|erstattung/i;

/** 标题也写着「你的订单」，但不是下单当时发的：延误、付款没成、退换货、改了什么、发票、催评价、取件、今天送达 */
const NOT_NOW = /\b(?:estimate|update[ds]?|delay(?:ed)?|payment|declined|problem|issue|action required|reminder|replacement|exchange|return|review|feedback|changed?|invoice|receipt|rat(?:e|ing)|how was|did your|question|pick-?up|arriv(?:e[ds]?|ing))\b|verzöger|aktualisier|zahlung|ersatz|umtausch|rücksendung|rückgabe|erinnerung|支払|遅延|遅れ|変更|更新|交換|返品|レビュー|延误|延遲|延迟|付款|支付|换货|換貨|退货|退貨|更新|更改|提醒|评价|rechnung|bewert|abhol|heute|領収書|請求書|受け?取|到着|本日|お届け|发票|發票|收据|评分|取件|自提|收货|今[天日]|到达/i;

/** 下单当时发的那封确认信：收信那天就是下单那天。 */
export const isPlacedNow = (subject: string | null | undefined): boolean => isOrderConfirmation(subject) && !NOT_NOW.test(subjectGist(subject));

/** 下单确认邮件列的是整单；发货邮件可能只列这个包裹里的几件。 */
export function isOrderConfirmation(subject: string | null | undefined): boolean {
  const german = germanKind(subject);
  if (german) return german === "ordered";
  const frame = subjectFrame(calmSubject(subject));
  return CONFIRMED.test(frame) && !LATER.test(frame);
}

const AND_MORE = /(?:另外|其他|ほか|他)\s*(\d{1,3})\s*[件点個]|(\d{1,3})\s+(?:more|other|weitere)/i;
/** 标题写着「另外 2 件」，正文却没列那么多：这封信没写全，不能照它说里面就这几样。 */
export function listsAll(subject: string | null | undefined, items: readonly MailLine[]): boolean {
  const m = AND_MORE.exec(calmSubject(subject));
  return !m || items.reduce((n, l) => n + l.quantity, 0) > Number(m[1] ?? m[2]);
}
