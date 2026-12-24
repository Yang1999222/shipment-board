/** 同单号的两个包裹并成一个时，两边的运输段怎么接：一样的对上，缺的插到原来的先后位置。纯函数。 */
import { trackingText } from "./queries.ts";

export type Leg = { id: string; seq: number; trackingNo: string | null };

export function joinLegs(stay: readonly Leg[], away: readonly Leg[]): { /** 并掉的那段 → 留下的哪一段 */ twin: Map<string, string>; /** 接好以后从前到后 */ order: string[] } {
  const twin = new Map<string, string>();
  const free = new Map(stay.map((l) => [l.id, l]));
  const pair = (a: Leg, hit: Leg | undefined) => {
    if (!hit) return;
    twin.set(a.id, hit.id);
    free.delete(hit.id);
  };
  const bySeq = (l: readonly Leg[]) => [...l].sort((a, b) => a.seq - b.seq);
  const theirs = bySeq(away);
  for (const a of theirs) if (trackingText(a.trackingNo)) pair(a, [...free.values()].find((s) => trackingText(s.trackingNo) === trackingText(a.trackingNo)));
  // 有一边没写单号的，看是不是同一段
  for (const a of theirs) if (!twin.has(a.id)) pair(a, [...free.values()].find((s) => s.seq === a.seq && (!trackingText(s.trackingNo) || !trackingText(a.trackingNo))));

  const order = bySeq(stay).map((l) => l.id);
  let after = -1;
  theirs.forEach((a, i) => {
    const mine = twin.get(a.id);
    if (mine) {
      after = order.indexOf(mine);
      return;
    }
    const next = theirs.slice(i + 1).map((x) => twin.get(x.id)).find(Boolean);
    const at = next ? order.indexOf(next) : after + 1;
    order.splice(at, 0, a.id);
    after = at;
  });
  return { twin, order };
}
