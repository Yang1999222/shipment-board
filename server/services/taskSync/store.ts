/**
 * 待办对接的设置：数据文件夹里的 task-sync.json（和 google.json 放一起，0600）。
 * 密钥和令牌加密存（同一个 secret.key），接口从不返回；钥匙丢了解不开就当没填，重新填一次。
 */
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { TaskProvider } from "../../../shared/contracts/taskSync.ts";
import { appSettingsPath } from "../appSettings.ts";
import { openField, seal, secretKeyPath } from "../secretBox.ts";

type Common = {
  enabled: boolean;
  lastSyncAt: string | null;
  lastError: string | null;
  /** 第几次有变动的同步，和 task_externals.mark 对照；null = 这份设置还没同步过 */
  mark: number | null;
};

export type TaskSyncFile = {
  feishu: Common & {
    app: { id: string; secret: string } | null;
    tokens: { access: string; refresh: string; expiresAt: number } | null;
    expired: boolean;
  };
  notion: Common & {
    token: string | null;
    databaseId: string | null;
    databaseName: string | null;
  };
  /** 授权用 google.json 里的 Google 账号 */
  google_tasks: Common;
};

export const taskSyncPath = () => join(dirname(appSettingsPath()), "task-sync.json");
const keyPath = () => secretKeyPath(appSettingsPath());

const text = (v: unknown, max: number) => (typeof v === "string" && v.trim() ? v.trim().slice(0, max) : null);
const secret = (v: unknown) => text(openField(v, keyPath()).text, 8192);
const common = (r: any): Common => ({ enabled: r?.enabled !== false, lastSyncAt: text(r?.lastSyncAt, 40), lastError: text(r?.lastError, 500), mark: Number.isInteger(r?.mark) ? r.mark : null });

export function readTaskSync(): TaskSyncFile {
  let raw: any = {};
  try {
    if (existsSync(taskSyncPath())) raw = JSON.parse(readFileSync(taskSyncPath(), "utf8")) ?? {};
  } catch {
    /* 坏了：当没填过 */
  }
  const appId = text(raw.feishu?.app?.id, 100);
  const appSecret = secret(raw.feishu?.app?.secret);
  const access = secret(raw.feishu?.tokens?.access);
  const refresh = secret(raw.feishu?.tokens?.refresh);
  return {
    feishu: {
      ...common(raw.feishu),
      app: appId && appSecret ? { id: appId, secret: appSecret } : null,
      tokens: access && refresh ? { access, refresh, expiresAt: Number(raw.feishu.tokens.expiresAt) || 0 } : null,
      expired: raw.feishu?.expired === true,
    },
    notion: {
      ...common(raw.notion),
      token: secret(raw.notion?.token),
      databaseId: text(raw.notion?.databaseId, 64),
      databaseName: text(raw.notion?.databaseName, 200),
    },
    // 要在 Google 那边多给一项权限，所以默认不开
    google_tasks: { ...common(raw.google_tasks), enabled: raw.google_tasks?.enabled === true },
  };
}

export function updateTaskSync(fn: (f: TaskSyncFile) => void): TaskSyncFile {
  const f = readTaskSync();
  fn(f);
  const key = keyPath();
  const out = {
    feishu: {
      ...f.feishu,
      app: f.feishu.app && { id: f.feishu.app.id, secret: seal(f.feishu.app.secret, key) },
      tokens: f.feishu.tokens && {
        access: seal(f.feishu.tokens.access, key),
        refresh: seal(f.feishu.tokens.refresh, key),
        expiresAt: f.feishu.tokens.expiresAt,
      },
    },
    notion: { ...f.notion, token: f.notion.token && seal(f.notion.token, key) },
    google_tasks: f.google_tasks,
  };
  const path = taskSyncPath();
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(out, null, 2), { mode: 0o600 });
  renameSync(tmp, path);
  try {
    chmodSync(path, 0o600);
  } catch {
    /* Windows */
  }
  return f;
}

export function noteSync(provider: TaskProvider, error: string | null) {
  updateTaskSync((f) => {
    if (!error) f[provider].lastSyncAt = new Date().toISOString();
    f[provider].lastError = error;
  });
}
