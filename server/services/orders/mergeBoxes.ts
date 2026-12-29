/**
 * 合着的时候，同一个单号在保留的单上只有一个包裹（合并那一下的在 mergePackages.ts，这里管后来恢复的）：
 *
 * - settleBoxes：恢复一张合掉的单之前。保留的单自己的包裹 x 当时并进了 s，存底记在这一张里；可 s 因为别的单还合着、还留在保留的单上，
 *   x 这时回来就有两个同单号的。x 的存底交给还合着的那张，等它恢复、s 走了再回来。
 *   反过来，s 是这一张带来的、要跟它走，x 的存底却记在另一张里的，拿过来，这次就回来。
 * - takeInBox：合着的时候单独恢复一个包裹。合掉的那张更早删掉的，记成它带来的，以后恢复它时跟着回去；
 *   单子上已经有同一个单号的，并成一个，存底记在带来那个包裹的单上，恢复它时再分开。
 */
import { and, eq, inArray, ne } from "drizzle-orm";
import type { AppDb } from "../../db/client.ts";
import { consolidationPackages, deletedShipments, orderItemAllocations, orderItems, orderPackages, packages } from "../../db/schema.ts";
import { packRows, type Payload, type TableKey } from "../trash.ts";
import { keepApart } from "./boxes.ts";
import { twinsOf } from "./mergeFees.ts";
import { absorb, TRACKING_MIN } from "./mergePackages.ts";
import { trackingText } from "./queries.ts";
import { type MergeUndo, type Other, plain, sameTexts, stillMerged, swapAll, swapIds, type TextSwap } from "./unmerge.ts";

type Rows = Record<string, unknown>[];
type Log = { payload: Payload; undo: MergeUndo };

const saveLog = (tx: AppDb, o: Other) => tx.update(deletedShipments).set({ payload: o.payload as Record<string, unknown[]> }).where(eq(deletedShipments.id, o.id));
const linksOf = (l: Log, orderId: string) => (l.payload.orderPackages ?? []).flatMap((x) => (x.orderId === orderId ? [String(x.packageId)] : []));
const put = (l: Log, key: TableKey, rows: Rows) => {
  if (rows.length) l.payload[key] = [...(l.payload[key] ?? []), ...rows];
};
/** 从 list 里挑走符合的，返回 [挑走的, 剩下的] */
function split<T>(list: readonly T[] | undefined, take: (x: T) => boolean): [T[], T[]] {
  const [out, left]: [T[], T[]] = [[], []];
  for (const x of list ?? []) (take(x) ? out : left).push(x);
  return [out, left];
}

export async function settleBoxes(tx: AppDb, payload: Payload, undo: MergeUndo): Promise<void> {
  const others = await stillMerged(tx, undo);
  if (!others.length) return;
  const me: Log = { payload, undo };
  const mine = linksOf(me, undo.dropId);
  const brought = others.flatMap((o) => o.undo.added.packages);
  const ids = [...new Set([...brought, ...undo.added.packages, ...linksOf(me, undo.keepId), ...others.flatMap((o) => linksOf(o, undo.keepId))])];
  if (!ids.length) return;
  const alive = new Map((await tx.select({ id: packages.id, no: packages.trackingNo }).from(packages).where(inArray(packages.id, ids))).map((p) => [p.id, trackingText(p.no)]));
  const all = [me, ...others, ...(await sameTexts(tx, undo))];

  for (const s of undo.added.packages.filter((id) => mine.includes(id) && alive.has(id))) {
    const holders = others.filter((o) => o.undo.added.packages.includes(s));
    if (holders.some((o) => linksOf(o, o.undo.dropId).some((id) => id === s || new Map(o.undo.swap).get(id) === s))) continue;
    for (const o of holders) {
      for (const x of linksOf(o, undo.keepId)) if (new Map(o.undo.swap).get(x) === s) carry(x, s, o, me, { whole: !alive.has(x), all });
      o.undo.added.packages = o.undo.added.packages.filter((id) => id !== s);
      o.dirty = true;
    }
  }

  const swap = new Map(undo.swap);
  for (const x of linksOf(me, undo.keepId)) {
    // 没并、只是从保留的单上摘下来的（还挂着别的单的已取消包裹），按单号找
    const no = alive.get(x) ?? "";
    const s = swap.get(x) ?? (no.length >= TRACKING_MIN ? brought.find((id) => id !== x && alive.get(id) === no) : undefined);
    const heir = s ? others.find((o) => o.undo.added.packages.includes(s)) : undefined;
    if (!s || !heir) continue;
    const moved = carry(x, s, me, heir, { whole: !alive.has(x) && !mine.includes(x), all });
    // 这中间，保留的单的商品先算在 s 里
    if (alive.has(s)) for (const a of moved) {
      put(me, "orderItemAllocations", [{ ...a, packageId: s }]);
      if (!heir.undo.added.allocations.some(([i, p]) => i === a.orderItemId && p === s)) heir.undo.added.allocations.push([String(a.orderItemId), s]);
    }
    heir.dirty = true;
  }
  for (const o of all) if ("dirty" in o && (o as Other).dirty) await saveLog(tx, o as Other);
}

/**
 * 保留的单自己的包裹 x 并在 s 里：把它的存底从 from 交给 to。返回跟着走的分配。
 * whole = 连包裹本身一起；不是的话只交「挂在保留的单上」这件事（包裹还在、或者这次就要还给 from 那张单）。
 */
function carry(x: string, s: string, from: Log, to: Log, o: { whole: boolean; all: readonly Log[] }): Rows {
  const { keepId, dropId } = from.undo;
  const give = (key: TableKey, take: (r: Record<string, unknown>) => boolean): Rows => {
    const [out, left] = split(from.payload[key], take);
    from.payload[key] = left;
    put(to, key, out);
    return out;
  };
  give("orderPackages", (l) => l.packageId === x && l.orderId === keepId);
  // 交出去的一方还合着：存着的商品没回来，分配也留着
  const restoring = o.all[0] === from;
  const stays = new Set((from.payload.orderItems ?? []).flatMap((i) => (!restoring || i.orderId === dropId ? [i.id] : [])));
  const moved = give("orderItemAllocations", (a) => a.packageId === x && !stays.has(a.orderItemId));
  const items = new Set(moved.map((a) => a.orderItemId));
  const [seats, rest] = split(from.undo.added.allocations, ([i, p]) => p === s && items.has(i));
  from.undo.added.allocations = rest;
  to.undo.added.allocations.push(...seats);
  if (!o.whole) return moved;

  // s 改过的状态、运输段，因为并 x 改的才跟着走。v3.7.0 合的没记是因为哪个：只并过 x 一个才分得清，不然留在原处
  const [pair, swap] = split(from.undo.swap, ([id]) => id === x);
  const alone = !swap.some(([, at]) => at === s);
  for (const [key, table] of [["forwarding", "packageForwarding"], ["inbound", "packageInbound"]] as const) {
    const theirs = from.payload[table]?.filter((r) => r.packageId !== x && swap.some(([id, at]) => at === s && id === r.packageId));
    if (theirs?.length || !from.undo.added[key].includes(s) || !from.payload[table]?.some((r) => r.packageId === x)) continue;
    from.undo.added[key] = from.undo.added[key].filter((id) => id !== s);
    to.undo.added[key].push(s);
  }
  give("packages", (r) => r.id === x);
  for (const key of ["packageLegs", "packageForwarding", "packageInbound"] as const) give(key, (r) => r.packageId === x);
  give("events", (r) => r.objectId === x);
  const fees = new Set(give("costEntries", (r) => r.scopeId === x).map((r) => r.id));
  const [twice, once] = split(from.undo.fees, (f) => fees.has(f.id));
  if (twice.length) [from.undo.fees, to.undo.fees] = [once, [...(to.undo.fees ?? []), ...twice]];
  const [edits, others] = split(from.undo.moved, (m) => m.from[m.own] === x || (m.by ? m.by === x : alone && m.n != null && (m.t === "packages" ? m.id === s : m.from.packageId === s && m.to.packageId === s)));
  from.undo.moved = others;
  // 一处先后改过几次的，按先后排，恢复时才倒得回来
  to.undo.moved = [...to.undo.moved, ...edits].sort((a, b) => (a.n ?? 0) - (b.n ?? 0));
  const [last, late] = split(from.undo.lastEvents, (e) => e.objectId === x);
  from.undo.lastEvents = late;
  to.undo.lastEvents.push(...last);
  for (const t of from.undo.trash) {
    const [was, left] = split(t.swap, ([id]) => id === x);
    if (!was.length) continue;
    t.swap = left;
    const same = to.undo.trash.find((r) => r.id === t.id);
    if (same) same.swap.push(...was);
    else to.undo.trash.push({ id: t.id, own: false, swap: was });
  }
  from.undo.swap = swap;
  to.undo.swap.push(...pair);
  reswap(x, from, to, o.all);
  return moved;
}

/** 来信、核实项里提到 x 的：换编号这一步也从 from 挪到 to，几张单先后换过的重新串一遍。中间被别处改过的不动。 */
function reswap(x: string, from: Log, to: Log, all: readonly Log[]): void {
  for (const f of from.undo.texts) {
    if (!JSON.stringify(f.before).includes(x)) continue;
    const same = (t: TextSwap) => t.t === f.t && t.id === f.id && t.col === f.col;
    if (!to.undo.texts.some(same)) to.undo.texts.push({ ...f, before: f.after, after: f.after, n: f.n + 0.5 });
    const chain = all.flatMap((l) => l.undo.texts.filter(same).map((t) => ({ l, t }))).sort((a, b) => a.t.n - b.t.n);
    if (chain.some(({ t }, i) => i && plain(t.before) !== plain(chain[i - 1]!.t.after))) continue;
    let now = chain[0]!.t.before;
    for (const { l, t } of chain) {
      t.before = now;
      t.after = now = swapIds(now, new Map(l.undo.swap));
      if ("dirty" in l) l.dirty = true;
    }
  }
}

/** 单独恢复一个包裹之前：它是合掉的哪张单更早删掉的。不是的是 undefined。 */
export async function broughtBy(tx: AppDb, trashId: string, keepId: string): Promise<(Other & { title: string; trackingNo: string | null }) | undefined> {
  const hit = (await stillMerged(tx, { keepId, dropId: keepId })).find((o) => o.undo.trash.some((t) => t.id === trashId && t.own));
  if (!hit) return undefined;
  const [r] = await tx.select({ title: deletedShipments.title, trackingNo: deletedShipments.trackingNo }).from(deletedShipments).where(eq(deletedShipments.id, hit.id));
  return { ...hit, ...r! };
}

/** 包裹刚放回去（payload 是放回去的行）。返回要告诉人的话。 */
export async function takeInBox(tx: AppDb, r: { id: string; orderId: string; packageId: string }, payload: Payload, now: Date): Promise<string[]> {
  const x = r.packageId;
  // 合掉的单更早删掉的：一层一层记成它带来的
  let rows = payload;
  let home: Other | undefined;
  for (let keepId = r.orderId; ; ) {
    const from = await broughtBy(tx, r.id, keepId);
    if (!from) break;
    const { undo } = from;
    const was = swapAll(rows, new Map(undo.trash.find((t) => t.id === r.id)!.swap.map(([a, b]) => [b, a])));
    const log: Log = from as Log;
    put(log, "orderPackages", (was.orderPackages ?? []).filter((l) => l.orderId === undo.dropId));
    put(log, "orderItemAllocations", was.orderItemAllocations ?? []);
    const own = new Set((was.orderItemAllocations ?? []).map((a) => a.orderItemId));
    undo.added.packages.push(x);
    undo.added.allocations.push(...(rows.orderItemAllocations ?? []).filter((a) => !own.has(a.orderItemId)).map((a) => [String(a.orderItemId), x] as [string, string]));
    for (const [i, m] of (was.mediaImages ?? []).entries()) {
      const is = rows.mediaImages![i]!;
      if (m.orderId !== is.orderId) undo.moved.push({ t: "mediaImages", id: String(m.id), own: "orderId", from: { orderId: String(m.orderId), orderItemId: (m.orderItemId ?? null) as string | null }, to: { orderId: String(is.orderId), orderItemId: (is.orderItemId ?? null) as string | null } });
    }
    undo.trash = undo.trash.filter((t) => t.id !== r.id);
    await saveLog(tx, from);
    home ??= from;
    rows = was;
    keepId = undo.dropId;
  }
  return joinTwin(tx, r.orderId, x, home?.id, now);
}

/** 后合进来的排前面：换过几次的编号要倒着换回去。 */
function newestFirst(list: readonly Other[]): Other[] {
  const [left, out]: [Other[], Other[]] = [[...list], []];
  while (left.length) out.push(...left.splice(Math.max(0, left.findIndex((o) => !left.some((x) => x !== o && o.undo.later.includes(x.undo.dropId)))), 1));
  return out;
}

/**
 * 单独恢复一个包裹之前，合着的单以后拆开要用的，记到那一张里：
 * - 包裹还挂着别的合掉的单（包裹在最近删除里的时候，那张恢复过、又合了进来）：关联和分到这个包裹的件数，恢复它时再放回去；它的图片先挂在保留的单上，不然放不回来。
 * - 商品行合并时被换掉了：分配先算在换上来的那行，拆开时回到原来那行。
 * - 合并前就从保留的单上拿走的，合进来的单也挂着它：保留的单自己又有了，拆开时不能跟着去掉。
 * 返回换回合并前编号的 payload，给 takeInBox 接着往里找。
 */
export async function rememberLinks(tx: AppDb, r: { id: string; orderId: string; packageId: string | null; deletedAt: Date }, payload: Payload): Promise<Payload> {
  const keepId = r.orderId;
  const all = newestFirst(await stillMerged(tx, { keepId, dropId: keepId }));
  if (!all.length) return payload;
  const seats = payload.orderItemAllocations ?? [];
  const own = !all.some((o) => o.undo.trash.some((t) => t.id === r.id && t.own)) && payload.orderPackages?.some((l) => l.orderId === keepId && l.packageId === r.packageId);
  const alive = new Set(seats.length ? (await tx.select({ id: orderItems.id }).from(orderItems).where(inArray(orderItems.id, seats.map((a) => String(a.orderItemId))))).map((i) => i.id) : []);
  let rows = seats;
  for (const o of all) {
    const { undo } = o;
    const again = own && r.deletedAt < o.at && undo.added.packages.includes(r.packageId!);
    const have = linksOf(o as Log, undo.dropId);
    const links = (payload.orderPackages ?? []).filter((l) => l.orderId === undo.dropId && !have.includes(String(l.packageId)));
    const pics = (payload.mediaImages ?? []).filter((m) => m.orderId === undo.dropId);
    const items = new Set((o.payload.orderItems as Rows | undefined)?.map((i) => String(i.id)));
    // 合并时换成了保留的单的商品编号的，换回来记
    const swap = undo.trash.find((t) => t.id === r.id && !t.own)?.swap ?? [];
    const was = swapAll(rows, new Map(swap.map(([from, to]) => [to, from])));
    const mine = was.flatMap((a, i) => {
      const id = String(a.orderItemId);
      return items.has(id) && (links.length || id !== rows[i]!.orderItemId || !alive.has(id)) ? [{ a, now: rows[i]! }] : [];
    });
    if (!links.length && !pics.length && !mine.length && !swap.length && !again) continue;
    if (again) {
      undo.added.packages = undo.added.packages.filter((id) => id !== r.packageId);
      // 合着时挂上的那条让开，放回原来那条
      await tx.delete(orderPackages).where(and(eq(orderPackages.orderId, keepId), eq(orderPackages.packageId, r.packageId!)));
    }
    put(o as Log, "orderPackages", links);
    for (const { a, now } of mine) {
      put(o as Log, "orderItemAllocations", [a]);
      if (now.orderItemId !== a.orderItemId) undo.added.allocations.push([String(now.orderItemId), String(now.packageId)]);
    }
    if (swap.length) undo.trash = undo.trash.filter((t) => t.id !== r.id);
    for (const m of pics) {
      const item = (m.orderItemId ?? null) as string | null;
      const to = { orderId: keepId, orderItemId: item && items.has(item) ? (new Map(undo.swap).get(item) ?? null) : item };
      undo.moved.push({ t: "mediaImages", id: String(m.id), own: "orderId", from: { orderId: undo.dropId, orderItemId: item }, to });
      Object.assign(m, to);
    }
    await saveLog(tx, o);
    rows = was;
  }
  return { ...payload, ...(seats.length ? { orderItemAllocations: rows } : {}) };
}

/** 单子上已经有同一个单号的包裹：并成一个。 */
async function joinTwin(tx: AppDb, keepId: string, x: string, homeId: string | undefined, now: Date): Promise<string[]> {
  const boxes = (await tx.select({ p: packages }).from(orderPackages).innerJoin(packages, eq(packages.id, orderPackages.packageId)).where(eq(orderPackages.orderId, keepId))).map((b) => b.p);
  const away = boxes.find((b) => b.id === x);
  const no = trackingText(away?.trackingNo);
  const twins = boxes.filter((b) => b.id !== x && trackingText(b.trackingNo) === no);
  if (!away || no.length < TRACKING_MIN || !twins.length) return [];
  const logs = await stillMerged(tx, { keepId, dropId: keepId });
  const home = logs.find((l) => l.id === homeId);
  const bringers = (id: string) => logs.filter((l) => l !== home && l.undo.added.packages.includes(id));
  // 是保留的单自己的：并进合过来的那个。原来就有两个的不管
  const stay = twins.find((b) => home || bringers(b.id).length);
  if (!stay) return [];
  const outside = await tx.select({ id: orderPackages.orderId }).from(orderPackages).where(and(eq(orderPackages.packageId, x), ne(orderPackages.orderId, keepId)));
  const boxed = await tx.select({ id: consolidationPackages.packageId }).from(consolidationPackages).where(eq(consolidationPackages.packageId, x));
  if (outside.length || boxed.length) return [`单子上有两个 ${away.trackingNo} 的包裹：这一个合过箱或还挂着别的单，没有并成一个`];

  const to = home ?? bringers(stay.id).find((l) => linksOf(l as Log, l.undo.dropId).includes(stay.id)) ?? bringers(stay.id)[0]!;
  const log = to as Log & Other;
  let n = now.getTime() * 1000;
  const { twins: twice, notes } = await twinsOf(tx, keepId, stay.id, { id: x, of: home?.undo.dropId ?? keepId }, logs);
  await absorb(tx, away, stay, [log], now, () => ++n, twice);
  const [link] = await tx.delete(orderPackages).where(and(eq(orderPackages.orderId, keepId), eq(orderPackages.packageId, x))).returning();
  await keepApart(tx, x);
  const seats = await tx.delete(orderItemAllocations).where(eq(orderItemAllocations.packageId, x)).returning();
  if (home) {
    // 它自己的联系、分配上面已经记过
    log.undo.added.packages = log.undo.added.packages.filter((id) => id !== x);
    log.undo.added.allocations = log.undo.added.allocations.filter(([, p]) => p !== x);
    if (bringers(stay.id).length) log.undo.added.packages.push(stay.id);
  } else {
    put(log, "orderPackages", packRows("orderPackages", [link!]));
    // 换上来的那行临时占的不算它自己的，rememberLinks 已经记了原来那行
    put(log, "orderItemAllocations", packRows("orderItemAllocations", seats.filter((a) => !logs.some((l) => l.undo.added.allocations.some(([i, p]) => i === a.orderItemId && p === x)))));
  }
  for (const a of seats) {
    const added = await tx.insert(orderItemAllocations).values({ ...a, packageId: stay.id }).onConflictDoNothing().returning({ id: orderItemAllocations.orderItemId });
    if (added.length) log.undo.added.allocations.push([a.orderItemId, stay.id]);
  }
  // rememberLinks 记在别的那几张里的分配：这个包裹要等 to 恢复了才回来，留在那里，那几张就恢复不了
  for (const o of logs.filter((l) => l !== to)) {
    const [seats, rest] = split(o.payload.orderItemAllocations as Rows | undefined, (a) => a.packageId === x);
    if (!seats.length) continue;
    o.payload.orderItemAllocations = rest;
    if (!home) put(log, "orderItemAllocations", seats);
    await saveLog(tx, o);
  }
  log.undo.swap.push([x, stay.id]);
  await saveLog(tx, to);
  await tx.delete(packages).where(eq(packages.id, x));
  return [`单子上已经有 ${away.trackingNo} 这个包裹，并成了一个；以后恢复合掉的那张，会再分开`, ...notes];
}
