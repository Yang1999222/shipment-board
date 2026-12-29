/**
 * 信里说的每个包裹，是看板里的哪一个（v3.13.0）。
 *
 * 亚马逊的信只有它自己的编号，看板里的单号是人填的，两边对不上号，只能照这几条认：
 * - 信里写着快递单号的，按单号；以前认过的，照旧。
 * - 剩下的看时间：包裹的轨迹在这封发货信以前就开始了，就不是它。只剩一种对法的才算认出来。
 * - 看板里的都对上别的了：这是一个还没登记的包裹（fresh）。
 * - 有几种可能的不猜（unsure），留给人看。
 */

/** 看板里的一个包裹。no：商家发货的那个单号，没有是空的；since：最早一条轨迹是什么时候 */
export type PairBox = { id: string; no: string; since?: number };
/** 信里说的一个包裹。key：认得出是同一个的记号；no：信里写的快递单号；at：最早一封说到它的信；shippedAt：「发货了」那封，只收到派送、签收信的没有 */
export type MailedParcel = { key: string; no: string; at: number; shippedAt?: number };
export type Pairs = {
  /** key → 看板里包裹的 id */
  boxOf: Map<string, string>;
  /** 看板里还没有的，先发的在前 */
  fresh: string[];
  /** 认不准是哪个的 */
  unsure: string[];
  /** 以前认过，那个包裹被人删了：不再建 */
  gone: string[];
};

/** 单号在亚马逊的页面上先出来，信晚一点到 */
export const SLACK_MS = 24 * 3_600_000;

export function pairParcels(boxes: readonly PairBox[], parcels: readonly MailedParcel[], known: ReadonlyMap<string, string> = new Map()): Pairs {
  const boxOf = new Map<string, string>();
  const used = new Set<string>();
  const give = (key: string, id: string) => {
    boxOf.set(key, id);
    used.add(id);
  };
  for (const p of parcels) {
    const hit = p.no ? boxes.find((b) => b.no === p.no) : undefined;
    if (hit) give(p.key, hit.id);
  }
  const list = [...parcels].sort((a, b) => a.at - b.at || (a.key < b.key ? -1 : 1));
  /** 以前认过，那个包裹不在了：人另外加的那个可能是它，但不再替人建 */
  const lost = new Set<string>();
  for (const p of list) {
    const was = known.get(p.key);
    if (boxOf.has(p.key) || !was) continue;
    if (!boxes.some((b) => b.id === was)) lost.add(p.key);
    else if (!used.has(was)) give(p.key, was);
  }

  const can = (b: PairBox, p: MailedParcel) => !(p.no && b.no) && (b.since == null || p.shippedAt == null || b.since >= p.shippedAt - SLACK_MS);
  const rest = () => list.filter((p) => !boxOf.has(p.key));
  const fits = (p: MailedParcel) => boxes.filter((b) => !used.has(b.id) && can(b, p));
  for (let left = -1; left !== rest().length; ) {
    left = rest().length;
    const open = rest().filter((p) => fits(p).length);
    const free = boxes.filter((b) => !used.has(b.id) && open.some((p) => can(b, p)));
    // 几个对几个，数目正好：谁只剩一个能对的，就先定下它。数目不等的，要两边都只剩一个
    const even = open.length === free.length;
    for (const p of open) {
      const mine = fits(p);
      const only = mine.find((b) => open.every((q) => q === p || boxOf.has(q.key) || !can(b, q)));
      if (mine.length === 1 && (even || only)) give(p.key, mine[0]!.id);
      else if (even && only) give(p.key, only.id);
      else continue;
      break;
    }
  }
  const none = rest().filter((p) => !fits(p).length);
  const keys = (l: readonly MailedParcel[]) => l.map((p) => p.key);
  return { boxOf, fresh: keys(none.filter((p) => !lost.has(p.key))), unsure: keys(rest().filter((p) => fits(p).length)), gone: keys(none.filter((p) => lost.has(p.key))) };
}
