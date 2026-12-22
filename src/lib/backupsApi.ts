/**
 * 备份与恢复 (server/routes/backups.ts), 恢复模式 (server/recovery.ts) and
 * restarting the board from the page.
 */
import { boardFetch } from "./boardFetch.ts";

export type SnapshotKind = "auto" | "upgrade" | "before-restore" | "before-rollback" | "other";

export type Snapshot = {
  id: string;
  kind: SnapshotKind;
  name: string;
  bytes: number;
  at: string;
  /** Made with a backup password (needs it to restore). */
  encrypted?: boolean;
  from?: string;
  to?: string;
};

export type RestoreRecord = { id: string; at: string; ok: boolean; orders?: number; message: string };

export type UpgradeStep = {
  from: string | null;
  to: string;
  at: string;
  backup: string | null;
  migrations: string[];
  rollback?: boolean;
};

export type DbCheck = {
  ok: boolean;
  at: string;
  ms: number;
  tables: number;
  orders: number | null;
  packages: number | null;
  problems: string[];
};

export type BackupsInfo = {
  version: string;
  snapshots: Snapshot[];
  schedule: { enabled: boolean; everyHours: number; nextAt: string | null; keep: number; lastError: string | null; waitingForIdle?: boolean };
  pending: { id: string; requestedAt: string; safety: string | null } | null;
  last: RestoreRecord | null;
  upgrades: UpgradeStep[];
  check: DbCheck | null;
  canRestart: boolean;
  encryption: BackupEncryption;
  /** 不是管理员时没有 */
  offsite: Offsite | null;
};

export type OffsiteTarget = {
  dir: string;
  verifiedAt: string;
  files: number;
  newestAt: string | null;
  upToDate: boolean;
  lastError: string | null;
};
export type Offsite = { targets: OffsiteTarget[]; suggestions: string[]; max: number };

export type BackupEncryption = { on: boolean; fromEnv: boolean; minLength: number };

export type RecoveryInfo = {
  recovery: { kind: "open_failed" | "check_failed" | "upgrade_backup"; message: string; at: string; detail: string[] } | null;
  version: string;
  database: string;
  snapshots: Snapshot[];
  pending: { id: string; requestedAt: string } | null;
  last: RestoreRecord | null;
  canRestart: boolean;
};

export type RestoreResponse = { restarting: boolean; message: string };

/** A failed request; `code` from the server (e.g. password_needed / wrong_password). */
export class ApiError extends Error {
  code: string | undefined;
  constructor(message: string, code?: string) {
    super(message);
    this.code = code;
  }
}

async function call<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await boardFetch(path, {
    cache: "no-store",
    ...init,
    headers: init?.body ? { "Content-Type": "application/json" } : undefined,
  });
  let data: (T & { message?: string; code?: string }) | null = null;
  try {
    data = await res.json();
  } catch {
    /* non-JSON */
  }
  if (!res.ok || !data) throw new ApiError(data?.message || `请求失败（HTTP ${res.status}）`, data?.code);
  return data;
}

export const fetchBackups = () => call<BackupsInfo>("/api/backups");
export const backupNow = () => call<{ ok: boolean; message?: string }>("/api/ops/backup", { method: "POST", body: "{}" });
export const restoreBackup = (id: string, password?: string) =>
  call<BackupsInfo & RestoreResponse>("/api/backups/restore", { method: "POST", body: JSON.stringify({ id, password }) });
export const setBackupPassword = (password: string) =>
  call<BackupsInfo & { message: string }>("/api/backups/password", { method: "PUT", body: JSON.stringify({ password }) });
export const removeBackupPassword = () => call<BackupsInfo & { message: string }>("/api/backups/password", { method: "DELETE" });
export const addOffsite = (dir: string, password: string) =>
  call<BackupsInfo & { message: string }>("/api/backups/offsite", { method: "POST", body: JSON.stringify({ dir, password }) });
export const removeOffsite = (dir: string) =>
  call<BackupsInfo & { message: string }>("/api/backups/offsite", { method: "DELETE", body: JSON.stringify({ dir }) });
export const cancelRestore = () => call<BackupsInfo & { message: string }>("/api/backups/restore", { method: "DELETE" });
export const restartBoard = () => call<{ ok: true; restarting: true }>("/api/restart", { method: "POST", body: "{}" });
export const fetchRecovery = () => call<RecoveryInfo>("/api/recovery");
export const restoreFromRecovery = (id: string, password?: string) =>
  call<RecoveryInfo & RestoreResponse>("/api/recovery/restore", { method: "POST", body: JSON.stringify({ id, password }) });

export type Health = { ok: boolean; boot?: string; recovery?: boolean; authRequired?: boolean };

export async function fetchHealth(signal?: AbortSignal): Promise<Health | null> {
  try {
    const res = await boardFetch("/api/health", { cache: "no-store", signal });
    if (!res.ok) return null;
    return (await res.json()) as Health;
  } catch {
    return null;
  }
}

/**
 * After asking for a restart: wait until the server answers with a different
 * boot id (or `timeoutMs` passes). Resolves true when it is back.
 */
export async function waitForRestart(previousBoot: string | undefined, timeoutMs = 120_000): Promise<boolean> {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    await new Promise((r) => setTimeout(r, 800));
    const h = await fetchHealth(AbortSignal.timeout(2000));
    if (h?.ok && h.boot && h.boot !== previousBoot) return true;
  }
  return false;
}

/** Restart the board and reload the page once it is back. */
export async function restartAndReload(onState: (text: string) => void): Promise<void> {
  const before = (await fetchHealth())?.boot;
  await restartBoard();
  onState("看板正在重启…");
  const back = await waitForRestart(before);
  if (back) window.location.reload();
  else onState("重启时间比平时长：稍等一下再刷新页面；如果打不开，关掉黑色窗口再双击「物流看板」。");
}

export function snapshotLabel(s: Snapshot): string {
  switch (s.kind) {
    case "auto":
      return "每日自动备份";
    case "upgrade":
      return `升级前（${s.from === "unknown" ? "旧版本" : `v${s.from}`} → v${s.to}）`;
    case "before-restore":
      return "恢复备份前的数据";
    case "before-rollback":
      return "回到上个版本前的数据";
    default:
      return "备份";
  }
}

export function whenText(iso: string | null | undefined): string {
  if (!iso) return "—";
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleString("zh-CN", { hour12: false });
}
