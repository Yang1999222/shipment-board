/** v3 库存单位（一件货）的状态和分类（需求 §3.2）。物流位置和销售状态是两条互不影响的线。 */
import { memoText } from "./memo.ts";

export type StockPlace = "transit" | "warehouse" | "inhand";
export type SaleState = "unlisted" | "listed" | "sold" | "written_off";
export type StockStatus = StockPlace | "listed" | "sold" | "written_off";

export const PLACE_LABEL: Record<StockPlace, string> = { transit: "在途", warehouse: "在仓", inhand: "在手" };
export const STOCK_STATUS_LABEL: Record<StockStatus, string> = { ...PLACE_LABEL, listed: "已上架", sold: "已卖出", written_off: "已出库" };

export const WRITE_OFF_REASONS = ["丢件", "自用", "报废", "送人", "退回商家", "旧货整理", "其他"] as const;

/** 页面上显示的那一个状态：已卖出、已出库优先，其次已上架，再次是位置。 */
export function stockStatus(place: StockPlace, sale: SaleState): StockStatus {
  return sale === "unlisted" ? place : sale;
}

/** 占用资金：没卖出、没出库的都算；订单取消、数量改少后多出来的不算。 */
export function holdsMoney(u: { saleState: SaleState; surplus?: boolean }): boolean {
  return !u.surplus && (u.saleState === "unlisted" || u.saleState === "listed");
}

const PLACE_OF_STAGE: Record<string, StockPlace> = { at_warehouse: "warehouse", delivered: "inhand" };
export function placeOfStage(stage: string | null | undefined): StockPlace {
  return PLACE_OF_STAGE[stage ?? ""] ?? "transit";
}

/** 几个包裹里分不清在哪个：按最慢的算，免得货没到就说在手。 */
const PLACE_RANK: Record<StockPlace, number> = { transit: 0, warehouse: 1, inhand: 2 };
export function slowestPlace(places: readonly StockPlace[]): StockPlace | null {
  return places.reduce<StockPlace | null>((a, b) => (a == null || PLACE_RANK[b] < PLACE_RANK[a] ? b : a), null);
}

/** 商家编码前缀：看买自哪一站。 */
export function skuPrefix(platform: string | null | undefined): string {
  const p = (platform ?? "").toLowerCase();
  if (/co\.jp|日亚/.test(p)) return "JP";
  if (/\.de\b|德亚/.test(p)) return "DE";
  if (/co\.uk|英亚/.test(p)) return "UK";
  if (/amazon\.com|美亚/.test(p)) return "US";
  return "XX";
}

/** JP2412-031：站点 + 年月（北京时间）+ 当月第几个。 */
export function skuCode(prefix: string, day: string, seq: number): string {
  return `${prefix}${day.slice(2, 4)}${day.slice(5, 7)}-${String(seq).padStart(3, "0")}`;
}

/** 商家编码比较：全角半角、大小写、空格、横线写法不同都算同一个。 */
export function skuKey(v: unknown): string {
  return String(v ?? "").normalize("NFKC").toUpperCase().replace(/[‐-―−]/g, "-").replace(/\s+/g, "");
}

/** 同款判断用的名字。 */
export const nameKey = memoText((v) => v.normalize("NFKC").toLowerCase().replace(/\s+/g, " ").trim());

/** 一行里有几件装在这个包裹里 */
export type BoxShare = { packageId: string; quantity: number };
/**
 * boxes：这一行分到了哪些包裹，没分配过是空的；apart：记过「分开买」（true）、「不是分开买」（false）的记号没有（isApart），没记过是 null。
 * 两样都由服务端的 withBoxes 补上。
 */
export type RepeatRow = { id: string; name: string; quantity: number; unitPrice: string | null; sku: string | null; cancelled?: boolean; boxes: readonly BoxShare[]; apart: boolean | null };
/** 「分开买」的记号存在 order_items.raw 里：包裹删掉、并掉以后分配没了，靠它才知道这几行不是重复读出来的。旧版不认，也不影响。 */
export const isApart = (raw: unknown): boolean | null => {
  const v = (raw as { apart?: unknown } | null)?.apart;
  return typeof v === "boolean" ? v : null;
};
/**
 * 一样商品。repeats：并进来的那几行；priceRow：标价、SKU 记在哪一行（都没有时是它自己）。
 * lent：分开买的几行里这行没写价，算成本时先借同名那行的标价；没有可借的是空。只借来算，不写进这一行。
 */
export type Folded<T> = T & { repeats: string[]; priceRow: string; lent: string | null };

/**
 * 同名的几行里，各自分到包裹的那几行是分开买的吗：是就返回它们，不是返回空的。
 * 信里重复读出来的行没有分配。一份货拆成几个包裹、分配记在了几行上的，加起来不会比一份多，照旧是一份。
 * 有两行以上记过「分开买」的，不再从分配推：有记号的和分到了包裹的都是。只剩一行有记号，说明不了什么。
 * 记过「不是分开买」的，分到了包裹也不算。
 */
function sentApart<T extends RepeatRow>(rows: readonly T[]): T[] {
  const sent = rows.filter((r) => r.apart || (r.boxes.length && r.apart !== false));
  if (rows.filter((r) => r.apart).length > 1) return sent;
  if (sent.length < 2) return [];
  const packed = sent.flatMap((r) => r.boxes).reduce((n, b) => n + b.quantity, 0);
  if (packed <= Math.max(...rows.map((r) => r.quantity))) return [];
  const meet = (a: T, b: T) => a.boxes.some((x) => b.boxes.some((y) => y.packageId === x.packageId));
  return sent.some((a) => sent.some((b) => !meet(a, b))) ? sent : [];
}

/** 同一样商品的几行放一起；取消了的、件数是 0 的各是各的。 */
function sameNamed<T extends RepeatRow>(rows: readonly T[]): T[][] {
  return groupBy(rows, (r) => (r.cancelled || r.quantity <= 0 ? r.id : nameKey(r.name)));
}

/** 一单里现在靠分配、记号认出是分开买的那几行。取消了的也看：以后可能改回来。 */
function apartRows(rows: readonly RepeatRow[]): string[] {
  return [...new Set([rows, rows.map((r) => ({ ...r, cancelled: false }))].flatMap((all) => sameNamed(all).flatMap((list) => sentApart(list).map((r) => r.id))))];
}

/**
 * 分配要变成 `after` 那样、件数要变成 `count` 那样了，不是人重新分的：是不是分开买的照现在的算，要给哪几行记上什么。
 * 现在算分开买的都记上；现在不算、少了几个包裹反倒像分开买的，记上「不是」。
 */
export function apartMarks<T extends RepeatRow>(rows: readonly T[], after: (r: T) => readonly BoxShare[], count: (r: T) => number = (r) => r.quantity): Map<string, boolean> {
  const now = new Set(apartRows(rows));
  const marked = rows.map((r) => ({ ...r, boxes: after(r), quantity: count(r), apart: now.has(r.id) || r.apart }));
  const old = new Map(rows.map((r) => [r.id, r.apart]));
  return new Map([...[...now].map((id) => [id, true] as const), ...apartRows(marked).filter((id) => !now.has(id)).map((id) => [id, false] as const)].filter(([id, v]) => old.get(id) !== v));
}

/** 有记号，可是没有它、光看现在的分配和标价，件数也一样算的那几行：包裹都回来了，记号用不着了。同名的几行一起看。 */
export function spareMarks(rows: readonly RepeatRow[]): string[] {
  const counted = (list: readonly RepeatRow[]) => JSON.stringify([list, list.map((r) => ({ ...r, cancelled: false }))].map((all) => foldRepeats(all).map((r) => [r.id, r.quantity, r.repeats])));
  return groupBy(rows, (r) => nameKey(r.name)).flatMap((list) => {
    const marked = list.filter((r) => r.apart !== null);
    const same = marked.length && counted(list) === counted(list.map((r) => ({ ...r, apart: null })));
    return same ? marked.map((r) => r.id) : [];
  });
}

/**
 * 同一单里同名的几行，最多只有一行有标价或 SKU 的，是以前同一样商品从信里读出来几遍：只算一份，按多的那行。
 * 库存对账、合并订单、收信、按邮件核对都按这一条，不能各数各的。
 *
 * - 件挂在哪一行下面就用哪一行（`stocked` 大的），不看标价写在哪行：换了行，卖过的件会变成多出来的。
 * - 有两行以上各有标价的，是分开买的几样；记过「分开买」的，或者分到了不同包裹、装进去的比一份还多的几行（sentApart）也是。
 *   剩下的归到编号最小的那行。这时不看件挂在哪行：看了，上架、卖出一件，件数就会跟着变。
 * - 取消了的、件数是 0 的不参加。
 */
export function foldRepeats<T extends RepeatRow>(rows: readonly T[], stocked: (id: string) => number = () => 0): Folded<T>[] {
  const known = (r: T) => r.unitPrice != null || Boolean(r.sku);
  const best = (list: T[]) => list.reduce((a, b) => (stocked(b.id) - stocked(a.id) || Number(known(b)) - Number(known(a)) || (b.id < a.id ? 1 : -1)) > 0 ? b : a);
  return sameNamed(rows).flatMap((list) => {
    if (list.length < 2) return list.map((r) => ({ ...r, repeats: [], priceRow: r.id, lent: null }));
    const priced = list.filter(known);
    const sent = sentApart(list);
    const each = priced.length > 1 ? list.filter((r) => known(r) || sent.includes(r)) : sent;
    const head = each.length ? each.reduce((a, b) => (b.id < a.id ? b : a)) : best(list);
    const apart = each.filter((r) => r !== head);
    const rest = list.filter((r) => r !== head && !apart.includes(r));
    const from = known(head) ? head : (rest.find(known) ?? head);
    const lender = each.filter((r) => r.unitPrice != null).sort((a, b) => (a.id < b.id ? -1 : 1))[0];
    const lent = (r: T) => (known(r) ? null : (lender?.unitPrice ?? null));
    const one = { ...head, quantity: Math.max(head.quantity, ...rest.map((r) => r.quantity)), unitPrice: from.unitPrice, sku: from.sku, repeats: rest.map((r) => r.id), priceRow: from.id, lent: lent(from) };
    return [one, ...apart.map((r) => ({ ...r, repeats: [], priceRow: r.id, lent: lent(r) }))];
  });
}

/** 和这一行一起改名的几行（含它自己）。不看分到了哪些包裹、有没有记号：是不是分开买的，都还是同一样商品。 */
export function repeatsOf(rows: readonly Omit<RepeatRow, "boxes" | "apart">[], id: string): string[] {
  const one = foldRepeats(rows.map((r) => ({ ...r, boxes: [], apart: null }))).find((r) => r.id === id || r.repeats.includes(id));
  return one ? [one.id, ...one.repeats] : [id];
}

/** needs = 转运商、快递来信或包裹轨迹要你办的事（资料、凭证、申报、税费），不是库存里的货；number = 发货了、还没填单号的包裹 */
export type TodoKind = "needs" | "number" | "stale" | "arriving" | "place" | "check" | "unlisted" | "unsold" | "toship";
export const TODO_LABEL: Record<TodoKind, string> = {
  needs: "要你办的",
  number: "等填单号",
  stale: "轨迹停更",
  arriving: "今明到货",
  place: "没选包裹",
  check: "待验货",
  unlisted: "到手未上架",
  unsold: "压货",
  toship: "已卖出待发货",
};

/** 两个北京日期差几天（b − a）。 */
export function dayDiff(a: string, b: string): number {
  return Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000);
}

/** 按键分组，顺序不变。 */
export function groupBy<T>(list: readonly T[], key: (x: T) => string): T[][] {
  const m = new Map<string, T[]>();
  for (const x of list) {
    const k = key(x);
    const g = m.get(k);
    if (g) g.push(x);
    else m.set(k, [x]);
  }
  return [...m.values()];
}
