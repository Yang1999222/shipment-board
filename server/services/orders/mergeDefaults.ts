/**
 * 同一个订单号的几张单，默认哪张留、哪张合进哪张。宁可多留一张，也不能把真买了的东西合没了：
 * - 邮件自动建的，合进手动录的（先找包裹单号一样的，再找商品一样的）；
 * - 都是手动录的（或都是邮件建的），商品一样、又不是各有各的包裹，才算录了两遍；
 *   商品不一样、各有各的单号，或没写商品而金额不同，多半是一个订单买了几样，都留着。
 * 纯函数。
 */
import { sameItem } from "../../../shared/domain/mailItems.ts";
import { nameKey } from "../../../shared/domain/stock.ts";

export type Side = {
  id: string;
  cancelled: boolean;
  fromMail: boolean;
  createdAt: Date;
  /** 没取消的商品名 */
  products: readonly string[];
  /** 包裹单号，只留字母数字 */
  tracking: readonly string[];
  /** 「3280 JPY」；没填是 null */
  paid: string | null;
};

export const sameProduct = (a: readonly string[], b: readonly string[]) => a.some((x) => b.some((y) => nameKey(x) === nameKey(y) || sameItem(x, y)));
const sharesParcel = (a: Side, b: Side) => a.tracking.some((x) => b.tracking.includes(x));
const ownParcels = (a: Side, b: Side) => a.tracking.length > 0 && b.tracking.length > 0 && !sharesParcel(a, b);
/** 商品、金额、包裹单号都填了，也都不一样 */
const clearlyApart = (a: Side, b: Side) =>
  a.products.length > 0 && b.products.length > 0 && !sameProduct(a.products, b.products) && ownParcels(a, b) && a.paid != null && b.paid != null && a.paid !== b.paid;

function mergeable(a: Side, b: Side): boolean {
  if (a.fromMail !== b.fromMail) return !clearlyApart(a, b);
  if (ownParcels(a, b)) return false;
  if (a.products.length && b.products.length) return sameProduct(a.products, b.products);
  // 有一张没写商品：金额也都填了、又不一样，就不敢说是同一笔
  return a.paid == null || b.paid == null || a.paid === b.paid;
}

/** 先留没取消的，再留人录的，再留更早的。 */
export function byWorth(a: Side, b: Side): number {
  return Number(a.cancelled) - Number(b.cancelled) || Number(a.fromMail) - Number(b.fromMail) || a.createdAt.getTime() - b.createdAt.getTime() || (a.id < b.id ? -1 : 1);
}

/** 合掉的 → 合进哪张；不在里面的就是留着的。 */
export function defaultMerges(sides: readonly Side[]): Map<string, string> {
  const kept: Side[] = [];
  const into = new Map<string, string>();
  const near = (a: Side, b: Side) => (sharesParcel(a, b) ? 2 : 0) + (sameProduct(a.products, b.products) ? 1 : 0);
  for (const o of [...sides].sort(byWorth)) {
    const [best] = kept.filter((k) => mergeable(o, k)).map((k, i) => ({ k, i, score: near(o, k) })).sort((a, b) => b.score - a.score || a.i - b.i);
    if (best) into.set(o.id, best.k.id);
    else kept.push(o);
  }
  return into;
}

/** 都是手动录的、样样不同：本来就是分开记的，不用列出来问。 */
export const notDuplicates = (sides: readonly Side[]) => sides.every((a, i) => !a.fromMail && sides.slice(i + 1).every((b) => clearlyApart(a, b)));
