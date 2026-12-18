/**
 * 订单列表预热（v1.9.2）：让打开看板时 GET /api/orders?view=board 基本都命中缓存。
 *
 * - 启动后先准备一次。
 * - 每次写入后，等安静 QUIET_MS（连着写就一直往后推）再在后台重新准备一次。
 * - 只在最近 ACTIVE_MS 内有人读过看板列表时才重新准备：没人用就不白占数据库。
 *
 * 预热和页面请求用同一个 orderListBody（同一个缓存键），页面请求赶上预热正在查时，
 * 会直接共用那一次查询。
 */
import type { AppDb } from "../db/client.ts";
import { onWrite } from "../db/writeEpoch.ts";

const QUIET_MS = 1500;
const ACTIVE_MS = 30 * 60_000;

let lastBoardRead = 0;

/** 看板页面读了一次完整列表（routes/orders.ts 调）。 */
export function noteBoardListRead(now = Date.now()) {
  lastBoardRead = now;
}

export function startOrderListWarmer(
  db: AppDb,
  build: (db: AppDb) => Promise<unknown>,
  opts: { quietMs?: number; activeMs?: number; now?: () => number } = {},
): () => void {
  const quietMs = opts.quietMs ?? QUIET_MS;
  const activeMs = opts.activeMs ?? ACTIVE_MS;
  const now = opts.now ?? Date.now;
  let timer: NodeJS.Timeout | null = null;

  const warm = () => {
    void build(db).catch((err: unknown) => {
      console.warn("[warm] 订单列表预热失败（不影响使用）：", err instanceof Error ? err.message : err);
    });
  };

  warm();
  const stop = onWrite(db, () => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      timer = null;
      if (now() - lastBoardRead <= activeMs) warm();
    }, quietMs);
    timer.unref?.();
  });
  return () => {
    stop();
    if (timer) clearTimeout(timer);
  };
}
