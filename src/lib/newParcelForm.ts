/** 新增订单 · 一单几个包裹（v3.11.0）：表单里的字怎么变成要存的，和「商品加起来」那一行写什么。 */
import { checkNewParcels, type NewParcelsCheck } from "../../shared/domain/newParcels.ts";
import { linesTotal, priceText, trackingText, type NewParcel } from "../../shared/domain/parcels.ts";
import { parseAmountText } from "../domain/orderInput.ts";
import { formatMoney } from "./ticketTitle.ts";

/** 一个包裹的格子，都是人打的原样 */
export type ParcelDraft = { trackingNo: string; carrier: string; itemNote: string; qty: string; price: string };
export const EMPTY_PARCEL: ParcelDraft = { trackingNo: "", carrier: "", itemNote: "", qty: "1", price: "" };

/** 填过字没有（件数默认的 1 不算）。 */
export const parcelTyped = (p: ParcelDraft) => [p.trackingNo, p.carrier, p.itemNote, p.price].some((v) => v.trim()) || !["", "1"].includes(p.qty.trim());

const countOf = (qty: string) => (qty.trim() ? Number(qty) : 1);

/** 格子里的字 → 核对过的几个包裹；哪个不对写明是第几个。 */
export function readParcels(list: readonly ParcelDraft[], currency?: string | null): NewParcelsCheck {
  return checkNewParcels(list.map((p): NewParcel => ({ trackingNo: p.trackingNo, carrier: p.carrier, items: [{ name: p.itemNote, quantity: countOf(p.qty), unitPrice: p.price }] })), currency);
}

/** 这一块的单号和前面第几块一样（从 0 数）；没有是 -1。 */
export function sameNumberAt(list: readonly ParcelDraft[], i: number): number {
  const no = trackingText(list[i]?.trackingNo);
  return no ? list.findIndex((p, j) => j < i && trackingText(p.trackingNo) === no) : -1;
}

/** 每件都填了价的，加起来是多少；有没填的、看不出的是 null。 */
export const parcelsTotal = (list: readonly ParcelDraft[]): number | null => linesTotal(list.map((p) => ({ quantity: countOf(p.qty), unitPrice: priceText(p.price) })));

/** 「商品加起来」那一行。只提醒，不拦。没什么可说的是 null。 */
export function totalNote(list: readonly ParcelDraft[], amount: string, currency: string): { text: string; warn: boolean } | null {
  // 价格、件数写得看不出的，写成别的币种的，那一格下面自己会说
  const odd = (p: ParcelDraft) => {
    const wrote = parseAmountText(p.price)?.currency;
    return priceText(p.price) === undefined || !(countOf(p.qty) >= 1) || Boolean(wrote && wrote !== currency);
  };
  if (list.some(odd)) return null;
  const typed = amount.trim();
  const paid = typed ? parseAmountText(typed) : null;
  if (typed && !paid) return null;
  const money = (n: number) => formatMoney(n, currency);
  const total = parcelsTotal(list);
  if (total == null) {
    const missing = list.flatMap((p, i) => (p.price.trim() ? [] : [i + 1]));
    if (missing.length === list.length) return null;
    const who = `第 ${missing.join("、")} 个包裹没填价格`;
    return { warn: true, text: paid ? `${who}，成本先按件数平分整单实付` : `${who}，加不出整单多少钱` };
  }
  if (!paid) return { warn: false, text: `没填整单实付，会按商品加起来的 ${money(total)} 存${currency ? "" : "（还没选币种）"}` };
  const gap = Math.round((Number(paid.amount) - total) * 100) / 100;
  if (!gap) return { warn: false, text: `商品加起来 ${money(total)}，和整单实付一样` };
  return { warn: true, text: `商品加起来 ${money(total)}，整单实付 ${money(Number(paid.amount))}，实付${gap > 0 ? "多" : "少"} ${money(Math.abs(gap))}。有运费、优惠的话正常，照样能存` };
}
