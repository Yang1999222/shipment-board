/**
 * 合并订单时，一张单上的包裹只写了快递、还没单号，另一张单上的有单号：是同一个包裹还没填单号。对的是哪个单号，在这里定。
 *
 * 几个对几个时，把对得上的对法都试一遍，要最像的：装的一样的，再是记过同一笔费用的；装的不是同一样、同一种费用记得不一样的，排到最后。
 * 一样像的，两边都写着快递的先对，再按录入的先后。这样定下来的，运费算到了哪个单号上要说一声：配错了，运费就对调了。
 */
import type { costEntries, packages } from "../../db/schema.ts";
import { feesInCommon, saying } from "./mergeFees.ts";

type Pkg = typeof packages.$inferSelect;
type Fee = typeof costEntries.$inferSelect;
/** 每个包裹里各张单分了什么：商品编号（都写成为准那张的那一行）→ 几件 */
export type Inside = ReadonlyMap<string, readonly ReadonlyMap<string, number>[]>;
/** of = 挂在哪几张单上 */
export type Box = { pkg: Pkg; of: readonly string[]; fees: readonly Fee[] };

export const sameCarrier = (a: Pkg, b: Pkg) => !a.carrier?.trim() || !b.carrier?.trim() || a.carrier.trim().toLowerCase() === b.carrier.trim().toLowerCase();

/** 装的像不像：3 一样，2 有一样的商品，1 有一边没分过、看不出，0 装的不是同一样 */
function alikeInside(inside: Inside, a: string, b: string): number {
  const [x, y] = [inside.get(a) ?? [], inside.get(b) ?? []];
  if (!x.length || !y.length) return 1;
  return Math.max(...x.flatMap((p) => y.map((q) => (p.size === q.size && [...p].every(([item, n]) => q.get(item) === n) ? 3 : [...p.keys()].some((item) => q.has(item)) ? 2 : 0))));
}

/** 从费用看像不像：有一样的，几笔加一；1 = 看不出；0 = 同一种费用，记的不是同一笔 */
function alikeFees(a: readonly Fee[], b: readonly Fee[]): number {
  const same = feesInCommon(a, b);
  return same ? same + 1 : Number(!a.some((x) => b.some((y) => x.kind === y.kind)));
}
const sameFees = (a: readonly Fee[], b: readonly Fee[]) => a.length === b.length && feesInCommon(a, b) === a.length;

const older = (a: Box, b: Box) => a.pkg.createdAt.getTime() - b.pkg.createdAt.getTime() || Number(a.pkg.id > b.pkg.id) - Number(a.pkg.id < b.pkg.id);

/** 最多试这么多步（六个对六个够试全）；再多的先按录入的先后，一样像的都说一声 */
const STEPS = 20_000;

/** blanks = 没单号的，numbered = 有单号的。同一张单上的两个不会是同一个，写着两家快递的也不是。 */
export function fillBlanks(blanks: readonly Box[], numbered: readonly Box[], inside: Inside): { pairs: [blank: Pkg, to: Pkg][]; notes: string[] } {
  const maybe = blanks.flatMap((x) => numbered.filter((q) => !q.of.some((o) => x.of.includes(o)) && sameCarrier(x.pkg, q.pkg)).map((q) => ({
    x, q, /** 有费用会算到这个单号上 */ moves: x.fees.length > feesInCommon(x.fees, q.fees),
    goods: alikeInside(inside, x.pkg.id, q.pkg.id), money: alikeFees(x.fees, q.fees), carrier: Number(Boolean(x.pkg.carrier?.trim() && q.pkg.carrier?.trim())),
  })));
  type Maybe = (typeof maybe)[number];
  const closer = (a: Maybe, b: Maybe) => b.goods - a.goods || b.money - a.money;
  maybe.sort((a, b) => closer(a, b) || older(a.x, b.x) || older(a.q, b.q));

  // 两种对法比，负数是前一种好：从最像的那一对往下比，都一样的，对上的多的好。快递写没写不一样，只用来挑，算不上认得出
  const better = (a: readonly Maybe[], b: readonly Maybe[]) => {
    const [x, y] = [[...a].sort(closer), [...b].sort(closer)];
    return x.map((m, i) => (y[i] ? closer(m, y[i]) : -1)).find(Boolean) ?? y.length - x.length;
  };
  let ways: Maybe[][] = [[]];
  let steps = 0;
  const order = [...new Set(maybe.map((m) => m.x))];
  const walk = (i: number, picked: Maybe[]) => {
    if (++steps > STEPS) return;
    if (i < order.length) {
      for (const m of maybe) if (m.x === order[i] && !picked.some((o) => o.q === m.q)) walk(i + 1, [...picked, m]);
      return walk(i + 1, picked);
    }
    const by = better(picked, ways[0]!);
    if (by < 0) ways = [picked];
    else if (!by) ways.push(picked);
  };
  walk(0, []);
  const known = (w: readonly Maybe[]) => w.reduce((n, m) => n + m.carrier, 0);
  const out = ways.reduce((a, b) => (known(b) > known(a) ? b : a));

  // 换一种对法也一样像、这个单号上的费用却不一样：是猜的
  const guessed = out.filter((m) => m.moves && (steps > STEPS ? m.goods < 3 && m.money < 2 : ways.some((w) => {
    const other = w.find((o) => o.q === m.q);
    return !other || !sameFees(other.x.fees, m.x.fees);
  })));
  return {
    pairs: out.map((m) => [m.x.pkg, m.q.pkg]),
    notes: guessed.length ? [`没单号的包裹看不出是哪个单号，先按录入的先后对上：${guessed.map((m) => `${m.q.pkg.trackingNo!.trim()} 上算了${m.x.fees.map((f) => saying(f)).join("、")}`).join("；")}。不对的，到运单详情的「税费和转运费」里删掉，记到另一个包裹上。`] : [],
  };
}
