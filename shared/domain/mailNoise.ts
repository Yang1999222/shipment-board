/** 没读出单号的信里，哪些不用人看：广告、只是付了钱的收据。拿不准的一律不算，留在「没认出来」（v3.17.2）。 */

const LEAVE = /unsubscribe|opt[ -]?out of|(?:manage|update|change) (?:your )?(?:e-?mail )?(?:preferences|subscription)|退订|取消订阅|配信(?:停止|解除)|購読(?:解除|停止)|abmelden|abbestellen/i;
/** 说的是你真下过的单、真发出的货、写着单号。广告页脚也有「适用于整单」「订单详情」「退款条款」，那些不算 */
const BOUGHT = new RegExp(
  [
    "\\byour (?:\\w+ ){0,2}(?:order|purchase|parcel|package|shipment|pre-?order)\\b(?! (?:of|over|above|now|today|by|before|with|qualifies|total)\\b)",
    "\\border (?:confirm(?:ed|ation)|received|placed|summary|update)\\b|\\border(?: (?:no|number|id|ref\\w*))?\\.?\\s?[:#]\\s?#?\\w*\\d",
    "\\bthank(?:s| you) for (?:your (?:order|purchase)|ordering|purchasing|buying|shopping)",
    "\\btracking (?:no|number|id|code)\\b|\\b(?:has|have|was|were|been|is) (?:now )?(?:shipped|dispatched|delivered)\\b|\\bon (?:its|the) way\\b|\\bout for delivery\\b",
    "[你您]的?(?:订单|訂單|包裹|快件)|(?:订单|訂單|运单|運單)(?:编号|編號|号|號)|(?:已|成功)(?:下单|下單|付款|发货|發貨|签收|簽收)|感谢[您你]的?(?:订购|购买|惠顾)",
    "ご注文(?:内容|番号|を承|ありがとう)|注文(?:番号|確認)|発送(?:しました|いたしました|のお知らせ)|お届け(?:予定|済み|しました)",
    "\\b(?:deine|ihre) (?:bestellung|lieferung|sendung)\\b|\\bbestell(?:nummer|bestätigung)|\\bversandt\\b",
  ].join("|"),
  "i",
);
const RECEIPT = /\breceipt\b|\binvoice\b|\bpayment (?:received|confirmation|successful)\b|收据|收據|領収書/i;
/** 要寄东西的收据不算：独立站买货也发收据 */
const SENDS = /\bship(?:s|ped|ping|ment)?\b|\bdeliver(?:s|ed|y)?\b|\bdispatch|\btracking\b|\bcourier\b|\bparcel\b|\bpackage\b|发货|發貨|配送|快递|快遞|收货|收貨|運送|発送|お届け|versand|liefer/i;

export type MailNoise = "ad" | "receipt" | null;

/** 只问没读出任何单号的信 */
export function mailNoise(mail: { subject?: string | null; text?: string | null }): MailNoise {
  const subject = String(mail.subject ?? "");
  const all = `${subject}\n${mail.text ?? ""}`;
  if (RECEIPT.test(subject) && !SENDS.test(all)) return "receipt";
  return LEAVE.test(all) && !BOUGHT.test(all) ? "ad" : null;
}
