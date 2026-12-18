/**
 * Logistics provider settings entered on the board's settings page.
 *
 * Stored in a small JSON file next to the database directory, by default
 * data/provider-settings.json (PROVIDER_SETTINGS_PATH overrides):
 *   { "active": "trackingmore" | null,
 *     "credentials": { "<providerId>": { "<field>": "<value>" } },
 *     "updatedAt": "…" }
 *
 * - Not in the database, so ledger backups and exports never contain keys.
 * - data/ is git-ignored; the file is written with mode 0600.
 * - A field filled in here wins over the matching .env variable; a field left
 *   empty here falls back to .env, so existing .env setups keep working.
 * - Values never leave the server: the API reports only "configured or not".
 */
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { dirname, resolve } from "node:path";

export function settingsPath() {
  const fromEnv = String(process.env.PROVIDER_SETTINGS_PATH || "").trim();
  return resolve(fromEnv || "data/provider-settings.json");
}

function emptySettings() {
  return { active: null, credentials: {}, updatedAt: null };
}

function sanitize(raw) {
  const out = emptySettings();
  if (!raw || typeof raw !== "object") return out;
  if (typeof raw.active === "string" && raw.active.trim()) out.active = raw.active.trim();
  if (raw.credentials && typeof raw.credentials === "object") {
    for (const [id, fields] of Object.entries(raw.credentials)) {
      if (!fields || typeof fields !== "object") continue;
      const clean = {};
      for (const [k, v] of Object.entries(fields)) {
        if (typeof v === "string" && v.trim()) clean[k] = v.trim();
      }
      if (Object.keys(clean).length) out.credentials[id] = clean;
    }
  }
  if (typeof raw.updatedAt === "string") out.updatedAt = raw.updatedAt;
  return out;
}

let cache = { path: "", mtimeMs: -1, value: emptySettings() };

/** Current settings; re-read only when the file changed (cheap per query). */
export function readProviderSettings() {
  const path = settingsPath();
  if (!existsSync(path)) {
    cache = { path, mtimeMs: -1, value: emptySettings() };
    return cache.value;
  }
  const mtimeMs = statSync(path).mtimeMs;
  if (cache.path === path && cache.mtimeMs === mtimeMs) return cache.value;
  let value = emptySettings();
  try {
    value = sanitize(JSON.parse(readFileSync(path, "utf8")));
  } catch {
    // A damaged file must not take tracking down: behave as "nothing set".
    value = emptySettings();
  }
  cache = { path, mtimeMs, value };
  return value;
}

function writeSettings(next) {
  const path = settingsPath();
  mkdirSync(dirname(path), { recursive: true });
  const body = JSON.stringify({ ...next, updatedAt: new Date().toISOString() }, null, 2);
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, body, { mode: 0o600 });
  renameSync(tmp, path);
  try {
    chmodSync(path, 0o600);
  } catch {
    /* not supported on some filesystems (e.g. Windows) */
  }
  cache = { path: "", mtimeMs: -1, value: emptySettings() };
  return readProviderSettings();
}

/** Choose the provider used for every query; null = back to the .env rule. */
export function setActiveProvider(providerId) {
  const current = readProviderSettings();
  return writeSettings({ ...current, active: providerId || null });
}

/**
 * Save fields for one provider. Empty / missing fields keep what was saved
 * (so the page can submit only what the user typed); `clear` lists fields to
 * remove.
 */
export function saveProviderCredentials(providerId, values, clear = []) {
  const current = readProviderSettings();
  const mine = { ...(current.credentials[providerId] || {}) };
  for (const [k, v] of Object.entries(values || {})) {
    if (typeof v === "string" && v.trim()) mine[k] = v.trim();
  }
  for (const k of clear) delete mine[k];
  const credentials = { ...current.credentials };
  if (Object.keys(mine).length) credentials[providerId] = mine;
  else delete credentials[providerId];
  return writeSettings({ ...current, credentials });
}

export function clearProviderCredentials(providerId) {
  const current = readProviderSettings();
  const credentials = { ...current.credentials };
  delete credentials[providerId];
  return writeSettings({ ...current, credentials });
}
