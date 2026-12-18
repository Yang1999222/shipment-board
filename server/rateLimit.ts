/**
 * Simple in-process sliding-window rate limit for expensive sync routes.
 * Shared across mail sync / track poll / notion mirror / package refresh.
 */

type Bucket = { times: number[] };

const buckets = new Map<string, Bucket>();

export type RateLimitResult =
  | { ok: true }
  | { ok: false; retryAfterSec: number; message: string };

function windowMs(): number {
  const sec = Number(process.env.API_RATE_WINDOW_SEC || 60);
  return Math.max(5, sec) * 1000;
}

function maxHits(kind: string): number {
  const defaults: Record<string, number> = {
    mail_sync: 6,
    daily_sync: 6,
    track_poll: 12,
    track_refresh: 30,
    notion_sync: 6,
    ledger_export: 4,
    // 测试连接 calls the real provider: keep it from burning quota.
    provider_test: 10,
    // 邮箱「测试连接」logs in to the real mail server.
    mail_test: 10,
    // 刷新汇率 calls free public APIs: be a polite client.
    fx_refresh: 6,
    // 数据存放位置: creates folders on disk.
    storage: 10,
    // 关联文档时边打字边搜云端硬盘（v2.8.0）。
    google_drive: 60,
    // 上传图片（v2.13.0）：一次选好几张也够用。
    image_upload: 60,
    // 从链接取图（v2.14.0）：表格导入一次可能有几十张。
    image_fetch: 120,
    // 批量表格导入（v2.14.0）
    table_import: 10,
    // Page crash reports: a render loop must not flood the log file.
    client_error: 20,
    // 恢复备份 snapshots the whole database first.
    restore: 5,
    // 登录: tries per minute and address, so a password cannot be guessed fast.
    login: 10,
    // Wrong X-Board-Token / Bearer headers per minute and address (v2.36.1).
    board_token: 10,
    // Wrong 查件推送 tokens per minute and address (v2.36.1).
    webhook_token: 10,
  };
  const envKey = `API_RATE_MAX_${kind.toUpperCase()}`;
  const fromEnv = Number(process.env[envKey] || 0);
  if (fromEnv > 0) return fromEnv;
  return defaults[kind] ?? 20;
}

export function checkRateLimit(
  kind: string,
  key = "global",
): RateLimitResult {
  const id = `${kind}:${key}`;
  const now = Date.now();
  const win = windowMs();
  const max = maxHits(kind);
  let bucket = buckets.get(id);
  if (!bucket) {
    bucket = { times: [] };
    buckets.set(id, bucket);
  }
  bucket.times = bucket.times.filter((t) => now - t < win);
  if (bucket.times.length >= max) {
    const oldest = bucket.times[0] || now;
    const retryAfterSec = Math.max(1, Math.ceil((win - (now - oldest)) / 1000));
    return {
      ok: false,
      retryAfterSec,
      message: `操作过于频繁（${kind}），请 ${retryAfterSec}s 后再试`,
    };
  }
  bucket.times.push(now);
  return { ok: true };
}

/**
 * Is this key over its limit right now? Unlike checkRateLimit this does not
 * count as a hit: used before checking a secret, so a locked-out address gets
 * no answer about whether its guess was right (v2.36.1).
 */
export function peekRateLimit(kind: string, key = "global"): RateLimitResult {
  const bucket = buckets.get(`${kind}:${key}`);
  if (!bucket) return { ok: true };
  const now = Date.now();
  const win = windowMs();
  bucket.times = bucket.times.filter((t) => now - t < win);
  if (bucket.times.length < maxHits(kind)) return { ok: true };
  const oldest = bucket.times[0] || now;
  const retryAfterSec = Math.max(1, Math.ceil((win - (now - oldest)) / 1000));
  return { ok: false, retryAfterSec, message: `操作过于频繁（${kind}），请 ${retryAfterSec}s 后再试` };
}

/** Count one wrong guess (after a secret did not match). */
export function recordRateLimitHit(kind: string, key = "global"): void {
  const id = `${kind}:${key}`;
  let bucket = buckets.get(id);
  if (!bucket) {
    bucket = { times: [] };
    buckets.set(id, bucket);
  }
  bucket.times.push(Date.now());
}

/** Test helper */
export function resetRateLimits() {
  buckets.clear();
}
