/**
 * 写入计数（v1.9.1）：数据库每执行一条可能改数据的语句，这个数就加 1。
 * 读接口的结果可以按它缓存（server/http/readCache.ts）：计数没变，数据就没变。
 *
 * 做法是包住这个 PGlite 实例的 query / exec / transaction：
 * - 以 SELECT 开头的语句是读，不计；CHECKPOINT 只是落盘，也不计；
 * - 其他一律算写（INSERT / UPDATE / DELETE / DDL / WITH … 都算，宁可多算）；
 * - 事务整个算写。
 * 写语句执行前和执行后各加一次：和它有任何重叠的读，前后看到的计数都不一样，不会被缓存。
 */
import type { PGlite } from "@electric-sql/pglite";

type Tracker = { epoch: number; listeners: Set<() => void> };

const trackers = new WeakMap<object, Tracker>();

const READ_ONLY = /^(?:\s|\/\*[\s\S]*?\*\/|--[^\n]*\n|\()*(?:select|checkpoint)\b/i;

/** 这条 SQL 不改数据吗（只认 SELECT 和 CHECKPOINT 开头）。 */
export function isReadOnlySql(sqlText: unknown): boolean {
  return typeof sqlText === "string" && READ_ONLY.test(sqlText);
}

/** 给 PGlite 实例装上计数；`db` 是同一个库的 drizzle 对象，用来查计数。 */
export function trackWrites(client: PGlite, db: object): void {
  const t: Tracker = { epoch: 0, listeners: new Set() };
  trackers.set(db, t);
  trackers.set(client, t);

  const query = client.query.bind(client);
  const exec = client.exec.bind(client);
  const transaction = client.transaction.bind(client);

  async function asWrite<T>(run: () => Promise<T>): Promise<T> {
    t.epoch++;
    try {
      return await run();
    } finally {
      t.epoch++;
      for (const fn of t.listeners) {
        try {
          fn();
        } catch {
          // a listener must never break a write
        }
      }
    }
  }

  client.query = ((sqlText: string, ...rest: unknown[]) =>
    isReadOnlySql(sqlText)
      ? query(sqlText, ...(rest as []))
      : asWrite(() => query(sqlText, ...(rest as [])))) as PGlite["query"];
  client.exec = ((...args: Parameters<PGlite["exec"]>) => asWrite(() => exec(...args))) as PGlite["exec"];
  client.transaction = ((...args: Parameters<PGlite["transaction"]>) =>
    asWrite(() => transaction(...args))) as PGlite["transaction"];
}

/** 当前写入计数；没装计数的库（测试里自己 new 的）返回 null，调用方就别缓存。 */
export function writeEpoch(dbOrClient: object): number | null {
  return trackers.get(dbOrClient)?.epoch ?? null;
}

/** 每次写完调用 `fn`（读缓存预热用）；返回取消函数。没装计数的库什么也不做。 */
export function onWrite(dbOrClient: object, fn: () => void): () => void {
  const t = trackers.get(dbOrClient);
  if (!t) return () => {};
  t.listeners.add(fn);
  return () => t.listeners.delete(fn);
}
