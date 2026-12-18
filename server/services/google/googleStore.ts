/**
 * Google 连接（v2.7.0）：应用凭据、授权、日历同步设置都存在数据文件夹里的
 * google.json（和 app-settings.json 放一起，跟着「数据存放位置」走），0600。
 * 同步状态（看板事项 ↔ Google 日程的对应表）单独放 google-calendar-state.json，
 * 它可能有几千行，改动也频繁。
 *
 * 凭据和令牌只写不读：接口从不把它们返回给页面。
 * v2.66.5 client secret、refresh token、access token 在文件里加密（和邮箱授权码同一个
 * secret.key，见 scripts/lib/secretBox.mjs）；旧版本存的明文照样能用，第一次读到时改写成密文。
 * 钥匙丢了解不开：当作没连接，页面提示重新连接 Google。
 *
 * .env 的 GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET 优先于页面填的。
 */
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { appSettingsPath } from "../appSettings.ts";
import { openField, seal, secretKeyPath } from "../secretBox.ts";
import type { CalKind } from "../../../src/lib/calendarItems.ts";

export type SyncDirection = "push" | "two_way";

export type CalendarSyncSettings = {
  enabled: boolean;
  direction: SyncDirection;
  kinds: CalKind[];
};

export type GoogleFile = {
  client: { clientId: string; clientSecret: string } | null;
  account: { email: string | null; scopes: string[]; connectedAt: string } | null;
  tokens: { refreshToken: string; accessToken: string | null; expiresAt: number } | null;
  /** invalid_grant on refresh: the user has to connect again. */
  expired: boolean;
  calendar: CalendarSyncSettings;
  /** The calendar we created in the user's Google account. */
  calendarId: string | null;
  lastSyncAt: string | null;
  lastError: string | null;
};

export const ALL_KINDS: CalKind[] = ["eta", "follow", "task", "review", "fee"];
/** The design's defaults: 费用 and 核实 are noisy in a personal calendar. */
export const DEFAULT_KINDS: CalKind[] = ["eta", "follow", "task"];

function emptyFile(): GoogleFile {
  return {
    client: null,
    account: null,
    tokens: null,
    expired: false,
    calendar: { enabled: true, direction: "push", kinds: [...DEFAULT_KINDS] },
    calendarId: null,
    lastSyncAt: null,
    lastError: null,
  };
}

export function googleFilePath() {
  return join(dirname(appSettingsPath()), "google.json");
}

export function googleStatePath() {
  return join(dirname(appSettingsPath()), "google-calendar-state.json");
}

const s = (v: unknown, max = 2048) => (typeof v === "string" && v.trim() ? v.trim().slice(0, max) : null);

export const googleKeyPath = () => secretKeyPath(appSettingsPath());

/** Secret fields of the file, as text; `plain` notes values still saved unencrypted. */
function secretOf(v: unknown, plain: { found: boolean }, max: number): string | null {
  const field = openField(v, googleKeyPath());
  if (field.plain) plain.found = true;
  return s(field.text, max);
}

function sanitize(raw: unknown, plain: { found: boolean } = { found: false }): GoogleFile {
  const out = emptyFile();
  if (!raw || typeof raw !== "object") return out;
  const r = raw as Record<string, any>;
  const id = s(r.client?.clientId);
  const secret = secretOf(r.client?.clientSecret, plain, 2048);
  if (id && secret) out.client = { clientId: id, clientSecret: secret };
  if (r.account && typeof r.account === "object") {
    out.account = {
      email: s(r.account.email, 320),
      scopes: Array.isArray(r.account.scopes) ? r.account.scopes.filter((x: unknown) => typeof x === "string") : [],
      connectedAt: s(r.account.connectedAt, 40) || new Date(0).toISOString(),
    };
  }
  const refresh = secretOf(r.tokens?.refreshToken, plain, 4096);
  if (refresh) {
    out.tokens = {
      refreshToken: refresh,
      accessToken: secretOf(r.tokens.accessToken, plain, 4096),
      expiresAt: Number.isFinite(r.tokens.expiresAt) ? Number(r.tokens.expiresAt) : 0,
    };
  }
  out.expired = r.expired === true;
  const c = r.calendar || {};
  out.calendar = {
    enabled: c.enabled !== false,
    direction: c.direction === "two_way" ? "two_way" : "push",
    kinds: Array.isArray(c.kinds) ? ALL_KINDS.filter((k) => c.kinds.includes(k)) : [...DEFAULT_KINDS],
  };
  out.calendarId = s(r.calendarId, 512);
  out.lastSyncAt = s(r.lastSyncAt, 40);
  out.lastError = s(r.lastError, 500);
  return out;
}

function writeJson(path: string, value: unknown) {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(value, null, 2), { mode: 0o600 });
  renameSync(tmp, path);
  try {
    chmodSync(path, 0o600);
  } catch {
    /* Windows */
  }
}

/** The file as stored: secrets encrypted. */
function forDisk(f: GoogleFile) {
  const key = googleKeyPath();
  return {
    ...f,
    client: f.client ? { clientId: f.client.clientId, clientSecret: seal(f.client.clientSecret, key) } : null,
    tokens: f.tokens
      ? {
          refreshToken: seal(f.tokens.refreshToken, key),
          accessToken: f.tokens.accessToken ? seal(f.tokens.accessToken, key) : null,
          expiresAt: f.tokens.expiresAt,
        }
      : null,
  };
}

export function readGoogleFile(): GoogleFile {
  const path = googleFilePath();
  if (!existsSync(path)) return emptyFile();
  let f: GoogleFile;
  const plain = { found: false };
  try {
    f = sanitize(JSON.parse(readFileSync(path, "utf8")), plain);
  } catch {
    return emptyFile();
  }
  if (plain.found) {
    // v2.66.5 saved by an older version in plain text: rewrite it encrypted.
    try {
      writeJson(path, forDisk(f));
    } catch {
      /* read-only folder: keep working with what was read */
    }
  }
  return f;
}

export function updateGoogleFile(fn: (f: GoogleFile) => void): GoogleFile {
  const f = readGoogleFile();
  fn(f);
  writeJson(googleFilePath(), forDisk(f));
  return f;
}

/** Credentials in effect: .env first, then the page. */
export function googleClient(): { clientId: string; clientSecret: string; source: "env" | "page" } | null {
  const id = String(process.env.GOOGLE_CLIENT_ID || "").trim();
  const secret = String(process.env.GOOGLE_CLIENT_SECRET || "").trim();
  if (id && secret) return { clientId: id, clientSecret: secret, source: "env" };
  const f = readGoogleFile();
  return f.client ? { ...f.client, source: "page" } : null;
}

// ── 对应表 ────────────────────────────────────────────────────────────────

export type EventRecord = {
  /** Google event id (deterministic, from the item key). */
  id: string;
  /** Hash of what we last sent: unchanged items are not sent again. */
  hash: string;
  /** Start we last sent ("2026-12-10" or ISO time): to spot a move made in Google. */
  start: string;
  /** Deleted in Google by the user (双向): do not create it again. */
  userDeleted?: boolean;
};

export type CalendarState = { calendarId: string | null; events: Record<string, EventRecord> };

export function readCalendarState(): CalendarState {
  try {
    const raw = JSON.parse(readFileSync(googleStatePath(), "utf8"));
    if (raw && typeof raw === "object" && raw.events && typeof raw.events === "object") {
      return { calendarId: typeof raw.calendarId === "string" ? raw.calendarId : null, events: raw.events };
    }
  } catch {
    /* missing or damaged: start over (events are matched by id, nothing duplicates) */
  }
  return { calendarId: null, events: {} };
}

export function writeCalendarState(state: CalendarState) {
  writeJson(googleStatePath(), state);
}
