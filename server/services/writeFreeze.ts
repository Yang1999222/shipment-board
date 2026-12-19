/**
 * Stop-write gate for migration / restore windows (plan §8 / T15).
 * File-backed so CLI and API share the same freeze state.
 */
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname } from "node:path";
import { getDataDir } from "../db/client.ts";

export type WriteFreezeState = {
  frozen: true;
  reason: string;
  frozenAt: string;
  frozenBy: string;
};

export function writeFreezePath(dataDir = getDataDir()): string {
  return `${dataDir.replace(/[\\/]+$/, "")}.write-freeze.json`;
}

export function readWriteFreeze(
  dataDir = getDataDir(),
): WriteFreezeState | null {
  const path = writeFreezePath(dataDir);
  if (!existsSync(path)) return null;
  try {
    const raw = JSON.parse(readFileSync(path, "utf8")) as WriteFreezeState;
    if (!raw?.frozen) return null;
    return {
      frozen: true,
      reason: String(raw.reason || "write_frozen"),
      frozenAt: String(raw.frozenAt || ""),
      frozenBy: String(raw.frozenBy || ""),
    };
  } catch {
    return null;
  }
}

export function isWriteFrozen(dataDir = getDataDir()): boolean {
  return Boolean(readWriteFreeze(dataDir));
}

export function freezeWrites(
  input: { reason?: string; frozenBy?: string },
  dataDir = getDataDir(),
): WriteFreezeState {
  const state: WriteFreezeState = {
    frozen: true,
    reason: input.reason || "maintenance_stop_write",
    frozenAt: new Date().toISOString(),
    frozenBy: input.frozenBy || "ops",
  };
  const path = writeFreezePath(dataDir);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify(state, null, 2), { mode: 0o600 });
  try {
    chmodSync(path, 0o600);
  } catch {
    /* not supported on some filesystems (e.g. Windows) */
  }
  return state;
}

export function unfreezeWrites(dataDir = getDataDir()): boolean {
  const path = writeFreezePath(dataDir);
  if (!existsSync(path)) return false;
  unlinkSync(path);
  return true;
}

/** Paths that remain writable / callable during freeze. */
export function isFreezeExemptPath(path: string, method: string): boolean {
  if (method === "GET" || method === "OPTIONS" || method === "HEAD") return true;
  if (path === "/api/ops/write-freeze") return true;
  if (path === "/api/ops/write-unfreeze") return true;
  if (path === "/api/health") return true;
  if (path === "/api/ops/health") return true;
  // Page crash reports only write the log file.
  if (method === "POST" && path === "/api/client-error") return true;
  // G3 §10.4: formal import / reconcile / release run inside the freeze window.
  if (method === "POST" && path === "/api/import/preview") return true;
  if (
    method === "POST" &&
    /^\/api\/import\/batches\/[^/]+\/(commit|reconcile|release)$/.test(path)
  ) {
    return true;
  }
  // T18: accept then queue (handlers enqueue when frozen; do not 503).
  if (method === "POST" && path === "/api/track/webhook") return true;
  if (method === "POST" && path === "/api/mail/sync") return true;
  if (method === "POST" && path === "/api/ops/deferred/flush") return true;
  if (method === "POST" && path === "/api/ops/write-unfreeze") return true;
  return false;
}
