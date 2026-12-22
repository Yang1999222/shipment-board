/**
 * 最近一次「有人在用」的请求（v2.17.3）：自动备份挑没人用的时候跑（services/autoBackup.ts）。
 *
 * 页面开着时自己定时拉的几个接口（同步状态 2 分钟一次、Google 状态 1 分钟一次）
 * 和健康检查不算，不然只要页面开着就永远「有人在用」。
 */
const BACKGROUND_GETS = new Set(["/api/health", "/api/sync/status", "/api/sync/notion", "/api/google/status"]);

let lastUserRequest = 0;

export function noteRequest(method: string, path: string, now = Date.now()): void {
  if (!path.startsWith("/api/")) return;
  if (method === "GET" && BACKGROUND_GETS.has(path)) return;
  lastUserRequest = now;
}

/** 距最近一次有人用过多久；启动后还没人用过 = Infinity。 */
export function msSinceUserRequest(now = Date.now()): number {
  return lastUserRequest ? now - lastUserRequest : Infinity;
}

/** 测试用。 */
export function resetActivity(): void {
  lastUserRequest = 0;
}
