/**
 * 写入计数（v1.9.1）：数据库每执行一条可能改数据的语句，这个数就加 1。
 * 读接口的结果可以按它缓存（server/http/readCache.ts）：计数没变，数据就没变。
 *
 * 做法是包住这个 PGlite 实例的 query / exec / transaction：
 * - 以 SELECT 开头的语句是读，不计；CHECKPOINT 只是落盘，也不计；
 * - 其他一律算写（INSERT / UPDATE / DELETE / DDL / WITH … 都算，宁可多算）；
 * - 事务整个算写。
 * 写语句执行前和执行后各加一次：和它有任何重叠的读，前后看到的计数都不一样，不会被缓存。
 *
 * 另外按表各记一个数（tablesEpoch）：只看几张表的结果，别的表写了不用重算。
 * 改了哪几张表从语句里认：insert into / update / delete from 后面的表，删的时候连级联删到的一起算；
 * 认不出来的（DDL、exec、别的开头）当成每张表都改了。触发器只往 order_list_changes 记一笔，没人按它缓存。
 */
import { AsyncLocalStorage } from "node:async_hooks";
import type { PGlite, Transaction } from "@electric-sql/pglite";
import { getTableName, is } from "drizzle-orm";
import { PgTable } from "drizzle-orm/pg-core";
import * as schema from "./schema.ts";

type Tracker = { epoch: number; /** 认不出改了哪张表的写 */ all: number; tables: Map<string, number>; listeners: Set<() => void> };

const TABLES: ReadonlySet<string> = new Set(Object.values(schema).flatMap((t) => (is(t, PgTable) ? [getTableName(t)] : [])));

/** 删左边的行，右边的行会跟着删掉或清掉一列。和库里的外键一致（tests/server/writeTables.test.ts 对着真库核）。 */
export const CASCADES: Readonly<Record<string, readonly string[]>> = {
  brands: ["product_brands", "stock_units"],
  categories: ["order_categories"],
  consolidations: ["consolidation_packages"],
  import_batches: ["import_batch_items"],
  listings: ["market_prices", "stock_units"],
  order_items: ["media_images", "order_item_allocations", "stock_units"],
  orders: ["media_images", "notion_mirrors", "order_categories", "order_items", "order_packages", "order_tags"],
  packages: ["consolidation_packages", "media_images", "order_item_allocations", "order_packages", "package_forwarding", "package_inbound", "package_legs", "stock_units"],
  sales: ["sale_lines"],
  sales_import_batches: ["sales"],
  source_records: ["mail_marks"],
  stock_units: ["stock_moves"],
  tags: ["order_tags"],
  tasks: ["task_externals", "task_links"],
};

const trackers = new WeakMap<object, Tracker>();

const READ_ONLY = /^(?:\s|\/\*[\s\S]*?\*\/|--[^\n]*\n|\()*(?:select|checkpoint)\b/i;

/** 这条 SQL 不改数据吗（只认 SELECT 和 CHECKPOINT 开头）。 */
export function isReadOnlySql(sqlText: unknown): boolean {
  return typeof sqlText === "string" && READ_ONLY.test(sqlText);
}

const LEAD = String.raw`^(?:\s|/\*[\s\S]*?\*/|--[^\n]*\n|\()*`;
/** 事务里的记号，自己不改数据 */
const MARKER = new RegExp(`${LEAD}(?:savepoint|release|rollback|set\\s+transaction)\\b`, "i");
const WRITES = new RegExp(`${LEAD}(?:insert|update|delete|with)\\b`, "i");
// 「on conflict do update set」「for (no key) update」里的 update 后面不是表名
const TARGET = /\b(insert\s+into|delete\s+from|(?<!\b(?:do|for|key)\s+)update)\s+(?:only\s+)?(?:"?public"?\s*\.\s*)?"?([a-z_][a-z0-9_]*)"?/gi;

/** 这条语句改了哪几张表；一张都没改是空的，认不出来是 null（当成都改了）。 */
export function tablesWritten(sqlText: unknown): string[] | null {
  if (typeof sqlText !== "string") return null;
  if (READ_ONLY.test(sqlText) || MARKER.test(sqlText)) return [];
  if (!WRITES.test(sqlText)) return null;
  const out = new Set<string>();
  const dropped = new Set<string>();
  const drop = (table: string) => {
    if (dropped.has(table)) return;
    dropped.add(table);
    out.add(table);
    for (const t of CASCADES[table] ?? []) drop(t);
  };
  for (const [, verb, name] of sqlText.matchAll(TARGET)) {
    const table = name!.toLowerCase();
    if (!TABLES.has(table)) return null;
    out.add(table);
    if (/^delete/i.test(verb!)) drop(table);
  }
  return out.size ? [...out] : null;
}

/** 测试里核对用：正在算的这份说好了只看哪几张表 */
const reading = process.env.VITEST ? new AsyncLocalStorage<{ said: ReadonlySet<string>; extra: Set<string> }>() : null;
const SOURCE = /\b(?:from|join)\s+(?:only\s+)?(?:"?public"?\s*\.\s*)?"?([a-z_][a-z0-9_]*)"?/gi;

/** 外面正在算的那份也看了这几张表 */
export function noteTables(tables: Iterable<string>): void {
  const now = reading?.getStore();
  if (now) for (const t of tables) if (TABLES.has(t) && !now.said.has(t)) now.extra.add(t);
}
const noteReads = (sqlText: string) => reading?.getStore() && noteTables([...sqlText.matchAll(SOURCE)].map((m) => m[1]!));

/** `run` 只看 `tables` 这几张表。跑测试时核对，多看了一张就报错；平时直接跑。 */
export async function onlyReads<T>(tables: readonly string[], run: () => Promise<T>): Promise<T> {
  if (!reading) return run();
  noteTables(tables);
  const extra = new Set<string>();
  const out = await reading.run({ said: new Set(tables), extra }, run);
  if (extra.size) throw new Error(`还看了没写上的表：${[...extra].join("、")}`);
  return out;
}

/** 给 PGlite 实例装上计数；`db` 是同一个库的 drizzle 对象，用来查计数。 */
export function trackWrites(client: PGlite, db: object): void {
  const t: Tracker = { epoch: 0, all: 0, tables: new Map(), listeners: new Set() };
  trackers.set(db, t);
  trackers.set(client, t);

  const query = client.query.bind(client);
  const exec = client.exec.bind(client);
  const transaction = client.transaction.bind(client);

  const bump = (tables: Iterable<string> | null) => {
    if (!tables) t.all++;
    else for (const name of tables) t.tables.set(name, (t.tables.get(name) ?? 0) + 1);
  };

  /** `wrote`：改到的表。事务里边做边加，做完再各加一次。 */
  async function asWrite<T>(run: () => Promise<T>, wrote: { all: boolean; tables: Set<string> }): Promise<T> {
    const count = () => {
      t.epoch++;
      if (wrote.all) bump(null);
      bump(wrote.tables);
    };
    count();
    try {
      return await run();
    } finally {
      count();
      for (const fn of t.listeners) {
        try {
          fn();
        } catch {
          // a listener must never break a write
        }
      }
    }
  }
  const of = (sqlText: unknown) => {
    const tables = tablesWritten(sqlText);
    return { all: !tables, tables: new Set(tables ?? []) };
  };

  client.query = ((sqlText: string, ...rest: unknown[]) =>
    isReadOnlySql(sqlText)
      ? (noteReads(sqlText), query(sqlText, ...(rest as [])))
      : asWrite(() => query(sqlText, ...(rest as [])), of(sqlText))) as PGlite["query"];
  client.exec = ((...args: Parameters<PGlite["exec"]>) => asWrite(() => exec(...args), of(null))) as PGlite["exec"];
  client.transaction = (<T>(run: (tx: Transaction) => Promise<T>) => {
    const wrote = { all: false, tables: new Set<string>() };
    const note = (sqlText: unknown) => {
      const { all, tables } = of(sqlText);
      if (all && !wrote.all) bump(null);
      bump([...tables].filter((name) => !wrote.tables.has(name)));
      wrote.all ||= all;
      for (const name of tables) wrote.tables.add(name);
    };
    return asWrite(
      () =>
        transaction((tx) => {
          const seen = Object.create(tx) as Transaction;
          seen.query = ((sqlText: string, ...rest: unknown[]) => (note(sqlText), tx.query(sqlText, ...(rest as [])))) as Transaction["query"];
          seen.exec = (...args) => (note(null), tx.exec(...args));
          seen.sql = ((...args: Parameters<Transaction["sql"]>) => (note(null), tx.sql(...args))) as Transaction["sql"];
          return run(seen);
        }),
      wrote,
    );
  }) as PGlite["transaction"];
}

/** 当前写入计数；没装计数的库（测试里自己 new 的）返回 null，调用方就别缓存。 */
export function writeEpoch(dbOrClient: object): number | null {
  return trackers.get(dbOrClient)?.epoch ?? null;
}

/** 这几张表的写入计数：没变，这几张表的数据就没变。没装计数的库、事务里的 tx 返回 null。 */
export function tablesEpoch(dbOrClient: object, tables: readonly string[]): number | null {
  const t = trackers.get(dbOrClient);
  if (!t) return null;
  let n = t.all;
  for (const name of tables) {
    // order_list_changes 是触发器写的，从语句里看不出来
    if (!TABLES.has(name) || name === "order_list_changes") throw new Error(`不能按这张表记：${name}`);
    n += t.tables.get(name) ?? 0;
  }
  return n;
}

/** 每次写完调用 `fn`（读缓存预热用）；返回取消函数。没装计数的库什么也不做。 */
export function onWrite(dbOrClient: object, fn: () => void): () => void {
  const t = trackers.get(dbOrClient);
  if (!t) return () => {};
  t.listeners.add(fn);
  return () => t.listeners.delete(fn);
}
