/** 「包裹和商品」编辑框里的状态（v3.11.0）：字都是人打的原样，存的时候才变成 ParcelsIn。 */
import { checkParcels, linesTotal, priceText, trackingText, type ParcelIn, type ParcelsIn, type ParcelsView } from "../../shared/domain/parcels.ts";
import { guessCarrier } from "./tracking.ts";

export type ParcelRow = { key: string; id?: string; trackingNo: string; carrier: string; boxed: boolean };
export type ParcelsForm = {
  amount: string;
  currency: string;
  /** 每样一件多少钱 */
  prices: Record<string, string>;
  parcels: ParcelRow[];
  /** 每样几件，打的原样 */
  counts: Record<string, string>;
  /** 补登记的商品：名字在这里，件数、价格、在哪个包裹和别的商品一样按 key 记 */
  extra: { key: string; name: string }[];
  /** 每样在每个包裹里几件：put[商品][包裹的 key] */
  put: Record<string, Record<string, number>>;
  /** 实付跟着单价走：本来就等于加起来的数（或空着）、人没单独改过实付 */
  follow: boolean;
};

/** "400.0000" → "400"；空的是空字 */
export const plain = (v: string | null | undefined): string => (v == null || v === "" ? "" : Number.isFinite(Number(v)) ? String(Number(v)) : v);
const same = (a: number, b: number) => Math.abs(a - b) < 0.005;

/** 按现在填的单价加起来；有一样没填、看不懂就是 null */
export function formTotal(view: ParcelsView, form: ParcelsForm): number | null {
  return linesTotal(view.items.map((i) => ({ quantity: i.quantity, cancelled: i.cancelled, unitPrice: priceText(form.prices[i.id]) })));
}

/** 实付和商品加起来差多少；算不出是 null */
export function amountGap(view: ParcelsView, form: ParcelsForm): number | null {
  const total = formTotal(view, form);
  const amount = priceText(form.amount);
  if (total == null || amount == null) return null;
  const gap = Math.round((Number(amount) - total) * 100) / 100;
  return same(gap, 0) ? 0 : gap;
}

/** 有的填了单价、有的没填：成本只能平均分 */
export function pricesMixed(items: readonly { cancelled: boolean; price: string | null | undefined }[]): boolean {
  const live = items.filter((i) => !i.cancelled);
  const known = live.filter((i) => i.price).length;
  return known > 0 && known < live.length;
}

export function formOf(view: ParcelsView): ParcelsForm {
  const put: ParcelsForm["put"] = {};
  for (const p of view.parcels) for (const s of p.items) (put[s.itemId] ??= {})[p.id] = s.quantity;
  const form: ParcelsForm = {
    amount: plain(view.amount),
    currency: view.currency ?? "",
    prices: Object.fromEntries(view.items.map((i) => [i.id, plain(i.unitPrice)])),
    parcels: view.parcels.map((p) => ({ key: p.id, id: p.id, trackingNo: p.trackingNo ?? "", carrier: p.carrier ?? "", boxed: p.boxed })),
    counts: Object.fromEntries(view.items.map((i) => [i.id, String(i.quantity)])),
    extra: [],
    put,
    follow: false,
  };
  return { ...form, follow: !form.amount || amountGap(view, form) === 0 };
}

const countOf = (text: string | undefined) => Math.max(0, Math.trunc(Number(text)) || 0);

/** 现在填着的样子：件数用打的，补登记的商品排在后面。下面这些函数、页面都拿它当 view 用。 */
export function shown(view: ParcelsView, form: ParcelsForm): ParcelsView {
  return {
    ...view,
    items: [
      ...view.items.map((i) => (i.cancelled ? i : { ...i, quantity: countOf(form.counts[i.id]) })),
      ...form.extra.map((x) => ({ id: x.key, name: x.name, quantity: countOf(form.counts[x.key]), unitPrice: null, cancelled: false })),
    ],
  };
}

const allIn = (view: ParcelsView, key: string): ParcelsForm["put"] => Object.fromEntries(view.items.filter((i) => !i.cancelled).map((i) => [i.id, { [key]: i.quantity }]));

export function setPrice(view: ParcelsView, form: ParcelsForm, itemId: string, text: string): ParcelsForm {
  const next = { ...form, prices: { ...form.prices, [itemId]: text } };
  const total = formTotal(view, next);
  return next.follow && total != null ? { ...next, amount: String(total) } : next;
}

/** 「按商品加起来」：实付改成加起来的数，之后再改单价也跟着走 */
export function takeTotal(view: ParcelsView, form: ParcelsForm): ParcelsForm {
  const total = formTotal(view, form);
  return total == null ? form : { ...form, amount: String(total), follow: true };
}

/** 第一个包裹：商品都在里面；后面加的先空着，由人选 */
export function addParcel(view: ParcelsView, form: ParcelsForm, key: string): ParcelsForm {
  return { ...form, parcels: [...form.parcels, { key, trackingNo: "", carrier: "", boxed: false }], put: form.parcels.length ? form.put : allIn(view, key) };
}

/** 去掉刚加、还没存的那个；它里面的东西回到第一个包裹 */
export function dropParcel(form: ParcelsForm, key: string): ParcelsForm {
  const parcels = form.parcels.filter((p) => p.key !== key);
  const first = parcels[0]?.key;
  const put = Object.fromEntries(
    Object.entries(form.put).map(([item, { [key]: back = 0, ...rest }]) => [item, first && back ? { ...rest, [first]: (rest[first] ?? 0) + back } : rest]),
  );
  return { ...form, parcels, put };
}

/** 改单号时承运商跟着单号认；认不出就留着原来写的 */
export function setNumber(form: ParcelsForm, key: string, trackingNo: string): ParcelsForm {
  const guess = guessCarrier(trackingText(trackingNo))?.name;
  return { ...form, parcels: form.parcels.map((p) => (p.key === key ? { ...p, trackingNo, carrier: guess || p.carrier } : p)) };
}

/** 一件的：整个挪到那个包裹；空 = 还没定 */
export function moveAll(view: ParcelsView, form: ParcelsForm, itemId: string, key: string): ParcelsForm {
  const n = view.items.find((i) => i.id === itemId)?.quantity ?? 0;
  return { ...form, put: { ...form.put, [itemId]: key ? { [key]: n } : {} } };
}

/** 改一共几件。都在一个包裹里的还在它里面；分在几个包裹里的，少了从放得最多的那个里拿，多了的等人选。实付不跟着变，差多少下面会写。 */
export function setQuantity(form: ParcelsForm, itemId: string, text: string): ParcelsForm {
  const all = countOf(text);
  const put = { ...form.put[itemId] };
  const keys = form.parcels.map((p) => p.key);
  // 本来都在一个包裹里的，加出来的也先放那里
  const only = keys.filter((k) => put[k]);
  if (only.length === 1 && placed(form, itemId) >= countOf(form.counts[itemId])) put[only[0]!] = all;
  else if (keys.length === 1) put[keys[0]!] = all;
  else trim(put, keys, all);
  return { ...form, counts: { ...form.counts, [itemId]: text }, put: { ...form.put, [itemId]: put } };
}

/** 放得比件数多的，从最多的那个里往下减 */
function trim(put: Record<string, number>, keys: readonly string[], all: number, keep?: string) {
  const others = keys.filter((k) => k !== keep);
  const sum = () => keys.reduce((x, k) => x + (put[k] ?? 0), 0);
  while (others.length && sum() > all) {
    const most = others.reduce((x, k) => ((put[k] ?? 0) > (put[x] ?? 0) ? k : x));
    if (!put[most]) break;
    put[most] = Math.max(0, put[most] - (sum() - all));
  }
}

/** 补登记一样商品：先放在最后一个包裹里（多半是为它加的） */
export function addItem(form: ParcelsForm, key: string): ParcelsForm {
  const last = form.parcels.at(-1)?.key;
  return { ...form, extra: [...form.extra, { key, name: "" }], counts: { ...form.counts, [key]: "1" }, prices: { ...form.prices, [key]: "" }, put: { ...form.put, [key]: last ? { [last]: 1 } : {} } };
}

export function dropItem(form: ParcelsForm, key: string): ParcelsForm {
  const { [key]: _, ...put } = form.put;
  return { ...form, extra: form.extra.filter((x) => x.key !== key), put };
}

/**
 * 几件的：这个包裹里放几件。本来都放好了的，别的包裹跟着让出来、补回去（只有两个包裹时），不用两边都改；
 * 三个以上的，多出来的从放得最多的那个里拿，少了的不猜，写「还有几件没定」。
 */
export function setCount(view: ParcelsView, form: ParcelsForm, itemId: string, key: string, n: number): ParcelsForm {
  const all = view.items.find((i) => i.id === itemId)?.quantity ?? 0;
  const full = placed(form, itemId) >= all;
  const put = { ...form.put[itemId], [key]: Math.min(all, Math.max(0, Math.trunc(n) || 0)) };
  const others = form.parcels.map((p) => p.key).filter((k) => k !== key);
  trim(put, form.parcels.map((p) => p.key), all, key);
  if (full && others.length === 1) put[others[0]!] = all - put[key]!;
  return { ...form, put: { ...form.put, [itemId]: put } };
}

export const placed = (form: ParcelsForm, itemId: string): number => form.parcels.reduce((n, p) => n + (form.put[itemId]?.[p.key] ?? 0), 0);

/** 要存的内容：只带改了的；不对的说哪里不对。`changed` 是 false 就不用存。 */
export function bodyOf(view: ParcelsView, form: ParcelsForm): { ok: true; body: ParcelsIn; changed: boolean } | { ok: false; message: string } {
  const now = shown(view, form);
  const old = formOf(view);
  const was = new Map(old.parcels.map((p) => [p.key, p]));
  const parcels = form.parcels.map((p): ParcelIn => {
    const o = was.get(p.key);
    const items = now.items.flatMap((i) => (form.put[i.id]?.[p.key] ? [{ itemId: i.id, quantity: form.put[i.id]![p.key]! }] : []));
    return {
      ...(p.id ? { id: p.id } : {}),
      ...(!o || trackingText(o.trackingNo) !== trackingText(p.trackingNo) ? { trackingNo: p.trackingNo } : {}),
      ...(!o || o.carrier !== p.carrier.trim() ? { carrier: p.carrier.trim() } : {}),
      items,
    };
  });
  const prices = view.items.filter((i) => form.prices[i.id]?.trim() !== old.prices[i.id]).map((i) => ({ itemId: i.id, unitPrice: form.prices[i.id] ?? "" }));
  const counts = view.items.filter((i) => !i.cancelled && form.counts[i.id]!.trim() !== String(i.quantity)).map((i) => ({ itemId: i.id, quantity: Number(form.counts[i.id]) }));
  const newItems = form.extra.map((x) => ({ key: x.key, name: x.name, quantity: Number(form.counts[x.key]), unitPrice: form.prices[x.key] ?? "" }));
  const money = {
    ...(form.amount.trim() !== old.amount ? { amount: form.amount } : {}),
    ...(form.currency !== old.currency ? { currency: form.currency || null } : {}),
  };
  const checked = checkParcels({ expectedVersion: view.rowVersion, ...money, ...(counts.length ? { counts } : {}), ...(newItems.length ? { newItems } : {}), ...(prices.length ? { prices } : {}), parcels }, view.items, view.parcels.map((p) => p.id));
  if (!checked.ok) return checked;
  const moved = view.items.some((i) => form.parcels.some((p) => (form.put[i.id]?.[p.key] ?? 0) !== (old.put[i.id]?.[p.key] ?? 0)));
  return { ok: true, body: checked.value, changed: moved || counts.length > 0 || newItems.length > 0 || prices.length > 0 || Object.keys(money).length > 0 || parcels.some((p) => !p.id || p.trackingNo !== undefined || p.carrier !== undefined) };
}
