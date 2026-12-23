/** 一次记一批卖出：同一单同款合成一行，读每行填的数，算合计和利润。金额一律是分。 */
import type { StockUnitView } from "../contracts/stock.ts";
import { feeFromRate, saleProfit, toCents } from "./costing.ts";
import { readAmount } from "./orderPaste.ts";
import { groupBy, nameKey } from "./stock.ts";

const MAX = 99_999_999_999;

/** 成交价；看不懂、不大于 0 返回 null。「49,99」是 49.99，不会读成 4999。 */
export function readPrice(raw: string): number | null {
  const c = toCents(readAmount(raw, "CNY"));
  return c == null || c > MAX ? null : c;
}
/** 手续费、运费：空的是 null，0 可以，看不懂是 undefined。 */
export function readFee(raw: string): number | null | undefined {
  const s = raw.normalize("NFKC").trim();
  if (!s) return null;
  return /^[¥]?0+([.,]0{1,2})?$/.test(s) ? 0 : (readPrice(s) ?? undefined);
}

export type SellGroup = { key: string; units: StockUnitView[] };
const PLACE = { inhand: 0, warehouse: 1, transit: 2 } as const;

/** 同一单同款合成一行。只卖其中几件时先记在手的，再按第几件。 */
export function groupForSale(units: readonly StockUnitView[]): SellGroup[] {
  return groupBy(units, (u) => `${u.orderId} ${nameKey(u.name)}`).map((g) => ({
    key: `${g[0]!.orderId} ${nameKey(g[0]!.name)}`,
    units: [...g].sort((a, b) => PLACE[a.place] - PLACE[b.place] || a.seq - b.seq),
  }));
}

/** 一行填的内容，都是原样文字。count 没动过是 undefined。 */
export type SellRowDraft = { count?: string; price: string; fee: string; ship: string };
export type SellField = "count" | "price" | "fee" | "ship";
export type SellLine =
  | { kind: "blank" }
  | { kind: "bad"; field: SellField; message: string }
  | {
      kind: "ok"; units: StockUnitView[];
      /** 每件的 */
      price: number; fee: number; /** 手填了手续费 */ feeTyped: boolean; ship: number;
      /** 有成本的那几件的利润；costed = 有几件算得出 */
      profit: number; costed: number;
    };

/** 没填卖价的行是 blank，不保存。allByDefault：件数没动过时当作全卖了；否则要用户自己填。 */
export function readSellLine(g: SellGroup, d: SellRowDraft | undefined, opts: { shipped: boolean; feeRate: string | null | undefined; allByDefault: boolean }): SellLine {
  if (!d?.price.trim()) return { kind: "blank" };
  const bad = (field: SellField, message: string): SellLine => ({ kind: "bad", field, message });
  const n = g.units.length;
  const text = n === 1 ? "1" : (d.count ?? (opts.allByDefault ? String(n) : "")).normalize("NFKC").trim();
  if (!text) return bad("count", "填一下卖了几件");
  const count = /^\d{1,4}$/.test(text) ? Number(text) : 0;
  if (count < 1 || count > n) return bad("count", `件数填 1 到 ${n}`);
  const price = readPrice(d.price);
  if (price == null) return bad("price", "看不懂这个卖价，比如 128 或 128.50");
  const typed = readFee(d.fee);
  if (typed === undefined) return bad("fee", "看不懂手续费，比如 1.28；不填按渠道费率算");
  const ship = opts.shipped ? readFee(d.ship) : 0;
  if (ship === undefined) return bad("ship", "看不懂运费，比如 8");
  const fee = typed ?? feeFromRate(price, opts.feeRate);
  const units = g.units.slice(0, count);
  const profits = units.map((u) => saleProfit({ status: "expected", price, platformFee: fee, shippingFee: ship ?? 0, costs: [toCents(u.cost?.total)] })).filter((p) => p != null);
  return { kind: "ok", units, price, fee, feeTyped: typed != null, ship: ship ?? 0, profit: profits.reduce((a, b) => a + b, 0), costed: profits.length };
}
