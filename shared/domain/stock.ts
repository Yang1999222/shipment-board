/** v3 库存单位（一件货）的状态和分类（需求 §3.2）。物流位置和销售状态是两条互不影响的线。 */

export type StockPlace = "transit" | "warehouse" | "inhand";
export type SaleState = "unlisted" | "listed" | "sold" | "written_off";
export type StockStatus = StockPlace | "listed" | "sold" | "written_off";

export const PLACE_LABEL: Record<StockPlace, string> = { transit: "在途", warehouse: "在仓", inhand: "在手" };
export const STOCK_STATUS_LABEL: Record<StockStatus, string> = { ...PLACE_LABEL, listed: "已上架", sold: "已卖出", written_off: "已出库" };

export const WRITE_OFF_REASONS = ["丢件", "自用", "报废", "送人", "旧货整理", "其他"] as const;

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
export function nameKey(v: string): string {
  return v.normalize("NFKC").toLowerCase().replace(/\s+/g, " ").trim();
}

export type RepeatRow = { id: string; name: string; quantity: number; unitPrice: string | null; sku: string | null; cancelled?: boolean };
/** 一样商品。repeats：并进来的那几行；priceRow：标价、SKU 记在哪一行（都没有时是它自己）。 */
export type Folded<T> = T & { repeats: string[]; priceRow: string };

/**
 * 同一单里同名的几行，最多只有一行有标价或 SKU 的，是以前同一样商品从信里读出来几遍：只算一份，按多的那行。
 * 库存对账、合并订单、收信、按邮件核对都按这一条，不能各数各的。
 *
 * - 件挂在哪一行下面就用哪一行（`stocked` 大的），不看标价写在哪行：换了行，卖过的件会变成多出来的。
 * - 有两行以上各有标价的，是分开买的几样；没标价的归到编号最小的那行。这时不看件挂在哪行：看了，上架、卖出一件，件数就会跟着变。
 * - 取消了的、件数是 0 的不参加。
 */
export function foldRepeats<T extends RepeatRow>(rows: readonly T[], stocked: (id: string) => number = () => 0): Folded<T>[] {
  const known = (r: T) => r.unitPrice != null || Boolean(r.sku);
  const groups = new Map<string, T[]>();
  for (const r of rows) {
    const key = r.cancelled || r.quantity <= 0 ? r.id : nameKey(r.name);
    groups.set(key, [...(groups.get(key) ?? []), r]);
  }
  const best = (list: T[], by = stocked) => list.reduce((a, b) => (by(b.id) - by(a.id) || Number(known(b)) - Number(known(a)) || (b.id < a.id ? 1 : -1)) > 0 ? b : a);
  return [...groups.values()].flatMap((list) => {
    const priced = list.filter(known);
    const head = priced.length > 1 ? best(priced, () => 0) : best(list);
    const apart = priced.length > 1 ? priced.filter((r) => r !== head) : [];
    const rest = list.filter((r) => r !== head && !apart.includes(r));
    const from = known(head) ? head : (priced[0] ?? head);
    const one = { ...head, quantity: Math.max(head.quantity, ...rest.map((r) => r.quantity)), unitPrice: from.unitPrice, sku: from.sku, repeats: rest.map((r) => r.id), priceRow: from.id };
    return [one, ...apart.map((r) => ({ ...r, repeats: [], priceRow: r.id }))];
  });
}

/** 和这一行是同一样的几行（含它自己）：改名、改件数要一起改。 */
export function repeatsOf(rows: readonly RepeatRow[], id: string): string[] {
  const one = foldRepeats(rows).find((r) => r.id === id || r.repeats.includes(id));
  return one ? [one.id, ...one.repeats] : [id];
}

export type TodoKind = "stale" | "arriving" | "check" | "unlisted" | "unsold" | "toship";
export const TODO_LABEL: Record<TodoKind, string> = {
  stale: "轨迹停更",
  arriving: "今明到货",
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
