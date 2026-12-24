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

/**
 * 同一单里同名、都没有标价和 SKU 的几行，是以前同一样商品从信里读出来几遍：只算一份，按多的那行（库存对账 reconcile.ts 也这么数）。
 * 合成一行返回，repeats 是并进来的那几行。
 */
export function foldRepeats<T extends { id: string; name: string; quantity: number; unitPrice: string | null; sku: string | null }>(rows: readonly T[]): (T & { repeats: string[] })[] {
  const out: (T & { repeats: string[] })[] = [];
  const first = new Map<string, T & { repeats: string[] }>();
  const priced = new Set(rows.filter((r) => r.unitPrice != null || r.sku).map((r) => nameKey(r.name)));
  for (const r of rows) {
    const key = nameKey(r.name);
    const head = first.get(key);
    if (head) {
      head.quantity = Math.max(head.quantity, r.quantity);
      head.repeats.push(r.id);
      continue;
    }
    const row = { ...r, repeats: [] };
    out.push(row);
    if (key && !priced.has(key)) first.set(key, row);
  }
  return out;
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
