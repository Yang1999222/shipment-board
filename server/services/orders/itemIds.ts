/**
 * 商品行的编号。「包裹和商品」卡片、「按邮件核对」、合箱这些地方按编号列一单里的商品，编号从小到大就是填的先后。
 *
 * - 一次填几样的，用 idsInOrder（v3.11.0）；
 * - 往已有的单里再加一样的，用 idsAfter（v3.13.0）：编号比现有的都大，排在最后。
 *   last 是这一单现有最大的编号，取消了的几行也要算进去。
 *
 * 数据库里编号的大小，和小写文字比大小一样。
 */
import { randomBytes, randomUUID } from "node:crypto";

/** v4 编号里有 6 位是写死的，剩下 122 位（前 60 位、后 62 位）当成一个数：数大，编号就大 */
const LOW = (1n << 62n) - 1n;
const TOP = (1n << 122n) - 1n;

function numberOf(id: string): bigint {
  const hex = id.replaceAll("-", "");
  const head = BigInt(`0x${hex.slice(0, 12)}`);
  // 不是 v4 的（从别处导进来的）：跳到下一个开头，一定比它大
  if (!/^.{12}4.{3}[89ab]/i.test(hex)) return (head << 74n) | ((1n << 74n) - 1n);
  return (head << 74n) | (BigInt(`0x${hex.slice(13, 16)}`) << 62n) | (BigInt(`0x${hex.slice(16)}`) & LOW);
}

function idOf(n: bigint): string {
  const a = (n >> 62n).toString(16).padStart(15, "0");
  const b = ((n & LOW) | (1n << 63n)).toString(16);
  return `${a.slice(0, 8)}-${a.slice(8, 12)}-4${a.slice(12)}-${b.slice(0, 4)}-${b.slice(4)}`;
}

/** n 个新编号，从小到大。 */
export const idsInOrder = (n: number): string[] => Array.from({ length: n }, () => randomUUID()).sort();

/** n 个新编号，从小到大，都比 last 大；last 是空的，和 idsInOrder 一样。 */
export function idsAfter(last: string | undefined, n: number): string[] {
  if (!last || n < 1) return idsInOrder(n);
  let at = numberOf(last);
  const room = TOP - at;
  // 后面没有编号了（随机编号碰不到）：先能存上
  if (room < BigInt(n)) return idsInOrder(n);
  // 每次只往前走剩下的百万分之一：在剩下的里面随便取一个的话，每加一样剩下的就少一半，加一百来样就没有了
  const step = room / (BigInt(n) * 1_000_000n) || 1n;
  return Array.from({ length: n }, () => idOf((at += 1n + (BigInt(`0x${randomBytes(16).toString("hex")}`) % step))));
}
