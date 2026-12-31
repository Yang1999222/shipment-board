/**
 * 拆开合并过的单时，件和记在件上的钱（unmerge.ts 的 moveBack 调它，在还在的件都搬回去之后）。
 *
 * 合着时几张单的件放在一起。件数改少，去掉的那件可能是这张单的，它的退款、费用却转到了另一张单的件上；光把还在的件搬回去，
 * 这笔钱就留错了单，退回商家的也变回了库存。所以：
 *
 * - 合并时搬过、合着时去掉了的件，放回它原来那一行，钱回到它上面，退回商家的还是退回商家。
 * - 为准那张单自己的件，件数是人在它上面改少的，不放回来；只有钱落到了另一张单上，才先放回来，由对账再去掉，钱就转到它自己的别的件上。
 * - 商品照的是拆走的这一张时，还合着的别的单的件坐在它的商品下面：换到保留的单自己的商品下面，不跟着走。永久删除了的那张的件从此算保留的单的，也一样。
 *   和合并时一样，顶掉一件没动过的；都动过了，只记过钱的就把钱算到那一行的头一件上，件先不算。不多占位子：多出来一件，对账会先去掉退回商家的那件。
 *   上着架、卖过的，先顶掉只标过验货的那件（记号存着，它走了再放回来），没有这样的才另外加一个位子：
 *   保留的单因此被对账去掉的件，等它走了、有位子了再放回来。
 *
 * 哪件是哪张单的，看合并时记下的（undo.units、undo.moved）；一笔费用合并时坐在哪一件上，看操作记录（stock/goneUnits.ts）。
 */
import { and, eq, inArray } from "drizzle-orm";
import { groupMap } from "../../../shared/domain/groupMap.ts";
import { sameItem } from "../../../shared/domain/mailItems.ts";
import { nameKey } from "../../../shared/domain/stock.ts";
import type { AppDb } from "../../db/client.ts";
import { costEntries, orderItems, stockMoves, stockUnits } from "../../db/schema.ts";
import { checksOf, movedFrom, moveFees, noteSent, seatsAt, sentAfter, sentMoves, sentUnit, type FeeStep, type SentStep } from "../stock/goneUnits.ts";
import { packRows } from "../trash.ts";
import type { MergeUndo, Moved, Other } from "./unmerge.ts";
import { unitsOfItems } from "./usedUnits.ts";

type Spot = { orderItemId: string; seq: number };
type Item = Pick<typeof orderItems.$inferSelect, "id" | "orderId" | "name" | "cancelled" | "quantity">;

/** missing：合并时搬过、现在没了的件。返回要告诉人的话。 */
export async function unitsBack(tx: AppDb, u: MergeUndo, others: readonly Other[], since: Date, missing: readonly Moved[]): Promise<string[]> {
  const { keepId, dropId } = u;
  const items: Item[] = await tx.select({ id: orderItems.id, orderId: orderItems.orderId, name: orderItems.name, cancelled: orderItems.cancelled, quantity: orderItems.quantity }).from(orderItems).where(inArray(orderItems.orderId, [keepId, dropId])).orderBy(orderItems.id);
  if (!items.length) return [];
  const itemOf = new Map(items.map((i) => [i.id, i]));
  const ids = items.map((i) => i.id);
  const units = new Map((await tx.select().from(stockUnits).where(inArray(stockUnits.orderItemId, ids))).map((x) => [x.id, x]));
  const orderAt = (unitId: string) => itemOf.get(units.get(unitId)?.orderItemId ?? "")?.orderId;
  const sent = await sentAfter(tx, ids, since);

  const taken = groupMap([...[...units.values()].map((x) => ({ at: x.orderItemId, seq: x.seq })), ...u.replaced.map((r) => ({ at: String(r.orderItemId), seq: Number(r.seq) }))], (x) => x.at);
  const free = (orderItemId: string, want = 1): Spot => {
    const used = new Set((taken.get(orderItemId) ?? []).map((x) => x.seq));
    let seq = used.has(want) ? 1 : want;
    while (used.has(seq)) seq++;
    taken.set(orderItemId, [...(taken.get(orderItemId) ?? []), { at: orderItemId, seq }]);
    return { orderItemId, seq };
  };

  /** 这次放回来的；件数改回来时顶着它的那件 → 它 */
  const made = new Set<string>();
  const stands = new Map<string, string>();
  const back: SentStep[] = [];
  const create = async (id: string, spot: Spot) => {
    const was = sent.get(id);
    const stand = was?.stand ? units.get(was.stand) : undefined;
    const out = was && (!was.stand || stand?.saleState === "written_off");
    // 顶着它的那件上，人可能又标过：照那件的
    const how = out ? { ...was.sentBack, check: stand ? (await checksOf(tx, [stand.id])).get(stand.id) : was.sentBack.check } : undefined;
    const [row] = await tx.insert(stockUnits).values({ id, ...spot, ...(how ? sentUnit(how) : {}) }).returning();
    units.set(id, row!);
    made.add(id);
    if (!was) return;
    if (how) await tx.insert(stockMoves).values(sentMoves(id, how));
    // 那一行以后件数再改多，不能又把它当成自己的退货放回来
    if (!was.stand) back.push({ name: itemOf.get(spot.orderItemId)!.name, unit: { id, item: was.item, seq: was.seq }, sentBack: was.sentBack });
    else if (how) stands.set(stand!.id, id);
  };

  for (const m of missing) if (itemOf.has(String(m.from.orderItemId))) await create(m.id, free(String(m.from.orderItemId), Number(m.from.seq)));

  const notes: string[] = [];
  const onKeep = items.filter((i) => i.orderId === keepId && !i.cancelled);
  const { used, idle } = await unitsOfItems(tx, ids);
  const spares = new Set(idle.flatMap((x) => (made.has(x.id) ? [] : [x.id])));
  const traded = new Set(used.flatMap((x) => (x.traded ? [x.unit.id] : [])));
  const paid = new Set(used.length ? (await tx.select({ id: costEntries.scopeId }).from(costEntries).where(and(eq(costEntries.scopeType, "unit"), inArray(costEntries.scopeId, used.map((x) => x.unit.id))))).map((r) => r.id) : []);
  const theirs = new Set(others.flatMap((o) => o.undo.moved.flatMap((m) => (m.t === "stockUnits" ? [m.id] : []))));
  /** 保留的单自己的、只标过验货的件 */
  const checked = new Set(used.flatMap((x) => (x.traded || paid.has(x.unit.id) || theirs.has(x.unit.id) ? [] : [x.unit.id])));
  const marked = (id: string) => Boolean(units.get(id)?.needsCheck || units.get(id)?.checkedAt);
  /** 这件先去掉，o 拆开时它才回来：人动过它的记录存着 */
  const keepMoves = async (id: string, o: Other) => {
    o.undo.moves = [...(o.undo.moves ?? []), ...packRows("stockMoves", await tx.select().from(stockMoves).where(eq(stockMoves.stockUnitId, id)))];
    o.dirty = true;
  };
  /** 没有位子的件 → 钱算在哪一件上 */
  const hosts = new Map<string, string>();
  /**
   * 别的单的一件（id）坐到保留的单上：名字一样的那行，再是两边都只有一样的（only）；都不是就先放在头一样下面，说一声。
   * 顶掉一件没动过的，o = 哪张单拆开时再放回来；都动过了，只记过钱、标过验货的不坐（hosts），上过架、卖过、退回商家的另外加一个位子。
   */
  const sit = async (id: string, name: string, only: boolean, say: (at: string) => string, o?: Other): Promise<Spot | undefined> => {
    // 一样商品记成了几行的，件都在其中一行下面
    const on = (i: Item) => [...units.values()].filter((x) => x.orderItemId === i.id);
    const like = (is: (i: Item) => boolean) => onKeep.filter(is).sort((a, b) => on(b).length - on(a).length)[0];
    const hit = like((i) => nameKey(i.name) === nameKey(name)) ?? like((i) => sameItem(i.name, name)) ?? (only && onKeep.length === 1 ? onKeep[0] : undefined);
    if (!hit && onKeep[0]) notes.push(say(onKeep[0].name.slice(0, 40)));
    const at = hit ?? onKeep[0];
    if (!at) return undefined;
    const seated = on(at).sort((a, b) => a.seq - b.seq);
    const firm = traded.has(id) || sent.has(id);
    const spare = seated.find((x) => spares.has(x.id)) ?? (o && firm ? seated.find((x) => checked.has(x.id) && ![...hosts.values()].includes(x.id)) : undefined);
    if (!spare) {
      // 退回商家的坐不下，对账先去掉的是它自己
      const out = sent.has(id) || units.get(id)?.saleState === "written_off";
      if (firm ? !out && seated.some((x) => !traded.has(x.id) && marked(x.id)) : !o && seated[0] && marked(id)) notes.push(`「${at.name.slice(0, 40)}」有一件标过验货，保留的单没有空位子了，这个记号没留下`);
      if (!seated[0] || firm) return free(at.id);
      if (o && units.has(id)) {
        const { needsCheck, checkedAt } = units.get(id)!;
        for (const x of [...u.units, ...o.undo.units]) if (x.id === id) x.set = { ...x.set, needsCheck, checkedAt: checkedAt?.toISOString() ?? null };
        await keepMoves(id, o);
      }
      return void hosts.set(id, seated[0].id);
    }
    if (o && checked.has(spare.id)) await keepMoves(spare.id, o);
    await tx.delete(stockUnits).where(eq(stockUnits.id, spare.id));
    units.delete(spare.id);
    if (o) o.undo.replaced.push(...packRows("stockUnits", [spare]));
    return { orderItemId: at.id, seq: spare.seq };
  };
  const seatOn = async (o: Other, m: Moved): Promise<Spot | undefined> => {
    if (itemOf.get(String(m.to.orderItemId))?.orderId === keepId) return free(String(m.to.orderItemId), Number(m.to.seq));
    const theirs = ((o.payload.orderItems ?? []) as { id: string; name: string; cancelled: boolean }[]);
    const name = theirs.find((i) => i.id === m.from.orderItemId)?.name ?? "";
    return sit(m.id, name, theirs.filter((i) => !i.cancelled).length < 2, (at) => `还合着的单里有「${name.slice(0, 40)}」记过钱或上过架，保留的单没有这样商品，先算在「${at}」下面；那一张也恢复了就回去`, o);
  };
  const move = async (id: string, spot: Spot) => units.set(id, (await tx.update(stockUnits).set(spot).where(eq(stockUnits.id, id)).returning())[0]!);
  /** 坐在拆走的这张的商品下面；退回商家、又去掉了的，是在那里去掉的 */
  const astray = (id: string) => itemOf.get(units.get(id)?.orderItemId ?? sent.get(id)?.item ?? "")?.orderId === dropId;
  /** 哪张都不还的：那张永久删除了，它的件 mergeSettle.ts 记到了这里 */
  const sitLost = (id: string, row: string | undefined) => {
    const name = itemOf.get(row ?? "")?.name ?? "";
    return sit(id, name, true, (at) => `永久删除的那张里有「${name.slice(0, 40)}」记过钱或上过架，保留的单没有这样商品，算在「${at}」下面`);
  };
  for (const x of u.units) {
    if (x.o === dropId || theirs.has(x.id) || !astray(x.id)) continue;
    const spot = await sitLost(x.id, units.get(x.id)?.orderItemId ?? sent.get(x.id)?.item);
    if (spot) await (units.has(x.id) ? move : create)(x.id, spot);
  }
  for (const o of others) for (const m of o.undo.moved) {
    if (m.t !== "stockUnits" || !astray(m.id)) continue;
    const spot = await seatOn(o, m);
    if (!spot) continue;
    await (units.has(m.id) ? move : create)(m.id, spot);
    m.to = { ...m.to, ...spot };
    o.dirty = true;
  }

  /** 保留的单这一行还空着几个位子：同名的几行是记重复的，算一行；replaced 那几件等下就放回来 */
  const room = (item: string) => {
    const at = onKeep.find((i) => i.id === item);
    if (!at) return 0;
    const rows = new Map(onKeep.flatMap((i) => (nameKey(i.name) === nameKey(at.name) ? [[i.id, i.quantity]] : [])));
    return Math.max(...rows.values()) - [...units.values()].filter((x) => rows.has(x.orderItemId) && !x.surplus).length - u.replaced.filter((r) => rows.has(String(r.orderItemId))).length;
  };
  for (const [id, was] of [...sent].reverse()) if (!was.stand && !units.has(id) && !hosts.has(id) && room(was.item) > 0) await create(id, free(was.item, was.seq));

  const fees = units.size ? await tx.select().from(costEntries).where(and(eq(costEntries.scopeType, "unit"), inArray(costEntries.scopeId, [...units.keys()]))).orderBy(costEntries.createdAt, costEntries.id) : [];
  const seatAt = await seatsAt(tx, fees.map((f) => f.id));
  const known = new Map(u.units.map((x) => [x.id, x.o]));
  const steps: FeeStep[] = [];
  const spotOf = (x: string) => ({ id: x, item: units.get(x)!.orderItemId, seq: units.get(x)!.seq });
  const nameOf = (x: string) => itemOf.get(units.get(x)!.orderItemId)!.name;
  /** 一件现在算哪张单的：没有位子的，等下就没了，算保留的单的 */
  const sits = (id: string) => (hosts.has(id) ? keepId : orderAt(id));
  /** 这笔钱留在保留的单上：坐着的那件没有位子、或者跟着拆走了，就算到有位子的那件上 */
  const stay = (cost: (typeof fees)[number], id = cost.scopeId) => {
    const now = cost.scopeId;
    const to = hosts.get(now) ?? (orderAt(now) === keepId ? undefined : hosts.get(id));
    if (to) steps.push({ cost, name: nameOf(to), from: spotOf(now), to: spotOf(to), of: [...units.values()].filter((x) => x.orderItemId === units.get(to)!.orderItemId).length + 1 });
  };
  for (const cost of fees) {
    const now = cost.scopeId;
    // 还合着的单的，从它合进来那时看起；别的从这一张合进来那时看起
    const other = others.flatMap((o) => {
      const id = seatAt(cost.id, o.at)?.unit ?? now;
      const m = o.undo.moved.find((x) => x.t === "stockUnits" && x.id === id);
      return m ? [{ o, m }] : [];
    })[0];
    const seat = seatAt(cost.id, other?.o.at ?? since);
    const unit = seat?.unit ?? now;
    const id = stands.get(unit) ?? unit;
    if (id === now) {
      stay(cost);
      continue;
    }
    if (!made.has(id)) {
      const mine = !other && (known.get(id) ?? itemOf.get(seat?.item ?? "")?.orderId) === dropId ? dropId : keepId;
      if (sits(now) === mine && !(mine === keepId && !units.has(id) && room(seat?.item ?? "") > 0)) {
        stay(cost);
        continue;
      }
      if (!units.has(id)) {
        // 早就拆出去的那张的，或者不在这两张单上了：说不清，不动
        if ((await tx.select({ id: stockUnits.id }).from(stockUnits).where(eq(stockUnits.id, id))).length) {
          stay(cost);
          continue;
        }
        // 以前的操作记录没写是哪一行：和它转去的那件是同一样商品
        const beside = u.moved.find((m) => m.t === "stockUnits" && m.id === now)?.to.orderItemId;
        const at = [seat?.item, beside].map(String).find((x) => itemOf.get(x)?.orderId === mine) ?? items.find((i) => i.orderId === mine)?.id;
        const lost = known.has(id) && known.get(id) !== dropId && known.get(id) !== keepId;
        const spot = hosts.has(id) ? undefined : other ? await seatOn(other.o, other.m) : lost ? await sitLost(id, seat?.item) : at ? free(at, seat?.seq ?? movedFrom(cost.note)[seat?.left ?? 0]) : undefined;
        if (!spot) {
          stay(cost, id);
          continue;
        }
        await create(id, spot);
        if (other) {
          other.m.to = { ...other.m.to, ...spot };
          other.o.dirty = true;
        }
      } else if (sits(id) !== mine || hosts.has(id)) {
        stay(cost, id);
        continue;
      }
    }
    steps.push({ cost, name: nameOf(id), from: spotOf(now), to: spotOf(id), left: seat?.left ?? movedFrom(cost.note).length });
  }
  await moveFees(tx, steps);
  await noteSent(tx, back);
  const off = [...stands.keys(), ...hosts.keys()];
  if (off.length) await tx.delete(stockUnits).where(inArray(stockUnits.id, off));
  return [...new Set(notes)];
}
