/**
 * 按表记住读出来的结果：`tables` 这几张表没再写过，就给上次那份（正在读的也共用）。
 * `tables` 要写全：漏一张，那张表改了还会给旧的。跑测试时会核对，漏了当场报错（onlyReads）。
 * 没装计数的库、事务里的 tx 每次都现读。
 * 除了数据还看别的（比如今天几号），放进 `stamp`，变了也重读。给出去的是同一份，调用方不要改它。
 */
import { noteTables, onlyReads, tablesEpoch } from "./writeEpoch.ts";

type Entry = { epoch: number; stamp: string; value: Promise<unknown> };
const kept = new WeakMap<object, Map<string, Entry>>();

export function keep<T>(db: object, key: string, tables: readonly string[], build: () => Promise<T>, stamp = ""): Promise<T> {
  // 给的是记住的那份时不会真去查，它看的表也要算外面那份的
  noteTables(tables);
  // 先记计数再读：读的时候有人写，计数就和这份对不上，下次重读
  const epoch = tablesEpoch(db, tables);
  // drizzle 的查询每 await 一次就查一次，要先落成结果再记住
  const run = () => onlyReads(tables, async () => build());
  if (epoch === null) return run();
  let map = kept.get(db);
  if (!map) kept.set(db, (map = new Map()));
  const hit = map.get(key);
  if (hit?.epoch === epoch && hit.stamp === stamp) return hit.value as Promise<T>;
  const entry: Entry = { epoch, stamp, value: run() };
  map.set(key, entry);
  entry.value.catch(() => map.get(key) === entry && map.delete(key));
  return entry.value as Promise<T>;
}
