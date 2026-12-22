/**
 * 读接口结果缓存（v1.9.1）：GET /api/orders；v2.17.1 起还有 GET /api/forwarding、GET /api/tasks；v2.60.2 起还有 GET /api/product-presets、GET /api/places/unknown。
 *
 * - 按数据库写入计数（server/db/writeEpoch.ts）判断数据有没有变：
 *   没变就直接回上次的结果（连 gzip 好的字节一起），不再查库、转 JSON、压缩。
 * - 同时来的相同请求只查一次，大家共用（200 个并发读不再排 200 次队）。
 * - 查询期间有写入（计数前后不一样）：这次结果照样回给已经在等的请求，但不留作缓存。
 * - 每个库最多留 8 个不同的地址（筛选参数不同算不同地址）。
 * - 按角色分开存（v3.1）：管理员和成员看到的一样，共用一份；帮手的删掉了成本和利润，单独存，
 *   也不占看板自己的 8 个位置。所以 build 的结果不能因「管理员还是成员」而不同，不同的别走缓存。
 */
import { promisify } from "node:util";
import { gzip as gzipCb } from "node:zlib";
import { writeEpoch } from "../db/writeEpoch.ts";
import { cacheAudience, jsonForRole, jsonTextForRole } from "./roleView.ts";

const gzip = promisify(gzipCb);

export type PreparedJson = {
  json: string;
  /** gzip 结果，第一次有客户端要时才压缩，之后复用 */
  gzipped: () => Promise<Buffer>;
};

type Entry = { epoch: number; value: Promise<PreparedJson> };

const MAX_KEYS = 8;
/** 库 → 角色 → 地址 */
const caches = new WeakMap<object, Map<string, Map<string, Entry>>>();

export const readCacheStats = { hits: 0, shared: 0, misses: 0 };

/** 已经拼好的 JSON 文本（v2.1.0，看板列表的增量快照用）：prepare 不再转一次。 */
export class RawJson {
  readonly json: string;
  constructor(json: string) {
    this.json = json;
  }
}

function prepare(body: unknown): PreparedJson {
  const json = body instanceof RawJson ? jsonTextForRole(body.json) : jsonForRole(body);
  let gz: Promise<Buffer> | null = null;
  return { json, gzipped: () => (gz ??= gzip(json, { level: 6 })) };
}

export function cachedRead(db: object, key: string, build: () => Promise<unknown>): Promise<PreparedJson> {
  const start = writeEpoch(db);
  if (start === null) return build().then(prepare);

  let byRole = caches.get(db);
  if (!byRole) caches.set(db, (byRole = new Map()));
  const audience = cacheAudience();
  let map = byRole.get(audience);
  if (!map) byRole.set(audience, (map = new Map()));
  const hit = map.get(key);
  if (hit && hit.epoch === start) {
    readCacheStats.hits++;
    // LRU：刚用过的挪到最后
    map.delete(key);
    map.set(key, hit);
    return hit.value;
  }

  readCacheStats.misses++;
  const value = build().then(prepare);
  const entry: Entry = { epoch: start, value };
  map.set(key, entry);
  while (map.size > MAX_KEYS) map.delete(map.keys().next().value as string);

  value.then(
    () => {
      // 查询期间有人写过：结果不可信为「当前」，不留
      if (writeEpoch(db) !== start && map.get(key) === entry) map.delete(key);
    },
    () => {
      if (map.get(key) === entry) map.delete(key);
    },
  );
  return value;
}
