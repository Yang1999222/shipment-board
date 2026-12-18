/**
 * 恢复模式: the database could not be opened or failed the self-check.
 *
 * The board still starts so the page can say what happened and offer the
 * backups to go back to; every other API answers 503. Choosing a backup works
 * like the normal restore (runs at the next start); the broken folder is kept
 * as `pglite.before-restore`, never deleted.
 */
import type { IncomingMessage, ServerResponse } from "node:http";
import { configuredBoardToken } from "./auth.ts";
import { readBody, send } from "./http/respond.ts";
import { BOOT_ID, canRestart, scheduleRestart } from "./lifecycle.ts";
import { checkRateLimit } from "./rateLimit.ts";
import { getDataDir } from "./db/client.ts";
import { lastRestore, listSnapshots, pendingRestore, requestRestore, restoreStatus } from "./services/snapshots.ts";
import { appVersion } from "./services/about.ts";

/** open_failed: PGlite would not start · check_failed: tables unreadable · upgrade_backup: the 升级前 backup failed. */
export type RecoveryKind = "open_failed" | "check_failed" | "upgrade_backup";

export type RecoveryState = { kind: RecoveryKind; message: string; at: string; detail: string[] };

let state: RecoveryState | null = null;

export function enterRecovery(kind: RecoveryKind, message: string, detail: string[] = []) {
  state = { kind, message, at: new Date().toISOString(), detail };
}

export function recoveryState(): RecoveryState | null {
  return state;
}

export function recoveryPayload() {
  const pending = pendingRestore();
  return {
    ok: true as const,
    recovery: state,
    version: appVersion(),
    database: getDataDir(),
    snapshots: listSnapshots(),
    pending: pending ? { id: pending.id, requestedAt: pending.requestedAt } : null,
    last: lastRestore(),
    canRestart: canRestart(),
  };
}

/** Handles /api/* in 恢复模式. Returns false for non-API paths (static files). */
export async function handleRecovery(req: IncomingMessage, res: ServerResponse, path: string): Promise<boolean> {
  const method = req.method || "GET";
  if (path === "/api/health" && method === "GET") {
    send(res, 200, { ok: true, authRequired: Boolean(configuredBoardToken()), boot: BOOT_ID, recovery: true });
    return true;
  }
  if (path === "/api/recovery" && method === "GET") {
    send(res, 200, recoveryPayload());
    return true;
  }
  if (path === "/api/recovery/restore" && method === "POST") {
    const limited = checkRateLimit("restore");
    if (!limited.ok) {
      send(res, 429, { ok: false, message: limited.message });
      return true;
    }
    const body = ((await readBody(req)) ?? {}) as Record<string, unknown>;
    const r = await requestRestore(null, body.id, body.password);
    if (!r.ok) {
      send(res, restoreStatus(r.code), { ok: false, code: r.code, message: r.message });
      return true;
    }
    console.log(`[recovery] 选择恢复到 ${r.snapshot.id}`);
    const restarting = scheduleRestart("恢复模式里选了备份");
    send(res, 200, {
      ...recoveryPayload(),
      restarting,
      message: restarting
        ? "看板正在重启并恢复这份备份，几秒后页面会自动刷新。"
        : "已安排好：关掉黑色窗口再重新打开看板，就会恢复到这份备份。",
    });
    return true;
  }
  if (path === "/api/restart" && method === "POST") {
    const ok = scheduleRestart("恢复模式里点了重启");
    send(res, ok ? 200 : 409, ok ? { ok: true, restarting: true } : { ok: false, code: "no_supervisor", message: "关掉运行看板的窗口再重新打开。" });
    return true;
  }
  if (path === "/api/client-error" && method === "POST") {
    if (!checkRateLimit("client_error").ok) {
      send(res, 429, { ok: false, message: "太频繁" });
      return true;
    }
    const body = ((await readBody(req)) ?? {}) as Record<string, unknown>;
    console.error(`[页面错误] （恢复模式）${String(body.message || "").slice(0, 300)}`);
    send(res, 200, { ok: true });
    return true;
  }
  if (path.startsWith("/api/")) {
    send(res, 503, {
      ok: false,
      code: "recovery",
      message: `数据库打不开，看板处于恢复模式：${state?.message ?? ""}`.slice(0, 400),
    });
    return true;
  }
  return false;
}
