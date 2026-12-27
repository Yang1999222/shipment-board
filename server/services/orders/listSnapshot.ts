/**
 * 看板订单列表的增量快照（v2.1.0）。
 *
 * 以前任何写入之后，GET /api/orders?view=board 都要把 5000 单整张表重新查一遍、
 * 转成 JSON（约 0.6 s），查的时候数据库别的请求也得排队。现在：
 *
 * - 第一次照旧整张查，但把每一单的 JSON 分开存着；
 * - 之后只看 order_list_changes（触发器记的「哪些订单变了」，见 migrate.ts 0007），
 *   只重查这几单、只重新转这几单的 JSON，再按原顺序拼起来；
 * - 「哪件在哪个包裹」（order_item_allocations）没有触发器：改它的地方要么在同一个事务里也改了订单、
 *   商品行、包裹联系（触发器记得到），要么调 noteOrderListChange 记一笔；
 * - 记录里有 NULL（汇率变了）或一次变动太多，就整张重查；
 * - 只用在不带筛选的看板列表；带筛选的、`view=full` 的照旧直接查。
 *
 * 顺序：先读变动序号，再查数据。查的时候又有写入的话，那些变动序号更大，
 * 下次会再查一遍（重查是幂等的），不会漏。
 * 快照只存在内存里；恢复备份要重启服务，重启后从头整张查。
 */
import { sql } from "drizzle-orm";
import type { AppDb } from "../../db/client.ts";
import { orderListChanges } from "../../db/schema.ts";
import { listOrders, listOrdersByIds } from "./queries.ts";

/** 一次变动超过这么多单就整张重查（导入、批量操作）。 */
const MAX_PATCH = 500;
/** 已经用过的变动记录累计到这么多条就删掉。 */
const PRUNE_AFTER = 5000;

type Row = { id: string; updatedAt: Date | string | null };
type Entry = { id: string; at: number; json: string };
type Snapshot = { seq: number; prunedSeq: number; entries: Entry[] };

const snapshots = new WeakMap<object, Snapshot>();
const locks = new WeakMap<object, Promise<unknown>>();

export const listSnapshotStats = { full: 0, patched: 0, unchanged: 0, patchedOrders: 0 };

const atOf = (v: Row["updatedAt"]) => (v == null ? 0 : new Date(v).getTime());

/** 新的在前；同一毫秒按 id，整张查和增量拼出来的顺序完全一样。 */
function byNewest(a: Entry, b: Entry) {
  return b.at - a.at || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
}

function toEntries(rows: Row[]): Entry[] {
  return rows.map((r) => ({ id: r.id, at: atOf(r.updatedAt), json: JSON.stringify(r) }));
}

async function maxSeq(db: AppDb): Promise<number> {
  const res = await db.execute(sql`SELECT coalesce(max(seq), 0)::bigint AS seq FROM order_list_changes`);
  return Number((res as unknown as { rows: { seq: string | number }[] }).rows[0]?.seq ?? 0);
}

async function changesSince(db: AppDb, seq: number): Promise<{ upto: number; all: boolean; ids: string[] }> {
  const res = await db.execute(
    sql`SELECT seq, order_id FROM order_list_changes WHERE seq > ${seq} ORDER BY seq`,
  );
  const rows = (res as unknown as { rows: { seq: string | number; order_id: string | null }[] }).rows;
  let upto = seq;
  let all = false;
  const ids = new Set<string>();
  for (const r of rows) {
    upto = Math.max(upto, Number(r.seq));
    if (r.order_id === null) all = true;
    else ids.add(r.order_id);
  }
  return { upto, all, ids: [...ids] };
}

async function fullBuild(db: AppDb): Promise<Snapshot> {
  const seq = await maxSeq(db);
  const rows = (await listOrders(db, {}, "board")) as Row[];
  listSnapshotStats.full++;
  return { seq, prunedSeq: seq, entries: toEntries(rows).sort(byNewest) };
}

async function refresh(db: AppDb): Promise<Snapshot> {
  const prev = snapshots.get(db);
  if (!prev) return fullBuild(db);
  const { upto, all, ids } = await changesSince(db, prev.seq);
  if (all || ids.length > MAX_PATCH) return fullBuild(db);
  if (!ids.length) {
    listSnapshotStats.unchanged++;
    return prev;
  }
  const fresh = toEntries((await listOrdersByIds(db, ids, "board")) as Row[]);
  const touched = new Set(ids);
  const entries = prev.entries.filter((e) => !touched.has(e.id)).concat(fresh).sort(byNewest);
  listSnapshotStats.patched++;
  listSnapshotStats.patchedOrders += ids.length;
  const next: Snapshot = { seq: upto, prunedSeq: prev.prunedSeq, entries };
  if (upto - next.prunedSeq > PRUNE_AFTER) {
    await db.execute(sql`DELETE FROM order_list_changes WHERE seq <= ${upto}`);
    next.prunedSeq = upto;
  }
  return next;
}

/**
 * 看板订单列表的响应 JSON（`{"ok":true,"orders":[…]}`），和
 * `JSON.stringify({ ok: true, orders: await listOrders(db, {}, "board") })` 内容相同
 * （顺序：updatedAt 新的在前，同一毫秒按 id）。同一个库同时只算一次。
 */
export function boardOrderListJson(db: AppDb): Promise<string> {
  const run = (locks.get(db) ?? Promise.resolve())
    .catch(() => undefined)
    .then(async () => {
      const snap = await refresh(db);
      snapshots.set(db, snap);
      return `{"ok":true,"orders":[${snap.entries.map((e) => e.json).join(",")}]}`;
    });
  locks.set(db, run);
  return run;
}

/**
 * 订单相关数据的版本号（v2.2.1，账单缓存用）：order_list_changes 序列的当前值。
 * 只增不减（删掉已用过的变动记录也不会回退），orders / 商品 / 包裹 / 事件 / 汇率
 * 任何一处变了它就变。
 */
export async function orderDataVersion(db: AppDb): Promise<string> {
  const res = await db.execute(
    sql`SELECT last_value::text AS v, is_called FROM order_list_changes_seq_seq`,
  );
  const row = (res as unknown as { rows: { v: string; is_called: boolean }[] }).rows[0];
  return row ? `${row.v}:${row.is_called ? 1 : 0}` : "0";
}

/** 这几单在列表里要重查：改了触发器看不见的东西（order_item_allocations）时，在同一个事务里记一笔。 */
export async function noteOrderListChange(db: Pick<AppDb, "insert">, orderIds: readonly string[]): Promise<void> {
  if (orderIds.length) await db.insert(orderListChanges).values(orderIds.map((orderId) => ({ orderId })));
}

/** 测试用：丢掉这个库的快照。 */
export function dropListSnapshot(db: AppDb): void {
  snapshots.delete(db);
}
