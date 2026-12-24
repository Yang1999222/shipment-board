/**
 * 同一个订单号的几张单，默认留哪张、哪张可能是分开买的。纯函数。
 *
 * 一个订单买了两样、手动分开录成两张的，不能默认合掉：会丢一件真货和它的成本。
 * 拿不准的不算分开，照旧默认合掉，由人看着改。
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
  amount: number | null;
  currency: string | null;
};

/** 名字里的词重合到这个份上，就可能是同一件换了写法 */
const LIKELY = 0.34;

/** 英文数字按词，中日文按相邻两个字。 */
function words(name: string): Set<string> {
  const out = new Set<string>();
  for (const [part] of nameKey(name).matchAll(/[a-z0-9]+|[^\p{P}\p{S}\sa-z0-9]+/gu)) {
    if (/^[a-z0-9]/.test(part) || part.length === 1) out.add(part);
    else for (let i = 0; i < part.length - 1; i++) out.add(part.slice(i, i + 2));
  }
  return out;
}

function likely(a: string, b: string): boolean {
  if (nameKey(a) === nameKey(b) || sameItem(a, b)) return true;
  const [x, y] = [words(a), words(b)];
  if (!x.size || !y.size) return true;
  return [...x].filter((w) => y.has(w)).length / Math.min(x.size, y.size) >= LIKELY;
}

export const sameProduct = (a: readonly string[], b: readonly string[]) => a.some((x) => b.some((y) => nameKey(x) === nameKey(y) || sameItem(x, y)));

/** o 和留下的那张像是分开买的两样：都不是邮件建的，商品名对不上，单号或金额也明确不一样。 */
export function isSeparate(o: Side, keep: Side): boolean {
  if (o.id === keep.id || o.fromMail || keep.fromMail) return false;
  if (!o.products.length || !keep.products.length || o.products.some((x) => keep.products.some((y) => likely(x, y)))) return false;
  const otherParcel = o.tracking.length > 0 && keep.tracking.length > 0 && !o.tracking.some((t) => keep.tracking.includes(t));
  const otherPrice = o.amount != null && keep.amount != null && o.currency === keep.currency && o.amount !== keep.amount;
  return otherParcel || otherPrice;
}

/** 先留没取消的，再留人录的，再留更早的。 */
export function byWorth(a: Side, b: Side): number {
  return Number(a.cancelled) - Number(b.cancelled) || Number(a.fromMail) - Number(b.fromMail) || a.createdAt.getTime() - b.createdAt.getTime() || (a.id < b.id ? -1 : 1);
}
