/**
 * 备份与恢复 (设置页): list snapshots, choose one to go back to, restart.
 * The restore itself runs at the next start (server/services/snapshots.ts).
 */
import { currentActor, currentIdentity } from "../identity.ts";
import type { Route, RouteContext } from "../http/router.ts";
import { readBody, send } from "../http/respond.ts";
import { checkRateLimit } from "../rateLimit.ts";
import { auditLogs } from "../db/schema.ts";
import { getDbClient } from "../db/client.ts";
import { canRestart, scheduleRestart, scheduleStop } from "../lifecycle.ts";
import { backupPassword, backupPasswordFromEnv, backupSchedule } from "../services/autoBackup.ts";
import { saveBackupPassword } from "../services/appSettings.ts";
import { MIN_PASSWORD } from "../../scripts/lib/backupCrypto.mjs";
import { OFFSITE_MAX, addOffsite, offsiteSuggestions, offsiteTargets, offsiteView, refreshOffsite, removeOffsite } from "../services/offsiteBackup.ts";
import { lastDbCheck } from "../services/dbCheck.ts";
import {
  cancelRestore,
  lastRestore,
  listSnapshots,
  pendingRestore,
  requestRestore,
  restoreStatus,
} from "../services/snapshots.ts";
import { readDataVersion } from "../services/upgradeGuard.ts";
import { appVersion } from "../services/about.ts";

export function backupsPayload() {
  const pending = pendingRestore();
  return {
    ok: true as const,
    version: appVersion(),
    snapshots: listSnapshots(),
    schedule: backupSchedule(),
    pending: pending ? { id: pending.id, requestedAt: pending.requestedAt, safety: pending.safety } : null,
    last: lastRestore(),
    upgrades: (readDataVersion()?.history ?? []).slice().reverse(),
    check: lastDbCheck(),
    canRestart: canRestart(),
    encryption: backupEncryption(),
    // 文件夹路径只给管理员看
    offsite: currentIdentity().role === "admin" ? { targets: offsiteView(), suggestions: offsiteSuggestions(), max: OFFSITE_MAX } : null,
  };
}

/** 备份密码: whether new backups are encrypted, and where the password comes from. Never the password. */
export function backupEncryption() {
  return { on: Boolean(backupPassword()), fromEnv: backupPasswordFromEnv(), minLength: MIN_PASSWORD };
}


export const backupRoutes: Route[] = [
  {
    method: "GET",
    // 成员能看列表（异地备份的路径只给管理员），改动都要管理员
    pattern: "/api/backups",
    handle: async ({ res }) => {
      if (currentIdentity().role === "admin") await refreshOffsite();
      send(res, 200, backupsPayload());
    },
  },
  {
    // { id } from GET /api/backups. Snapshots the current data first.
    method: "POST",
    pattern: "/api/backups/restore",
    role: "admin",
    handle: async ({ req, res, db }) => {
      const limited = checkRateLimit("restore");
      if (!limited.ok) {
        send(res, 429, { ok: false, message: limited.message });
        return;
      }
      const body = ((await readBody(req)) ?? {}) as Record<string, unknown>;
      const result = await requestRestore(getDbClient(), body.id, body.password);
      if (!result.ok) {
        send(res, restoreStatus(result.code), { ok: false, code: result.code, message: result.message });
        return;
      }
      try {
        await db.insert(auditLogs).values({
          actor: currentActor(),
          action: "backup.restore_requested",
          objectType: "backup",
          objectId: null,
          summary: `选择恢复到备份 ${result.snapshot.name}`,
          diff: { id: result.snapshot.id, safety: result.pending.safety },
        });
      } catch (err) {
        console.error("[api] restore audit failed", err);
      }
      const restarting = scheduleRestart("恢复备份");
      send(res, 200, {
        ...backupsPayload(),
        restarting,
        message: restarting
          ? "看板正在重启并恢复这份备份，几秒后页面会自动刷新。"
          : "已安排好：关掉黑色窗口再重新打开看板，就会恢复到这份备份。",
      });
    },
  },
  {
    // { password }: later backups are encrypted with it. Existing ones stay as they are.
    method: "PUT",
    pattern: "/api/backups/password",
    role: "admin",
    handle: async ({ req, res, db }) => {
      const limited = checkRateLimit("restore", currentActor());
      if (!limited.ok) {
        res.setHeader("Retry-After", String(limited.retryAfterSec));
        send(res, 429, { ok: false, message: limited.message });
        return;
      }
      if (backupPasswordFromEnv()) {
        send(res, 409, { ok: false, code: "env_locked", message: "备份密码写在 .env（BACKUP_PASSWORD）里，要改请改 .env。" });
        return;
      }
      const body = ((await readBody(req)) ?? {}) as Record<string, unknown>;
      const password = typeof body.password === "string" ? body.password.trim() : "";
      if (password.length < MIN_PASSWORD || password.length > 256) {
        send(res, 400, { ok: false, code: "too_short", message: `备份密码至少 ${MIN_PASSWORD} 位。` });
        return;
      }
      const had = Boolean(backupPassword());
      saveBackupPassword(password);
      await audit(db, had ? "backup.password_changed" : "backup.password_set", had ? "更换了备份密码" : "设置了备份密码，之后的备份会加密");
      send(res, 200, {
        ...backupsPayload(),
        message: had
          ? "备份密码已更换。之后的备份用新密码；以前的备份仍要用旧密码打开。"
          : "已设置备份密码，之后的备份都会加密。已有的备份不变。",
      });
    },
  },
  {
    method: "DELETE",
    pattern: "/api/backups/password",
    role: "admin",
    handle: async ({ res, db }) => {
      const limited = checkRateLimit("restore", currentActor());
      if (!limited.ok) {
        res.setHeader("Retry-After", String(limited.retryAfterSec));
        send(res, 429, { ok: false, message: limited.message });
        return;
      }
      if (backupPasswordFromEnv()) {
        send(res, 409, { ok: false, code: "env_locked", message: "备份密码写在 .env（BACKUP_PASSWORD）里，要取消请从 .env 删掉。" });
        return;
      }
      if (offsiteTargets().length) {
        send(res, 409, { ok: false, code: "offsite_on", message: "正在用异地备份，放出去的备份必须加密。要取消加密，先停用异地备份。" });
        return;
      }
      saveBackupPassword(null);
      await audit(db, "backup.password_removed", "取消了备份密码，之后的备份不再加密");
      send(res, 200, {
        ...backupsPayload(),
        message: "已取消备份加密：之后的备份不再加密。以前加密的备份仍要用原来的密码打开。",
      });
    },
  },
  {
    // v3 异地备份 { dir, password }：备份一份过去，用输入的密码试恢复，通过才开启
    method: "POST",
    pattern: "/api/backups/offsite",
    handle: async ({ req, res, db }) => {
      const client = getDbClient();
      if (currentIdentity().role !== "admin") return send(res, 403, { ok: false, message: "只有管理员能设置异地备份" });
      if (!client) return send(res, 503, { ok: false, message: "数据库没打开，稍后再试" });
      const limited = checkRateLimit("restore");
      if (!limited.ok) return send(res, 429, { ok: false, message: limited.message });
      const body = ((await readBody(req)) ?? {}) as Record<string, unknown>;
      const r = await addOffsite(client, body.dir, body.password);
      if (!r.ok) return send(res, r.status, { ok: false, code: r.code, message: r.message });
      await audit(db, "backup.offsite_on", "开启了一处异地备份");
      send(res, 200, { ...backupsPayload(), message:
          `已开启。用你输的密码试恢复了一次，读出 ${r.orders} 单，没有问题。` +
          (r.sameDisk ? "注意：这个文件夹和看板在同一块硬盘上，看起来也不是网盘，硬盘坏了两份会一起丢。" : ""),
      });
    },
  },
  {
    method: "DELETE",
    pattern: "/api/backups/offsite",
    handle: async ({ req, res, db }) => {
      if (currentIdentity().role !== "admin") return send(res, 403, { ok: false, message: "只有管理员能设置异地备份" });
      const body = ((await readBody(req)) ?? {}) as Record<string, unknown>;
      if (!removeOffsite(body.dir)) return send(res, 404, { ok: false, message: "这处已经停用了" });
      await audit(db, "backup.offsite_off", "停用了一处异地备份");
      send(res, 200, { ...backupsPayload(), message: "已停用。以前放过去的备份还在那个文件夹里。" });
    },
  },
  {
    method: "DELETE",
    pattern: "/api/backups/restore",
    role: "admin",
    handle: async ({ res }) => {
      const cancelled = cancelRestore();
      send(res, 200, { ...backupsPayload(), message: cancelled ? "已取消，不会恢复。" : "没有待恢复的备份。" });
    },
  },
  {
    // Finish a pending restore / 数据存放位置 move now. Only under the launcher.
    method: "POST",
    pattern: "/api/restart",
    role: "admin",
    handle: async ({ res }) => {
      const limited = checkRateLimit("restore", currentActor());
      if (!limited.ok) {
        res.setHeader("Retry-After", String(limited.retryAfterSec));
        send(res, 429, { ok: false, message: limited.message });
        return;
      }
      if (!scheduleRestart("页面上点了重启")) {
        send(res, 409, {
          ok: false,
          code: "no_supervisor",
          message: "这样启动的看板不能从页面重启：关掉运行它的窗口再重新打开。",
        });
        return;
      }
      send(res, 200, { ok: true, restarting: true });
    },
  },
  {
    // v2.62.0 关闭看板: the board may run in the background with no window to close.
    method: "POST",
    pattern: "/api/shutdown",
    role: "admin",
    handle: async ({ res }) => {
      const limited = checkRateLimit("restore", currentActor());
      if (!limited.ok) {
        res.setHeader("Retry-After", String(limited.retryAfterSec));
        send(res, 429, { ok: false, message: limited.message });
        return;
      }
      if (!scheduleStop("页面上点了关闭看板")) {
        send(res, 409, {
          ok: false,
          code: "no_supervisor",
          message: "这样启动的看板不能从页面关闭：去运行它的窗口里按 Ctrl+C 或关掉窗口。",
        });
        return;
      }
      send(res, 200, { ok: true, stopping: true });
    },
  },
];

async function audit(db: RouteContext["db"], action: string, summary: string) {
  try {
    await db.insert(auditLogs).values({ actor: currentActor(), action, objectType: "backup", objectId: null, summary, diff: {} });
  } catch (err) {
    console.error("[api] backup audit failed", err);
  }
}
