/**
 * 一单几个包裹（v3.11.0）：一个订单号下面，每个包裹各记各的单号和承运商，装着哪几件、每件多少钱。
 * 页面和服务端用同一份检查。「哪件在哪个包裹」存在 order_item_allocations，库存、费用分摊照它算。
 */
import { normalizeCurrency } from "../../src/fx/currencyCode.ts";
import { parseAmountText } from "../../src/domain/orderInput.ts";
import { nameKey } from "./stock.ts";

/** 一个包裹里装了哪几件 */
export type ParcelShare = { itemId: string; quantity: number };
export type ParcelIn = {
  /** 已有的包裹；没有 = 新加的 */
  id?: string;
  /** 空 = 还没有单号（待填单号）；已有的包裹不带这一项 = 不改 */
  trackingNo?: string;
  /** 空 = 按单号认 */
  carrier?: string;
  /** 新加的、发货信里说已经发了的：没有单号也算在路上 */
  shipped?: boolean;
  items: ParcelShare[];
};
/** 发货信里说的一个包裹。packageId：看板里的哪一个，null = 还没有；day：信是哪天来的 */
export type MailedBox = { packageId: string | null; day: string; items: ParcelShare[] };
/** PUT /api/orders/:id/parcels */
export type ParcelsIn = {
  /** 打开时订单的版本；对不上说明别处改过，不存 */
  expectedVersion?: number;
  /** ParcelsView 的 stamp */
  expectedStamp?: string;
  /** 订单实付；不带 = 不改，null = 清空 */
  amount?: string | null;
  currency?: string | null;
  /** 只列改了件数的 */
  counts?: { itemId: string; quantity: number }[];
  /** 补登记的商品；key 是页面起的临时编号，parcels 里用它写在哪个包裹 */
  newItems?: { key: string; name: string; quantity: number; unitPrice?: string | null }[];
  /** 只列改了价的：这一样一件多少钱；null = 清空 */
  prices?: { itemId: string; unitPrice: string | null }[];
  /** 这一单的全部包裹。没列到的已有包裹保持原样，不删 */
  parcels: ParcelIn[];
};
/** POST /api/orders 的 parcels：新增订单时一次填几个包裹，每个包裹自己的商品 */
export type NewParcel = { trackingNo?: string; carrier?: string; /** 另外付的运费，存成这个包裹的转运费；币种空着跟整单走 */ fee?: { amount: string; currency?: string }; items: { name: string; quantity?: number; unitPrice?: string }[] };

export const MAX_PARCELS = 20;
/** 「添加包裹」一次最多填几样商品 */
export const MAX_PACKAGE_GOODS = 20;
const MAX_ITEMS = 50;
const MAX_COUNT = 9999;

export type ParcelItem = { id: string; name: string; quantity: number; cancelled?: boolean };
type Bad = { ok: false; message: string };
const bad = (message: string): Bad => ({ ok: false, message });
const short = (name: string) => (name.length > 24 ? `${name.slice(0, 24)}…` : name);
export const trackingText = (v: unknown) => String(v ?? "").trim().replace(/\s+/g, "").toUpperCase();

/** 包裹取消了：里面以前分的不算，库存也不算在它里面 */
const gone = (p: { stage?: string }) => p.stage === "cancelled";

/** 单价：正数，最多 4 位小数；空 = 清空。看不懂返回 undefined。 */
export function priceText(v: string | null | undefined): string | null | undefined {
  const t = String(v ?? "").trim();
  if (!t) return null;
  const amount = parseAmountText(t)?.amount;
  return amount && Number(amount) > 0 && Number(amount) < 1e12 ? amount : undefined;
}

/** 价格、实付里自己写着币种的（「$12」）；没写是 null */
export const wroteCurrency = (v: unknown): string | null => (typeof v === "string" ? (parseAmountText(v)?.currency ?? null) : null);
export const twoCurrencies = (what: string, wrote: string, said: string) => `${what}写的是 ${wrote}，这一单是 ${said}，一单只能用一种币种`;
/** 单号、承运商、价格：文字，或者没有 */
export const isText = (v: unknown) => v == null || typeof v === "string";

/**
 * 存之前核对：件数对得上、单号不重复、包裹和商品都是这一单的、只用一种币种。
 * `items` 是这一单的全部商品行，`packages` 是已经挂着的包裹，`currency` 是这一单现在的币种。
 */
export function checkParcels(input: ParcelsIn, items: readonly ParcelItem[], packages: readonly { id: string; stage?: string }[], currency?: string | null): { ok: true; value: ParcelsIn } | Bad {
  const itemOf = new Map(items.map((i) => [i.id, i]));
  const mine = new Map(packages.map((p) => [p.id, p]));
  const list = Array.isArray(input?.parcels) ? input.parcels : null;
  if (!list) return bad("没有包裹信息");
  // 早就有二十多个的，还能改别的，只是不能再加
  const fresh = list.filter((p) => !p?.id).length;
  if (fresh && mine.size + fresh > MAX_PARCELS) return bad(`一单最多 ${MAX_PARCELS} 个包裹`);
  const okCount = (n: number) => Number.isInteger(n) && n >= 1 && n <= MAX_COUNT;
  if (input.counts != null && !Array.isArray(input.counts)) return bad("件数看不懂");
  if (input.newItems != null && !Array.isArray(input.newItems)) return bad("新加的商品看不懂");
  const counts: NonNullable<ParcelsIn["counts"]> = [];
  for (const c of input.counts ?? []) {
    const item = itemOf.get(String(c?.itemId ?? ""));
    if (!item) return bad("有一样商品已经不在这一单里，刷新看看");
    const quantity = Number(c.quantity);
    if (item.cancelled) return bad(`「${short(item.name)}」已经取消了，件数改不了`);
    if (counts.some((x) => x.itemId === item.id)) return bad(`「${short(item.name)}」的件数写了两遍`);
    if (!okCount(quantity)) return bad(`「${short(item.name)}」的件数不对，请填 1 到 ${MAX_COUNT} 的整数`);
    itemOf.set(item.id, { ...item, quantity });
    counts.push({ itemId: item.id, quantity });
  }
  const newItems: NonNullable<ParcelsIn["newItems"]> = [];
  if ((input.newItems?.length ?? 0) + items.length > MAX_ITEMS && input.newItems?.length) return bad(`一单最多 ${MAX_ITEMS} 样商品`);
  for (const n of input.newItems ?? []) {
    if (!isText(n?.name) || !isText(n?.unitPrice)) return bad("新加的商品看不懂");
    const key = String(n?.key ?? "");
    const name = String(n?.name ?? "").trim().slice(0, 500);
    const quantity = Number(n?.quantity);
    if (!name) return bad("新加的商品还没写名字");
    if (!key || itemOf.has(key)) return bad(`「${short(name)}」没加上，刷新后再试`);
    // 同名的两行会被当成记重复了，只算一份
    if ([...itemOf.values()].some((i) => !i.cancelled && nameKey(i.name) === nameKey(name))) return bad(`「${short(name)}」这一单里已经有了，改它的件数就行；是两样东西的，名字写得不同`);
    if (!okCount(quantity)) return bad(`「${short(name)}」的件数不对，请填 1 到 ${MAX_COUNT} 的整数`);
    const unitPrice = priceText(n.unitPrice);
    if (unitPrice === undefined) return bad(`「${short(name)}」的价格看不出是多少，请只写一个大于 0 的数字`);
    itemOf.set(key, { id: key, name, quantity });
    newItems.push({ key, name, quantity, unitPrice });
  }
  const numbers = new Map<string, number>();
  const seen = new Set<string>();
  const sums = new Map<string, number>();
  const parcels: ParcelIn[] = [];
  for (const [i, p] of list.entries()) {
    if (!p || typeof p !== "object" || !isText(p.trackingNo) || !isText(p.carrier) || (p.items != null && !Array.isArray(p.items))) return bad(`第 ${i + 1} 个包裹看不懂`);
    const id = p.id ? String(p.id) : undefined;
    if (id && !mine.has(id)) return bad(`第 ${i + 1} 个包裹已经不在这一单里，刷新看看`);
    if (id && seen.has(id)) return bad(`第 ${i + 1} 个包裹写了两遍`);
    if (id) seen.add(id);
    const trackingNo = p.trackingNo === undefined ? undefined : trackingText(p.trackingNo);
    if (trackingNo && trackingNo.length > 80) return bad(`第 ${i + 1} 个包裹的单号太长`);
    if (trackingNo) {
      const other = numbers.get(trackingNo);
      if (other != null) return bad(`第 ${other + 1} 个和第 ${i + 1} 个包裹的单号一样，同一个单号只算一个包裹`);
      numbers.set(trackingNo, i);
    }
    const shares: ParcelShare[] = [];
    for (const s of p.items ?? []) {
      const item = itemOf.get(String(s?.itemId ?? ""));
      const quantity = Number(s?.quantity);
      if (!item) return bad("有一样商品已经不在这一单里，刷新看看");
      if (!Number.isInteger(quantity) || quantity < 0) return bad(`「${short(item.name)}」的件数不对`);
      if (!quantity) continue;
      // 取消了的包裹里以前分的，不占件数：货不在它里面了
      if (!id || !gone(mine.get(id)!)) sums.set(item.id, (sums.get(item.id) ?? 0) + quantity);
      const same = shares.find((x) => x.itemId === item.id);
      if (same) same.quantity += quantity;
      else shares.push({ itemId: item.id, quantity });
    }
    const carrier = p.carrier === undefined ? undefined : String(p.carrier).trim().slice(0, 80);
    parcels.push({ ...(id ? { id } : {}), ...(trackingNo === undefined ? {} : { trackingNo }), ...(carrier === undefined ? {} : { carrier }), ...(!id && p.shipped === true ? { shipped: true } : {}), items: shares });
  }
  for (const [id, n] of sums) {
    const item = itemOf.get(id)!;
    // 取消了的不算库存，页面上也不列出来改：以前分多了的不拦
    if (n > item.quantity && !item.cancelled) return bad(`「${short(item.name)}」一共 ${item.quantity} 件，分到包裹里的有 ${n} 件`);
  }
  const out: ParcelsIn = { parcels };
  if (input.expectedVersion !== undefined) out.expectedVersion = Number(input.expectedVersion);
  if (input.currency !== undefined) {
    const picked = input.currency ? normalizeCurrency(String(input.currency)) : null;
    if (input.currency && !picked) return bad(`币种「${String(input.currency).slice(0, 12)}」看不懂`);
    out.currency = picked;
  }
  /** 这一单用哪种币种。没定的，跟着价格里写的走；写着别的，数字会按错的币种算，不存 */
  let said = out.currency === undefined ? (normalizeCurrency(currency) ?? (currency || null)) : out.currency;
  const clash = (what: string, v: unknown): Bad | null => {
    const wrote = wroteCurrency(v);
    if (!wrote || wrote === said) return null;
    if (said) return bad(twoCurrencies(what, wrote, said));
    said = out.currency = wrote;
    return null;
  };
  if (input.amount !== undefined) {
    const amount = priceText(input.amount);
    if (amount === undefined) return bad("订单实付看不出是多少，请只写一个大于 0 的数字");
    const two = clash("订单实付", input.amount);
    if (two) return two;
    out.amount = amount;
  }
  for (const n of newItems) {
    const two = clash(`「${short(n.name)}」的价格`, input.newItems!.find((x) => x.key === n.key)!.unitPrice);
    if (two) return two;
  }
  if (input.prices != null && !Array.isArray(input.prices)) return bad("价格看不懂");
  const prices: NonNullable<ParcelsIn["prices"]> = [];
  for (const p of input.prices ?? []) {
    const item = itemOf.get(String(p?.itemId ?? ""));
    if (!item) return bad("有一样商品已经不在这一单里，刷新看看");
    const unitPrice = priceText(p.unitPrice);
    if (unitPrice === undefined) return bad(`「${short(item.name)}」的价格看不出是多少，请只写一个大于 0 的数字`);
    const two = clash(`「${short(item.name)}」的价格`, p.unitPrice);
    if (two) return two;
    prices.push({ itemId: item.id, unitPrice });
  }
  if (counts.length) out.counts = counts;
  if (newItems.length) out.newItems = newItems;
  if (prices.length) out.prices = prices;
  return { ok: true, value: out };
}

/** 单价 × 件数加起来；有一样没填价就是 null（取消了的不算）。 */
export function linesTotal(lines: readonly { quantity: number; unitPrice: string | number | null | undefined; cancelled?: boolean }[]): number | null {
  let cents = 0;
  let any = false;
  for (const l of lines) {
    if (l.cancelled) continue;
    const price = l.unitPrice == null || l.unitPrice === "" ? NaN : Number(l.unitPrice);
    if (!(price > 0)) return null;
    any = true;
    cents += Math.round(price * 100) * l.quantity;
  }
  return any ? cents / 100 : null;
}

/**
 * 「这一单分过包裹」的记号，存在 order_items.raw 里：分配跟着包裹删光以后，靠它知道分过（orders/boxes.ts 写）。
 * 里面是订单编号：合并时商品换到别的单上，就不算数了，拆开回来又算数。旧版不认，也不影响。
 */
export const isSplit = (raw: unknown, orderId: string): boolean => (raw as { split?: unknown } | null)?.split === orderId;

/** 这一件已经到手、上架或卖出：没写进分配，也不挪它。 */
export const staysPut = (u: { saleState: string; receivedAt: unknown }): boolean => u.saleState !== "unlisted" || Boolean(u.receivedAt);

/**
 * 没写进分配的货在哪个包裹里，null = 不知道。库存对账（stock/reconcile.ts）和「包裹和商品」卡片（orders/parcels.ts）都按这一条。
 *
 * - 整单从没分过（`split` 是 false）：只有一个没取消的包裹，就都在它里面；有几个，不知道在哪个。
 * - 分过的：没分到的就是不知道在哪，不跟着剩下的那个包裹走。不然删掉一个包裹，没到的货会变成「在手」。
 * - `sat`：不能挪的件（staysPut）原来坐在哪个包裹。分过的单，它们留在原处。
 */
export function looseParcel(o: { split: boolean; live: readonly string[]; sat?: string | null }): string | null {
  if (!o.split) return o.live.length === 1 ? o.live[0]! : null;
  return o.sat && o.live.includes(o.sat) ? o.sat : null;
}

/**
 * 这个包裹上的费用现在分给这一单的谁，和对账（stock/reconcile.ts）同一条规则：
 *
 * - own：里面的几件；loose：不知道里面是哪几件，先按没选包裹的几件分；none：一件都没有，记着但没进成本。
 * - rest：包裹取消了，按这一单剩下的货一起分，不看它们选了哪个包裹。不然货都选好了，花掉的钱就从成本里不见了。
 * - off：整单取消了，哪一件都不算。
 * - others、offOthers：和别的单共用，都分给了那边的货；offOthers 是这一单取消了。
 */
export type FeeGoesTo = "own" | "loose" | "none" | "rest" | "off" | "others" | "offOthers";
export function feeGoesTo(view: Pick<ParcelsView, "items" | "parcels" | "cancelled">, packageId: string): FeeGoesTo | null {
  const own = view.parcels.find((p) => p.id === packageId);
  if (!own || !view.items.length) return null;
  if (view.cancelled || view.items.every((i) => i.cancelled)) return own.others ? "offOthers" : "off";
  if (gone(own)) return "rest";
  // 里面只剩取消了的那几样，当作没有货
  const has = own.items.some((s) => !view.items.find((i) => i.id === s.itemId)?.cancelled);
  if (has) return "own";
  if (own.others === "in") return "others";
  return looseShares(view.items, view.parcels).length ? "loose" : own.others ? "others" : "none";
}

/** 运单详情「税费和转运费」里的那句话。分给里面几件的，不用说 */
export const FEE_HINT: Record<Exclude<FeeGoesTo, "own">, string> = {
  loose: "还没选这个包裹里是哪几件，先按这一单没选包裹的几件一起分。在「包裹和商品」里选好，会自动重新分。",
  none: "这个包裹里还没有货，这笔钱记着，但没算进哪一件的成本。在「包裹和商品」里选好里面是哪几件，就会算进去。",
  rest: "这个包裹已经取消，记在它上面的费用按这一单剩下的货一起分。",
  off: "这一单已经取消，记在这里的费用没算进哪一件的成本。",
  others: "这个包裹和别的单共用，记在它上面的费用现在都分给了别的单的货。这一单的货也在里面的话，在「包裹和商品」里选好，会自动重新分。",
  offOthers: "这一单已经取消，记在这里的费用都分给了共用这个包裹的别的单的货。",
};

export const HELD_WHY: Record<HeldShare["why"], string> = { sold: "已经卖出", written_off: "已经出库", listed: "已经上架", checked: "验过货了" };

/** 存完写在卡片上的话：人改成「没选包裹」、却还在原来那个包裹里的，一样一句。`opened` 是打开时的样子，`now` 是存完的。 */
export function stayedText(opened: Pick<ParcelsView, "items">, body: Pick<ParcelsIn, "parcels">, now: Pick<ParcelsView, "items" | "parcels">): string[] {
  const live = now.parcels.filter((p) => !gone(p)).length;
  return now.parcels.flatMap((p, i) => {
    const asked = body.parcels.find((x) => x.id === p.id);
    return p.items.flatMap((s) => {
      const name = now.items.find((x) => x.id === s.itemId)?.name;
      if (!asked || !name || !opened.items.some((x) => x.id === s.itemId)) return [];
      let more = s.quantity - asked.items.reduce((n, a) => (a.itemId === s.itemId ? n + a.quantity : n), 0);
      return (p.held ?? []).flatMap((h) => {
        const n = h.itemId === s.itemId ? Math.min(more, h.quantity) : 0;
        if (n <= 0) return [];
        more -= n;
        return [`「${short(name)}」有 ${n} 件${HELD_WHY[h.why]}，还留在包裹 ${i + 1}。${live > 1 ? "要挪走就直接选另一个包裹。" : ""}`];
      });
    });
  });
}

/** GET /api/orders/:id/parcels：「包裹和商品」卡片要的全部 */
export type ParcelLine = { id: string; name: string; quantity: number; unitPrice: string | null; cancelled: boolean };
/** 改成「没选包裹」也挪不走的几件，和为什么 */
export type HeldShare = ParcelShare & { why: "sold" | "written_off" | "listed" | "checked" };
export type ParcelView = {
  id: string;
  trackingNo: string | null;
  carrier: string | null;
  stage: string;
  /** 在合箱里发出的：单号跟着箱子走，这里不能改 */
  boxed: boolean;
  items: ParcelShare[];
  /** 装着的里头挪不走的；没有就不带 */
  held?: HeldShare[];
  /** 和别的单共用时，那边的货：in = 有几件在这个包裹里；share = 没在里面，费用也分得到（那边没选包裹的，或者这个包裹取消了）。没有就不带 */
  others?: "in" | "share";
  /** 几个都在等单号时，能分清是哪一个的几样；没有就不带 */
  marks?: ParcelMarks;
};
/** costLines：记过的费用，按名字对看不到钱的角色整个不给（contracts/stock.ts 的 COST_KEYS）；lines：到货方式、转运商、入仓重量 */
export type ParcelMarks = { costLines?: string[]; lines: string[] };
export type ParcelsView = { orderId: string; rowVersion: number; amount: string | null; currency: string | null; items: ParcelLine[]; parcels: ParcelView[]; /** 还没送到的有几个：取消的、合箱里并走了的不算 */ waiting: number; /** 整单取消了；没取消就不带 */ cancelled?: true; /** 打开时看到的商品、件数、分法、单号：存的时候带回来，对不上就是别处改过（删包裹、解绑、商品分配不改订单版本号） */ stamp?: string; /** 发货信里说的包裹比看板里的多、或者还没选里面是什么，又说不准哪个是哪个的：列出来给人核对（mailParcels.ts 的 mailedBoxes） */ mailed?: MailedBox[] };

type Packed = readonly { stage?: string; items: readonly ParcelShare[] }[];
const packedOf = (itemId: string, parcels: Packed) => parcels.reduce((n, p) => n + (gone(p) ? 0 : p.items.reduce((m, s) => (s.itemId === itemId ? m + s.quantity : m), 0)), 0);

/** 还没定在哪个包裹的：每样剩几件（取消了的商品不算；装在取消了的包裹里的，等于没定）。 */
export function looseShares(items: readonly ParcelLine[], parcels: Packed): ParcelShare[] {
  return items.flatMap((it) => {
    const packed = packedOf(it.id, parcels);
    return !it.cancelled && it.quantity > packed ? [{ itemId: it.id, quantity: it.quantity - packed }] : [];
  });
}

/** 分到包裹里的比买的还多：每样多了几件（按邮件把 3 件改成 2 件、原来分的 2 + 1 没动，就会这样）。取消了的商品、包裹不算。 */
export function overShares(items: readonly ParcelLine[], parcels: Packed): ParcelShare[] {
  return items.flatMap((it) => {
    const over = packedOf(it.id, parcels) - it.quantity;
    return !it.cancelled && over > 0 ? [{ itemId: it.id, quantity: over }] : [];
  });
}

/** 几个包裹各有几样，每个都有的那几样分不清谁是谁，去掉。 */
export function onlyApart(lists: readonly (readonly string[])[]): string[][] {
  return lists.map((list) => list.filter((x) => !lists.every((other) => other.includes(x))));
}

const MANY = 5;
/**
 * 说不准是 `ids` 里的哪一个包裹：各自差在哪，一个包裹一行（前后也换行），编号和卡片上的一样。看不出差别的返回空的。
 * money：看不看得到金额；看不到的只说记过费用。
 */
export function whichBoxText(view: Pick<ParcelsView, "items" | "parcels">, ids: readonly string[], money: boolean): string {
  const some = view.parcels.flatMap((p, i) => (ids.includes(p.id) ? [{ ...p, n: i + 1 }] : []));
  const differ = (of: (p: ParcelView) => string) => new Set(some.map(of)).size > 1;
  const inside = differ((p) => p.items.map((s) => `${s.itemId} ${s.quantity}`).sort().join());
  const carriers = differ((p) => p.carrier ?? "");
  const holds = ({ items: [first, ...more] }: ParcelView) => {
    const name = view.items.find((i) => i.id === first?.itemId)?.name;
    if (!first || !name) return "还没选商品";
    return `装着「${name.length > 14 ? `${name.slice(0, 14)}…` : name}」×${first.quantity}${more.length ? ` 等 ${more.length + 1} 样` : ""}`;
  };
  const parts = onlyApart(some.map((p) => [
    ...(inside ? [holds(p)] : []),
    ...(carriers && p.carrier ? [`写着${p.carrier}`] : []),
    ...(money ? (p.marks?.costLines ?? []) : p.marks?.costLines?.length ? ["记过费用"] : []),
    ...(p.marks?.lines ?? []),
  ]));
  if (!parts.some((list) => list.length)) return "";
  const said = some.slice(0, MANY).map((p, i) => `包裹 ${p.n}：${parts[i]!.join("，") || "没记这些"}`);
  return `\n${[...said, ...(some.length > MANY ? [`还有 ${some.length - MANY} 个`] : [])].join("\n")}\n`;
}
