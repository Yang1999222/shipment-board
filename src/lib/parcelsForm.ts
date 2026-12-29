/** 「包裹和商品」编辑框里的状态（v3.11.0）：字都是人打的原样，存的时候才变成 ParcelsIn。 */
import { carrierKey } from "../../shared/domain/names.ts";
import { checkParcels, HELD_WHY, linesTotal, looseShares, priceText, trackingText, type ParcelIn, type ParcelsIn, type ParcelsView } from "../../shared/domain/parcels.ts";
import { nameKey } from "../../shared/domain/stock.ts";
import { guessCarrier } from "./tracking.ts";

export type ParcelRow = {
  key: string;
  id?: string;
  trackingNo: string;
  carrier: string;
  /** 原来存着的、人写的承运商：单号打到一半认错了，打完认不出，还回到它 */
  own: string;
  /** 这次人自己写了承运商：再改单号也不换掉它 */
  typed: boolean;
  boxed: boolean;
  /** 包裹取消了：不能再往里放东西 */
  off: boolean;
  /** 照发货信加的：没有单号也是在路上 */
  shipped?: boolean;
};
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
  /** 开始改件数那一刻的样子：删空了、打到一半的数，都从它算起，不会把分好的弄丢 */
  from: Record<string, { all: number; put: Record<string, number> }>;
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

/** 有的填了单价、有的没填（写的 0、看不懂的也算没填）：成本只能平均分 */
export function pricesMixed(items: readonly { cancelled: boolean; price: string | null | undefined }[]): boolean {
  const live = items.filter((i) => !i.cancelled);
  const known = live.filter((i) => i.price).length;
  return known > 0 && known < live.length;
}

export function formOf(view: ParcelsView): ParcelsForm {
  const put: ParcelsForm["put"] = {};
  const most = new Map(view.items.filter((i) => !i.cancelled).map((i) => [i.id, i.quantity]));
  // 只有一个包裹时页面上没有「在哪个包裹」可改：以前分多了的，照买的件数
  const cap = (s: { itemId: string; quantity: number }) => (view.parcels.length === 1 ? Math.min(s.quantity, most.get(s.itemId) ?? s.quantity) : s.quantity);
  for (const p of view.parcels) for (const s of p.items) (put[s.itemId] ??= {})[p.id] = cap(s);
  const form: ParcelsForm = {
    amount: plain(view.amount),
    currency: view.currency ?? "",
    prices: Object.fromEntries(view.items.map((i) => [i.id, plain(i.unitPrice)])),
    parcels: view.parcels.map((p) => ({ key: p.id, id: p.id, trackingNo: p.trackingNo ?? "", carrier: p.carrier ?? "", own: p.carrier ?? "", typed: false, boxed: p.boxed, off: p.stage === "cancelled" })),
    counts: Object.fromEntries(view.items.map((i) => [i.id, String(i.quantity)])),
    extra: [],
    put,
    from: {},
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

/** 要不要人选「在哪个包裹」：有几个包裹；只剩一个、可有货没选在里面的（别的包裹删掉了）也要能选。给没有包裹的单加第一个，都在它里面，不用选。 */
export const canPick = (view: ParcelsView, form: ParcelsForm): boolean =>
  form.parcels.length > 1 || (form.parcels.some((p) => p.id && !p.off) && looseShares(view.items, view.parcels).length > 0);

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

/** 第一个包裹（前面的都取消了也算）：商品都在里面；后面加的先空着，由人选 */
export function addParcel(view: ParcelsView, form: ParcelsForm, key: string): ParcelsForm {
  const first = form.parcels.every((p) => p.off);
  return { ...form, parcels: [...form.parcels, { key, trackingNo: "", carrier: "", own: "", typed: false, boxed: false, off: false }], put: first ? { ...form.put, ...allIn(view, key) } : form.put, from: {} };
}

/** 「照信分好」：发货信里说的每个包裹各装什么，先填进表里；看板里还没有的那几个加上。只是填好，存不存由人定。 */
export function takeMailed(view: ParcelsView, form: ParcelsForm, key: () => string): ParcelsForm {
  const parcels = [...form.parcels];
  const put = { ...form.put };
  const said = (view.mailed ?? []).map((m) => {
    if (m.packageId && parcels.some((p) => p.key === m.packageId)) return { box: m.packageId, items: m.items };
    const box = key();
    parcels.push({ key: box, trackingNo: "", carrier: "", own: "", typed: false, boxed: false, off: false, shipped: true });
    return { box, items: m.items };
  });
  for (const id of new Set(said.flatMap((m) => m.items.map((s) => s.itemId)))) put[id] = Object.fromEntries(said.flatMap((m) => m.items.filter((s) => s.itemId === id).map((s) => [m.box, s.quantity])));
  return { ...form, parcels, put, from: {} };
}

/** 去掉刚加、还没存的那个；它里面的东西回到原来的包裹，原来就没定的还是没定 */
export function dropParcel(view: ParcelsView, form: ParcelsForm, key: string): ParcelsForm {
  const parcels = form.parcels.filter((p) => p.key !== key);
  const was = formOf(view).put;
  const loose = new Map(looseShares(view.items, view.parcels).map((s) => [s.itemId, s.quantity]));
  const first = parcels.find((p) => !p.off)?.key;
  const put = Object.fromEntries(
    Object.entries(form.put).map(([item, { [key]: back = 0, ...rest }]) => {
      let left = back;
      for (const p of parcels) {
        const n = Math.min(left, Math.max(0, (was[item]?.[p.key] ?? 0) - (rest[p.key] ?? 0)));
        if (n) rest[p.key] = (rest[p.key] ?? 0) + n;
        left -= n;
      }
      left -= Math.min(left, loose.get(item) ?? 0);
      if (first && left) rest[first] = (rest[first] ?? 0) + left;
      return [item, rest];
    }),
  );
  return { ...form, parcels, put, from: {} };
}

const editRow = (form: ParcelsForm, key: string, change: (p: ParcelRow) => Partial<ParcelRow>): ParcelsForm => ({ ...form, parcels: form.parcels.map((p) => (p.key === key ? { ...p, ...change(p) } : p)) });

/** 改单号时承运商跟着单号认；认不出就用原来写的。人这次自己写了承运商的，不换 */
export const setNumber = (form: ParcelsForm, key: string, trackingNo: string): ParcelsForm =>
  editRow(form, key, (p) => ({ trackingNo, ...(p.typed ? {} : { carrier: guessCarrier(trackingText(trackingNo))?.name || p.own }) }));

export const setCarrier = (form: ParcelsForm, key: string, carrier: string): ParcelsForm => editRow(form, key, () => ({ carrier, own: carrier, typed: carrier.trim() !== "" }));

/** 还能装东西的包裹（取消了的不能） */
const usable = (form: ParcelsForm) => form.parcels.flatMap((p) => (p.off ? [] : [p.key]));
/** 人自己定了这一样在哪：之后改件数从这里算起 */
const place = (form: ParcelsForm, itemId: string, put: Record<string, number>): ParcelsForm => {
  const { [itemId]: _, ...from } = form.from;
  return { ...form, put: { ...form.put, [itemId]: put }, from };
};

/** 一件的：整个挪到那个包裹；空 = 没选包裹 */
export function moveAll(view: ParcelsView, form: ParcelsForm, itemId: string, key: string): ParcelsForm {
  const n = view.items.find((i) => i.id === itemId)?.quantity || 1;
  return place(form, itemId, key ? { [key]: n } : {});
}

/** 改一共几件。都在一个包裹里的还在它里面；分在几个包裹里的，少了从放得最多的那个里拿，多了的等人选。实付不跟着变，差多少下面会写。 */
export function setQuantity(form: ParcelsForm, itemId: string, text: string): ParcelsForm {
  const all = countOf(text);
  const was = form.from[itemId] ?? { all: countOf(form.counts[itemId]), put: form.put[itemId] ?? {} };
  const put = { ...was.put };
  const keys = usable(form);
  const used = keys.filter((k) => put[k]);
  // 本来都在一个包裹里的，加出来的也先放那里；有几件没选在哪的不猜，剩一个包裹也不往里放。删空了的先不动
  const only = used.length === 1 && put[used[0]!]! >= was.all ? used[0] : undefined;
  if (all && only) put[only] = all;
  else if (all) trim(put, keys, all);
  return { ...form, counts: { ...form.counts, [itemId]: text }, put: { ...form.put, [itemId]: put }, from: { ...form.from, [itemId]: was } };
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
  const last = usable(form).at(-1);
  return { ...form, extra: [...form.extra, { key, name: "" }], counts: { ...form.counts, [key]: "1" }, prices: { ...form.prices, [key]: "" }, put: { ...form.put, [key]: last ? { [last]: 1 } : {} } };
}

/** 不加了。实付跟着它加上去的，退回来：别的都没改就是原来的数，改过的是剩下的加起来 */
export function dropItem(view: ParcelsView, form: ParcelsForm, key: string): ParcelsForm {
  const without = <T>(of: Record<string, T>): Record<string, T> => Object.fromEntries(Object.entries(of).filter(([k]) => k !== key));
  const next = { ...form, extra: form.extra.filter((x) => x.key !== key), put: without(form.put), prices: without(form.prices), counts: without(form.counts), from: without(form.from) };
  if (!form.follow) return next;
  const old = formOf(view);
  const as = (f: ParcelsForm) => JSON.stringify(view.items.map((i) => [f.prices[i.id], f.counts[i.id]]));
  if (old.follow && !next.extra.length && as(next) === as(old)) return { ...next, amount: old.amount };
  const total = formTotal(shown(view, next), next);
  return total == null ? next : { ...next, amount: String(total) };
}

/**
 * 几件的：这个包裹里放几件。本来都放好了的，别的包裹跟着让出来、补回去（只有两个包裹时），不用两边都改；
 * 三个以上的，多出来的从放得最多的那个里拿，少了的不猜，写「还有几件没定」。
 */
export function setCount(view: ParcelsView, form: ParcelsForm, itemId: string, key: string, n: number): ParcelsForm {
  const all = view.items.find((i) => i.id === itemId)?.quantity ?? 0;
  const full = placed(form, itemId) >= all;
  const put = { ...form.put[itemId], [key]: Math.min(all, Math.max(0, Math.trunc(n) || 0)) };
  const keys = usable(form);
  if (!keys.includes(key)) return place(form, itemId, put);
  const others = keys.filter((k) => k !== key);
  trim(put, keys, all, key);
  if (full && others.length === 1) put[others[0]!] = all - put[key]!;
  return place(form, itemId, put);
}

/** 放好了几件（取消了的包裹里的不算） */
export const placed = (form: ParcelsForm, itemId: string): number => usable(form).reduce((n, k) => n + (form.put[itemId]?.[k] ?? 0), 0);

/**
 * 保存之前就说：照现在填的存，这样商品有几件挪不出来，还会留在原来的包裹。没有是空字。
 * 和存的时候一个算法（server/services/orders/boxes.ts 的 letGo）：先拿没动过的，上架、卖出、出库、验过货的不动。
 */
export function stayingText(view: ParcelsView, form: ParcelsForm, itemId: string): string {
  const put = form.put[itemId] ?? {};
  const boxes = view.parcels.flatMap((p, i) => {
    const had = p.items.find((s) => s.itemId === itemId)?.quantity ?? 0;
    const held = (p.held ?? []).filter((h) => h.itemId === itemId).map((h) => ({ ...h }));
    return p.stage === "cancelled" ? [] : [{ nth: i + 1, had, out: Math.max(0, had - (put[p.id] ?? 0)), held, free: Math.max(0, had - held.reduce((n, h) => n + h.quantity, 0)) }];
  });
  let loose = Math.max(0, boxes.reduce((n, b) => n + b.had, 0) - placed(form, itemId));
  for (const b of boxes) {
    const n = Math.min(loose, b.out, b.free);
    b.out -= n;
    loose -= n;
  }
  loose = Math.min(loose, countOf(form.counts[itemId]) - placed(form, itemId));
  const held = boxes.flatMap((b) =>
    b.held.flatMap((h) => {
      const n = Math.min(b.out, h.quantity);
      b.out -= n;
      return n ? [{ n, nth: b.nth, why: HELD_WHY[h.why] }] : [];
    }),
  );
  if (loose <= 0 || !held.length) return "";
  // 几个包裹里都有挪不动的、又挪走了其中几件：留下的是哪个包裹里的，存的时候才定
  const unsure = held.length > 1 && held.reduce((n, h) => n + h.n, 0) > loose;
  const text = unsure ? `有 ${loose} 件挪不出来，存了也还留在原来的包裹` : held.map((h) => `有 ${Math.min(h.n, loose)} 件${h.why}，存了也还留在包裹 ${h.nth}`).join("；");
  return `${text}。${usable(form).length > 1 ? "要挪走就直接选另一个包裹。" : ""}`;
}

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
      ...(p.shipped ? { shipped: true } : {}),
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
  const checked = checkParcels({ expectedVersion: view.rowVersion, ...money, ...(counts.length ? { counts } : {}), ...(newItems.length ? { newItems } : {}), ...(prices.length ? { prices } : {}), parcels }, view.items, view.parcels, view.currency);
  if (!checked.ok) return checked;
  const had = new Map(view.parcels.flatMap((p) => p.items.map((s) => [`${s.itemId} ${p.id}`, s.quantity] as const)));
  const moved = view.items.some((i) => form.parcels.some((p) => (form.put[i.id]?.[p.key] ?? 0) !== (had.get(`${i.id} ${p.key}`) ?? 0)));
  return { ok: true, body: { ...checked.value, ...(view.stamp ? { expectedStamp: view.stamp } : {}) }, changed: moved || counts.length > 0 || newItems.length > 0 || prices.length > 0 || Object.keys(money).length > 0 || parcels.some((p) => !p.id || p.trackingNo !== undefined || p.carrier !== undefined) };
}

/**
 * 没存上（别处改过、断网）以后重新读到了 `now`：没动过的换成新的，人改过的留着。
 * 断网时可能其实存进去了：新加的包裹认单号，没单号的认里面装的东西，已经有了就不再加一个。
 * `saved`：要改的都已经在里面了，不用再存。
 */
export function rebase(was: ParcelsView, form: ParcelsForm, now: ParcelsView): { form: ParcelsForm; saved: boolean } {
  const base = formOf(was);
  const next = formOf(now);
  for (const i of now.items) {
    if (form.prices[i.id] !== undefined && form.prices[i.id]!.trim() !== base.prices[i.id]) next.prices[i.id] = form.prices[i.id]!;
    if (!i.cancelled && form.counts[i.id] !== undefined && form.counts[i.id]!.trim() !== base.counts[i.id]) next.counts[i.id] = form.counts[i.id]!;
  }
  /** 补的商品 → 新读到的哪一样：同名的已经有了，就当是它，接着改它的件数、价格 */
  const item = new Map(form.extra.map((x) => [x.key, now.items.find((i) => !i.cancelled && !was.items.some((o) => o.id === i.id) && nameKey(i.name) === nameKey(x.name))?.id ?? x.key]));
  for (const x of form.extra) {
    const id = item.get(x.key)!;
    if (id === x.key) next.extra.push(x);
    if (id === x.key || Number(form.counts[x.key]) !== Number(next.counts[id])) next.counts[id] = form.counts[x.key]!;
    if (id === x.key || (form.prices[x.key]?.trim() && priceText(form.prices[x.key]) !== priceText(next.prices[id]))) next.prices[id] = form.prices[x.key]!;
  }
  if (form.amount.trim() !== base.amount) Object.assign(next, { amount: form.amount, follow: form.follow });
  if (form.currency !== base.currency) next.currency = form.currency;

  const wasRow = new Map(base.parcels.map((p) => [p.key, p]));
  const nowRow = new Map(next.parcels.map((p) => [p.key, p]));
  /** 编辑框里的包裹 → 新读到的哪一个 */
  const to = new Map<string, string>();
  const holds = (put: ParcelsForm["put"], key: string, as: ReadonlyMap<string, string> = new Map()) => JSON.stringify(Object.entries(put).flatMap(([id, of]) => (of[key] ? [[as.get(id) ?? id, of[key]]] : [])).sort());
  for (const p of form.parcels) {
    const old = wasRow.get(p.key);
    if (old) {
      const row = nowRow.get(p.key);
      if (!row) continue;
      to.set(p.key, p.key);
      const newNo = trackingText(p.trackingNo) !== trackingText(old.trackingNo) && trackingText(p.trackingNo) !== trackingText(row.trackingNo);
      const newCarrier = p.carrier.trim() !== old.carrier && carrierKey(p.carrier) !== carrierKey(row.carrier);
      if (newNo) row.trackingNo = p.trackingNo;
      // 单号已经是要改成的那个了：承运商存的时候服务端认过，用它的
      if (newNo || (newCarrier && (p.typed || trackingText(p.trackingNo) === trackingText(old.trackingNo)))) Object.assign(row, { carrier: p.carrier, own: p.own, typed: p.typed });
      continue;
    }
    const no = trackingText(p.trackingNo);
    const taken = new Set(to.values());
    const same = next.parcels.find((r) => r.id && !wasRow.has(r.key) && !taken.has(r.key) && trackingText(r.trackingNo) === no && (no || holds(next.put, r.key) === holds(form.put, p.key, item)));
    if (same) to.set(p.key, same.key);
    else {
      to.set(p.key, p.key);
      next.parcels.push({ ...p });
    }
  }
  const mine = new Map(now.items.map((i) => [i.id, i.id]));
  for (const [key, id] of item) mine.set(id, key);
  for (const [id, key] of mine) {
    if (!form.parcels.some((p) => (form.put[key]?.[p.key] ?? 0) !== (base.put[key]?.[p.key] ?? 0))) continue;
    next.put[id] = {};
    for (const [box, n] of Object.entries(form.put[key] ?? {})) if (to.has(box)) next.put[id]![to.get(box)!] = n;
  }
  const body = bodyOf(now, next);
  return { form: next, saved: body.ok && !body.changed };
}
