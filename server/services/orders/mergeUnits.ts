/**
 * 合并订单时，商品和件数以一张单为准，别的单上动过的件（上架、卖出、出库、验货、挂了费用）搬到它的商品下面。
 * 纯函数：只排怎么搬，不碰数据库。
 */
import { groupMap } from "../../../shared/domain/groupMap.ts";
import { sameItem } from "../../../shared/domain/mailItems.ts";
import { foldRepeats, nameKey, type RepeatRow } from "../../../shared/domain/stock.ts";
import type { Inside } from "./mergeBlanks.ts";
import type { UnitRow, UnitUse } from "./usedUnits.ts";

/** repeatOf：和哪一行是同一样商品（记重复了的行）；有件的、件数算数的是那一行 */
export type Item = { id: string; orderId: string; name: string; quantity: number; cancelled: boolean; repeatOf: string | null };
export type UnitPlan = {
  moves: { unit: UnitRow; itemId: string; seq: number; /** 让出位置的没动过的件 */ replaces: string | null }[];
  /** 没地方放的 */
  stuck: (UnitUse & { why: "no_item" | "no_room" })[];
};

/** 一张单里同一样商品记成几行的，只认有件的那行，件数按多的算，和库存对账一样。 */
export function asCounted<T extends RepeatRow & { orderId: string; cancelled: boolean }>(items: readonly T[], stocked: (id: string) => number): (T & { repeatOf: string | null })[] {
  const lines = [...new Set(items.map((i) => i.orderId))].flatMap((id) => foldRepeats(items.filter((i) => i.orderId === id), stocked));
  const head = new Map(lines.map((l) => [l.id, l]));
  const into = new Map(lines.flatMap((l) => l.repeats.map((id) => [id, l.id] as const)));
  return items.map((i) => ({ ...i, quantity: head.get(i.id)?.quantity ?? 0, repeatOf: into.get(i.id) ?? null }));
}

/** 别的单上的商品对应 base 里的哪一件；对不上的没有这一项。 */
export function matchItems(items: readonly Item[], baseId: string): Map<string, string> {
  const live = (id: string) => items.filter((i) => i.orderId === id && !i.cancelled && !i.repeatOf);
  const base = items.filter((i) => i.orderId === baseId && !i.repeatOf).sort((a, b) => Number(a.cancelled) - Number(b.cancelled));
  const only = live(baseId).length === 1 ? live(baseId)[0] : undefined;
  const out = new Map<string, string>();
  for (const it of items) {
    if (it.orderId === baseId) continue;
    const hit = base.find((b) => nameKey(b.name) === nameKey(it.name)) ?? base.find((b) => sameItem(b.name, it.name)) ?? (live(it.orderId).length <= 1 ? only : undefined);
    if (hit) out.set(it.id, hit.id);
  }
  return out;
}

/** 每个包裹里各张单分了什么（mergeBlanks.ts）：商品都写成为准那张的那一行，几张单的才好比 */
export function insideOf(items: readonly (Item & { boxes: readonly { packageId: string; quantity: number }[] })[], match: ReadonlyMap<string, string>): Inside {
  const rows = items.flatMap((i) => i.boxes.map((b) => ({ at: b.packageId, of: i.orderId, item: match.get(i.id) ?? i.repeatOf ?? i.id, n: b.quantity })));
  return new Map([...groupMap(rows, (r) => r.at)].map(([at, list]) => [at, [...groupMap(list, (r) => r.of).values()].map((l) => new Map([...groupMap(l, (r) => r.item)].map(([item, same]) => [item, same.reduce((n, r) => n + r.n, 0)])))]));
}

export function planUnits(items: readonly Item[], baseId: string, used: readonly UnitUse[], idle: readonly UnitRow[], match: ReadonlyMap<string, string>): UnitPlan {
  const itemOf = new Map(items.map((i) => [i.id, i]));
  const isBase = (u: UnitRow) => itemOf.get(u.orderItemId)?.orderId === baseId;
  const room = new Map<string, number>();
  const seqs = new Map<string, Set<number>>();
  const spare = new Map<string, UnitRow[]>();
  for (const b of items) {
    if (b.orderId !== baseId) continue;
    const mine = used.filter((u) => u.unit.orderItemId === b.id);
    room.set(b.id, (b.cancelled ? 0 : b.quantity) - mine.filter((u) => !u.unit.surplus).length);
    const free = idle.filter((u) => u.orderItemId === b.id);
    spare.set(b.id, [...free].sort((x, y) => x.seq - y.seq));
    seqs.set(b.id, new Set([...mine.map((u) => u.unit.seq), ...free.map((u) => u.seq)]));
  }
  const plan: UnitPlan = { moves: [], stuck: [] };
  // 订单里早就多出来的（surplus）排最后：有空位就占，没有也跟着走，照旧标着等人处理
  const queue = used.filter((u) => !isBase(u.unit)).sort((a, b) => Number(a.unit.surplus) - Number(b.unit.surplus) || Number(b.traded) - Number(a.traded) || a.unit.seq - b.unit.seq);
  for (const u of queue) {
    const itemId = match.get(u.unit.orderItemId);
    if (!itemId) {
      plan.stuck.push({ ...u, why: "no_item" });
      continue;
    }
    const left = room.get(itemId)!;
    if (left <= 0 && !u.unit.surplus) {
      plan.stuck.push({ ...u, why: "no_room" });
      continue;
    }
    const gone = left > 0 ? spare.get(itemId)!.shift() : undefined;
    const taken = seqs.get(itemId)!;
    let seq = gone?.seq ?? 1;
    if (!gone) while (taken.has(seq)) seq++;
    taken.add(seq);
    room.set(itemId, left - 1);
    plan.moves.push({ unit: u.unit, itemId, seq, replaces: gone?.id ?? null });
  }
  return plan;
}
