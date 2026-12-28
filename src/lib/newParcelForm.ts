/** 新增订单 · 一单几个包裹、几样物品（v3.11.0）：表单里的字怎么变成要存的，和「商品加起来」那一行写什么。 */
import { checkNewParcels, type NewParcelsCheck } from "../../shared/domain/newParcels.ts";
import { linesTotal, priceText, trackingText, type NewParcel } from "../../shared/domain/parcels.ts";
import { parseAmountText } from "../domain/orderInput.ts";
import { formatMoney } from "./ticketTitle.ts";

/** 一样物品的格子，都是人打的原样 */
export type ItemDraft = { itemNote: string; qty: string; price: string };
export const EMPTY_ITEM: ItemDraft = { itemNote: "", qty: "1", price: "" };
/** 一个包裹的格子：第一样物品直接写在上面，第二样起在 more 里 */
export type ParcelDraft = ItemDraft & { trackingNo: string; carrier: string; more: ItemDraft[]; /** 另外付的运费；币种空着跟整单走 */ fee: string; feeCurrency: string };
export const EMPTY_PARCEL: ParcelDraft = { trackingNo: "", carrier: "", ...EMPTY_ITEM, more: [], fee: "", feeCurrency: "" };
/** 一个包裹里最多写几样 */
export const MAX_NEW_ITEMS = 50;

export const itemsOf = (p: ItemDraft & { more: ItemDraft[] }): ItemDraft[] => [{ itemNote: p.itemNote, qty: p.qty, price: p.price }, ...p.more];
/** 换掉一个包裹里的物品；至少留一样 */
export const withItems = ([first = EMPTY_ITEM, ...more]: readonly ItemDraft[]): ItemDraft & { more: ItemDraft[] } => ({ ...first, more });

/** 填过字没有（件数默认的 1 不算）。 */
export const itemTyped = (it: ItemDraft) => Boolean(it.itemNote.trim() || it.price.trim()) || !["", "1"].includes(it.qty.trim());
export const parcelTyped = (p: ParcelDraft) => Boolean(p.trackingNo.trim() || p.carrier.trim() || p.fee.trim()) || itemsOf(p).some(itemTyped);

const countOf = (qty: string) => (qty.trim() ? Number(qty) : 1);
const allItems = (list: readonly ParcelDraft[]) => list.flatMap(itemsOf);

/** 格子里的字 → 核对过的几个包裹；哪个不对写明是第几个。 */
export function readParcels(list: readonly ParcelDraft[], currency?: string | null): NewParcelsCheck {
  return checkNewParcels(
    list.map((p): NewParcel => ({ trackingNo: p.trackingNo, carrier: p.carrier, ...(p.fee.trim() ? { fee: { amount: p.fee, currency: p.feeCurrency || undefined } } : {}), items: itemsOf(p).map((it) => ({ name: it.itemNote, quantity: countOf(it.qty), unitPrice: it.price })) })),
    currency,
  );
}

/** 这一块的单号和前面第几块一样（从 0 数）；没有是 -1。 */
export function sameNumberAt(list: readonly ParcelDraft[], i: number): number {
  const no = trackingText(list[i]?.trackingNo);
  return no ? list.findIndex((p, j) => j < i && trackingText(p.trackingNo) === no) : -1;
}

/** 每件都填了价的，加起来是多少；有没填的、看不出的是 null。 */
export const parcelsTotal = (list: readonly ParcelDraft[]): number | null => linesTotal(allItems(list).map((it) => ({ quantity: countOf(it.qty), unitPrice: priceText(it.price) })));

/** 买了几件的，这一样一共多少钱；只有一件、没填价、看不出的是 null。 */
export function itemTotal(it: ItemDraft): number | null {
  return countOf(it.qty) > 1 ? linesTotal([{ quantity: countOf(it.qty), unitPrice: priceText(it.price) }]) : null;
}

/** 价格没填的是哪几样 */
function noPrice(list: readonly ParcelDraft[]): string | null {
  const blank = (it: ItemDraft) => !it.price.trim();
  const items = allItems(list);
  if (!items.some(blank) || items.every(blank)) return null;
  const nth = (xs: readonly ItemDraft[]) => xs.flatMap((it, i) => (blank(it) ? [i + 1] : [])).join("、");
  if (list.length === 1) return `第 ${nth(items)} 样没填价格`;
  return list.every((p) => !p.more.length) ? `第 ${nth(items)} 个包裹没填价格` : `有 ${items.filter(blank).length} 样没填价格`;
}

/** 「商品加起来」那一行。只提醒，不拦。没什么可说的是 null。 */
export function totalNote(list: readonly ParcelDraft[], amount: string, currency: string): { text: string; warn: boolean } | null {
  // 价格、件数写得看不出的，写成别的币种的，那一格下面自己会说
  const odd = (it: ItemDraft) => {
    const wrote = parseAmountText(it.price)?.currency;
    return priceText(it.price) === undefined || !(countOf(it.qty) >= 1) || Boolean(wrote && wrote !== currency);
  };
  if (allItems(list).some(odd)) return null;
  const typed = amount.trim();
  const paid = typed ? parseAmountText(typed) : null;
  if (typed && !paid) return null;
  const money = (n: number) => formatMoney(n, currency);
  const total = parcelsTotal(list);
  if (total == null) {
    const who = noPrice(list);
    return who ? { warn: true, text: paid ? `${who}，成本先按件数平分整单实付` : `${who}，加不出整单多少钱` } : null;
  }
  if (!paid) return { warn: false, text: `没填整单实付，会按商品加起来的 ${money(total)} 存${currency ? "" : "（还没选币种）"}` };
  const gap = Math.round((Number(paid.amount) - total) * 100) / 100;
  if (!gap) return { warn: false, text: `商品加起来 ${money(total)}，和整单实付一样` };
  return { warn: true, text: `商品加起来 ${money(total)}，整单实付 ${money(Number(paid.amount))}，实付${gap > 0 ? "多" : "少"} ${money(Math.abs(gap))}。有运费、优惠的话正常，照样能存` };
}
