/** 新增订单时一次填几个包裹、几样物品（v3.11.0）：存之前的核对，和要建哪几行商品。页面和服务端用同一份。 */
import { normalizeCurrency } from "../../src/fx/currencyCode.ts";
import { parseCostAmount } from "./costs.ts";
import { isText, MAX_PARCELS, priceText, trackingText, twoCurrencies, wroteCurrency } from "./parcels.ts";
import { nameKey } from "./stock.ts";

const MAX_COUNT = 9999;
const MAX_NAME = 500;

export type NewParcelLine = { name: string; quantity: number; unitPrice: string | null };
export type ParcelFee = { amount: string; currency: string };
/** 核对过的一个包裹；trackingNo 空 = 还没有单号；fee = 另外付的运费 */
export type CheckedParcel = { trackingNo: string | null; carrier: string; items: NewParcelLine[]; fee?: ParcelFee };
export type NewParcelsCheck =
  /** currency：价格里自己写了币种的（「$12」），没写是 null */
  | { ok: true; parcels: CheckedParcel[]; currency: string | null }
  | { ok: false; message: string };

const bad = (message: string): NewParcelsCheck => ({ ok: false, message });
const short = (name: string) => (name.length > 24 ? `${name.slice(0, 24)}…` : name);

/** 运费：没填、填 0 的是 null；币种空着的先空着，等整单的币种定了再补。 */
function readFee(raw: unknown): ParcelFee | null | { error: string } {
  if (raw == null) return null;
  const f = raw as { amount?: unknown; currency?: unknown };
  if (typeof raw !== "object" || !isText(f.amount) || !isText(f.currency)) return { error: "看不懂" };
  const text = String(f.amount ?? "").trim();
  if (/^0*(?:\.0*)?$/.test(text)) return null;
  const amount = priceText(text);
  if (!amount) return { error: "看不出是多少，请只写一个大于 0 的数字" };
  // 存成费用时最多 4 位小数，这里先说，不然存到一半才出错
  if ("error" in parseCostAmount(amount)) return { error: "最多写 4 位小数" };
  const wrote = wroteCurrency(text);
  const picked = f.currency ? normalizeCurrency(String(f.currency)) : null;
  if (f.currency && !picked) return { error: `币种「${String(f.currency).slice(0, 12)}」看不懂` };
  if (wrote && picked && wrote !== picked) return { error: `写的是 ${wrote}，选的是 ${picked}` };
  return { amount, currency: picked ?? wrote ?? "" };
}

/** `currency`：整单选的币种。价格里写着另一种的不收，不然数字会按错的币种算。 */
export function checkNewParcels(input: unknown, currency?: string | null): NewParcelsCheck {
  if (!Array.isArray(input) || !input.length) return bad("没有包裹信息");
  if (input.length > MAX_PARCELS) return bad(`一单最多 ${MAX_PARCELS} 个包裹`);
  const numbers = new Map<string, number>();
  const parcels: CheckedParcel[] = [];
  let said = currency || null;
  let fromPrice: string | null = null;
  for (const [i, p] of (input as Record<string, unknown>[]).entries()) {
    const nth = input.length > 1 ? `第 ${i + 1} 个包裹` : "这一单";
    if (!p || typeof p !== "object") return bad(`${nth}看不懂`);
    if (!isText(p.trackingNo)) return bad(`${nth}的单号要是文字`);
    if (!isText(p.carrier)) return bad(`${nth}的承运商要是文字`);
    const trackingNo = trackingText(p.trackingNo) || null;
    if (trackingNo && trackingNo.length > 80) return bad(`${nth}的单号太长`);
    const other = trackingNo ? numbers.get(trackingNo) : undefined;
    if (other !== undefined) return bad(`第 ${other + 1} 个和${nth}的单号一样，同一个单号只算一个包裹`);
    if (trackingNo) numbers.set(trackingNo, i);

    const items: NewParcelLine[] = [];
    for (const it of (Array.isArray(p.items) ? p.items : []) as Record<string, unknown>[]) {
      const name = typeof it?.name === "string" ? it.name.trim() : "";
      if (!name) return bad(`${nth}还没写物品名称`);
      if (name.length > MAX_NAME) return bad(`${nth}的物品名称太长`);
      const quantity = it.quantity ?? 1;
      if (typeof quantity !== "number" || !Number.isInteger(quantity) || quantity < 1 || quantity > MAX_COUNT) return bad(`${nth}里「${short(name)}」的件数不对，请填 1 到 ${MAX_COUNT} 的整数`);
      const raw = it.unitPrice == null ? "" : String(it.unitPrice);
      const unitPrice = priceText(raw);
      if (unitPrice === undefined) return bad(`${nth}里「${short(name)}」的价格看不出是多少，请只写一个大于 0 的数字`);
      const wrote = wroteCurrency(raw);
      if (wrote && said && wrote !== said) return bad(twoCurrencies(`${nth}里「${short(name)}」的价格`, wrote, said));
      if (wrote) said = fromPrice = wrote;
      // 同一个包裹里写了两遍的合成一行：分成两行，库存会当成记重复了，少算一件
      const same = items.find((x) => nameKey(x.name) === nameKey(name));
      if (!same) items.push({ name, quantity, unitPrice });
      else if (same.unitPrice && unitPrice && Number(same.unitPrice) !== Number(unitPrice)) return bad(`${nth}里「${short(name)}」写了两遍，价格不一样。是两样东西的，名字写得不同再存`);
      else {
        same.quantity += quantity;
        same.unitPrice ??= unitPrice;
      }
    }
    if (!items.length) return bad(`${nth}还没写物品名称`);
    const fee = readFee(p.fee);
    if (fee && "error" in fee) return bad(`${nth}的运费${fee.error}`);
    parcels.push({ trackingNo, carrier: typeof p.carrier === "string" ? p.carrier.trim().slice(0, 80) : "", items, ...(fee ? { fee } : {}) });
  }
  for (const [i, p] of parcels.entries()) {
    if (!p.fee || p.fee.currency) continue;
    if (!said) return bad(`${parcels.length > 1 ? `第 ${i + 1} 个包裹` : "这一单"}的运费还没选币种`);
    p.fee.currency = said;
  }
  return { ok: true, parcels, currency: fromPrice };
}

/** 一行商品，和它在每个包裹里各有几件（parcel：第几个包裹，从 0 数） */
export type NewOrderLine = NewParcelLine & { boxes: { parcel: number; quantity: number }[] };

/** 同一样、同样价的东西分在几个包裹里，是一行、几份分配，和确认信上写的「× 2」对得上；价格不一样的各是一行。 */
export function newOrderLines(parcels: readonly CheckedParcel[]): NewOrderLine[] {
  const lines: NewOrderLine[] = [];
  for (const [parcel, p] of parcels.entries())
    for (const it of p.items) {
      const same = lines.find((l) => nameKey(l.name) === nameKey(it.name) && Number(l.unitPrice) === Number(it.unitPrice));
      if (!same) lines.push({ ...it, boxes: [{ parcel, quantity: it.quantity }] });
      else {
        same.quantity += it.quantity;
        same.boxes.push({ parcel, quantity: it.quantity });
      }
    }
  return lines;
}
