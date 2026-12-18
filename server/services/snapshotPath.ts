/**
 * Notion snapshot file location (§9.2 / G5).
 * Prefer data/ (gitignored). server/data/notion-snapshot.json is still read
 * when an older checkout left one on this computer; since v1.6.0 it is not in
 * git (server/data/ is ignored): the repository holds no real data.
 */
import { existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

/** Historical in-repo path — still readable for compat; archive via observation:cleanup. */
export const LEGACY_IN_REPO_SNAPSHOT_PATH = resolve(
  root,
  "server/data/notion-snapshot.json",
);

/** Canonical default (outside src/; under gitignored data/). */
export const DEFAULT_DATA_SNAPSHOT_PATH = resolve(
  root,
  "data/orders-snapshot.json",
);

export function isLegacyInRepoSnapshotPath(path: string): boolean {
  return resolve(path) === LEGACY_IN_REPO_SNAPSHOT_PATH;
}

/**
 * Path used for reads / trial / observation.
 * Env wins; else prefer data/ if present; else legacy if present; else data/ (may be missing).
 */
export function resolveSnapshotPath(
  env: NodeJS.ProcessEnv = process.env,
): string {
  const fromEnv = String(env.NOTION_SNAPSHOT_PATH || "").trim();
  if (fromEnv) return resolve(fromEnv);
  if (existsSync(DEFAULT_DATA_SNAPSHOT_PATH)) return DEFAULT_DATA_SNAPSHOT_PATH;
  if (existsSync(LEGACY_IN_REPO_SNAPSHOT_PATH)) {
    return LEGACY_IN_REPO_SNAPSHOT_PATH;
  }
  return DEFAULT_DATA_SNAPSHOT_PATH;
}

/** Path used by sync:notion writes — never defaults into src/. */
export function resolveSnapshotWritePath(
  env: NodeJS.ProcessEnv = process.env,
): string {
  const fromEnv = String(env.NOTION_SNAPSHOT_PATH || "").trim();
  if (fromEnv) return resolve(fromEnv);
  return DEFAULT_DATA_SNAPSHOT_PATH;
}
