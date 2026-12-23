/**
 * Settings entered on the board itself (设置页 / 初始设置向导), so a personal
 * user never has to edit .env:
 *   { "trackPollMinutes": 30 | 0 | null,
 *     "dailySync": { mode, everyMinutes, times, weekdays, dates } | null,  // 同步时间 (v2.4.0)
 *     "setupDone": true,
 *     "mailAuto": false,          // v2.38.0 邮件改手动：定时同步不读邮箱
 *     "backup": { "password", "offsite": [{ "dir", "verifiedAt" }] },   // 备份密码 (scripts/lib/backupCrypto.mjs)
 *     "updatedAt": "…" }
 *
 * Stored like the provider keys (scripts/providers/settings.mjs): a JSON file
 * in data/ (APP_SETTINGS_PATH overrides), written atomically with mode 0600,
 * not in the database, so backups and exports never contain the backup
 * password. A value set here wins over .env; an empty value falls back to .env.
 *
 * Mail: the 设置页 keeps a list of mailboxes (`mailboxes`, v3.4.0): service,
 * address, IMAP host / port, on / off, and the authorization code sealed with
 * secretBox.ts (AES-256-GCM, key in data/secret.key) — never stored in plain
 * text and never sent back to the page. Saved mailboxes win over MAIL_* in
 * .env; without any, .env still works. The old plain `mail` block from
 * v1.x is still removed at start (dropPageMailSettings).
 *
 * v2.27.0–v3.3.0 kept a single `mailbox`. It is read as the first entry when
 * there is no list, and still written (first enabled mailbox) so an older
 * version keeps working after a downgrade. An older version drops the list
 * when it saves any setting; what is left then is that one mailbox.
 */
import { randomUUID } from "node:crypto";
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
import { checkSyncSchedule, type SyncScheduleConfig } from "./syncSchedule.ts";
import { isSealedBox, open, openField, seal, secretKeyPath, type SealedBox } from "./secretBox.ts";
import { mailHostFor, mailProvider } from "../../shared/domain/mailProviders.ts";

/** 设置页填的一个邮箱（授权码加密保存） */
export type PageMailbox = {
  /** v3.4.0 不随地址变；v3.3.0 及更早存的那个是 "main" */
  id: string;
  /** v3.4.0 false = 停用：不读，设置和授权码留着 */
  enabled: boolean;
  provider: string;
  user: string;
  host: string;
  port: number;
  auth: SealedBox | null;
  /** 上次在页面「测试连接」或保存时登录成功的时间 */
  verifiedAt: string | null;
  savedAt: string;
};

/** 最多接几个：逐个读，太多一轮要很久 */
export const MAILBOX_MAX = 10;

/** v3 异地备份的一个位置；verifiedAt = 试恢复通过的时间 */
export type OffsiteTarget = { dir: string; verifiedAt: string };

export type AppSettings = {
  /** null = not set here (use TRACK_POLL_MINUTES); 0 = off. */
  trackPollMinutes: number | null;
  /** null = not set here (use DAILY_SYNC_MINUTES). */
  dailySync: SyncScheduleConfig | null;
  setupDone: boolean;
  backup: { password?: string; offsite?: OffsiteTarget[] };
  /** v3.4.0 按添加的先后排 */
  mailboxes: PageMailbox[];
  /** v2.38.0 true（默认）= 定时同步时自动读邮箱；false = 只在你点「拉取」时读。 */
  mailAuto: boolean;
  updatedAt: string | null;
};

export const TRACK_POLL_CHOICES = [0, 15, 30, 60, 120, 360];

export function appSettingsPath() {
  const fromEnv = String(process.env.APP_SETTINGS_PATH || "").trim();
  return resolve(fromEnv || "data/app-settings.json");
}

function emptySettings(): AppSettings {
  return { trackPollMinutes: null, dailySync: null, setupDone: false, backup: {}, mailboxes: [], mailAuto: true, updatedAt: null };
}

function str(v: unknown, max = 512) {
  return typeof v === "string" && v.trim() ? v.trim().slice(0, max) : undefined;
}

function readMailbox(raw: unknown): PageMailbox | null {
  if (!raw || typeof raw !== "object") return null;
  const m = raw as Record<string, unknown>;
  const provider = str(m.provider, 20);
  const user = str(m.user, 200);
  const host = str(m.host, 200);
  const port = Number(m.port);
  if (!provider || !user || !host || !Number.isInteger(port) || port <= 0 || port >= 65536) return null;
  return {
    id: str(m.id, 40) ?? "main",
    enabled: m.enabled !== false,
    provider,
    user,
    host,
    port,
    auth: isSealedBox(m.auth) ? m.auth : null,
    verifiedAt: typeof m.verifiedAt === "string" ? m.verifiedAt : null,
    savedAt: typeof m.savedAt === "string" ? m.savedAt : new Date(0).toISOString(),
  };
}

function sanitize(raw: unknown, plain: { found: boolean } = { found: false }): AppSettings {
  const out = emptySettings();
  if (!raw || typeof raw !== "object") return out;
  const r = raw as Record<string, unknown>;
  const poll = r.trackPollMinutes;
  if (typeof poll === "number" && Number.isFinite(poll) && poll >= 0) {
    out.trackPollMinutes = Math.floor(poll);
  }
  if (r.dailySync != null) {
    // A damaged block falls back to .env instead of breaking the scheduler.
    const checked = checkSyncSchedule(r.dailySync, null);
    if (checked.ok) out.dailySync = checked.value;
  }
  out.setupDone = r.setupDone === true;
  out.mailAuto = r.mailAuto !== false;
  const b = (r.backup && typeof r.backup === "object" ? r.backup : {}) as Record<string, unknown>;
  const pwField = openField(b.password, mailKeyPath());
  if (pwField.plain) plain.found = true;
  if (isSealedBox(b.password) && !pwField.text) {
    console.warn("[备份] 保存的备份密码解不开（钥匙文件丢了或换了）：之后的备份不会加密，请到「设置 → 备份与恢复」重新设置密码。");
  }
  const pw = str(pwField.text, 256);
  if (pw) out.backup = { password: pw };
  const offsite = (Array.isArray(b.offsite) ? b.offsite : [])
    .map((t: unknown) => {
      const o = (t && typeof t === "object" ? t : {}) as Record<string, unknown>;
      const dir = str(o.dir, 400);
      return dir ? { dir, verifiedAt: str(o.verifiedAt, 40) ?? new Date(0).toISOString() } : null;
    })
    .filter((t): t is OffsiteTarget => t !== null);
  if (offsite.length) out.backup.offsite = offsite.slice(0, 2);
  // 有列表就只认列表；没有（v3.3.0 及更早写的）就把单个邮箱当第一个。
  const list = Array.isArray(r.mailboxes) ? r.mailboxes : r.mailbox ? [r.mailbox] : [];
  for (const raw of list.slice(0, MAILBOX_MAX)) {
    const m = readMailbox(raw);
    if (m && !out.mailboxes.some((x) => x.id === m.id)) out.mailboxes.push(m);
  }
  if (typeof r.updatedAt === "string") out.updatedAt = r.updatedAt;
  return out;
}

let cache: { path: string; mtimeMs: number; value: AppSettings } = {
  path: "",
  mtimeMs: -1,
  value: emptySettings(),
};

function readAppSettingsInternal(allowReseal: boolean): AppSettings {
  const path = appSettingsPath();
  if (!existsSync(path)) {
    cache = { path, mtimeMs: -1, value: emptySettings() };
    return cache.value;
  }
  const mtimeMs = statSync(path).mtimeMs;
  if (cache.path === path && cache.mtimeMs === mtimeMs) return cache.value;
  let value = emptySettings();
  let needsReseal = false;
  try {
    const plain = { found: false };
    value = sanitize(JSON.parse(readFileSync(path, "utf8")), plain);
    needsReseal = plain.found;
  } catch {
    // A damaged file must not take the board down: behave as "nothing set".
    value = emptySettings();
  }
  cache = { path, mtimeMs, value };
  if (allowReseal && needsReseal) {
    try {
      return writeAppSettings(value);
    } catch {
      // Best effort: keep decrypted settings in memory if reseal fails.
    }
  }
  return value;
}

/** Current settings; re-read only when the file changed. */
export function readAppSettings(): AppSettings {
  return readAppSettingsInternal(true);
}

function writeAppSettings(next: AppSettings): AppSettings {
  const path = appSettingsPath();
  mkdirSync(dirname(path), { recursive: true });
  const first = next.mailboxes.find((m) => m.enabled) ?? next.mailboxes[0];
  const disk = {
    ...next,
    // v3.3.0 及更早只认这一个字段
    mailbox: first ? { provider: first.provider, user: first.user, host: first.host, port: first.port, auth: first.auth, verifiedAt: first.verifiedAt, savedAt: first.savedAt } : null,
    backup: {
      ...next.backup,
      password: next.backup.password ? seal(next.backup.password, mailKeyPath()) : undefined,
    },
    updatedAt: new Date().toISOString(),
  };
  const body = JSON.stringify(disk, null, 2);
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, body, { mode: 0o600 });
  renameSync(tmp, path);
  try {
    chmodSync(path, 0o600);
  } catch {
    /* not supported on some filesystems (e.g. Windows) */
  }
  cache = { path: "", mtimeMs: -1, value: emptySettings() };
  return readAppSettingsInternal(false);
}

/**
 * Older versions saved a mailbox and authorization code from the page. Remove
 * them from the file (the board reads mail settings from .env only now).
 * Returns true when something was removed.
 */
export function dropPageMailSettings(): boolean {
  const path = appSettingsPath();
  if (!existsSync(path)) return false;
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(path, "utf8"));
  } catch {
    return false;
  }
  if (!raw || typeof raw !== "object" || !("mail" in raw)) return false;
  const mail = (raw as { mail?: unknown }).mail;
  const had = Boolean(mail && typeof mail === "object" && Object.keys(mail).length);
  // Rewriting through sanitize() leaves the mail block out.
  writeAppSettings(readAppSettings());
  return had;
}

export function saveTrackPollMinutes(minutes: number | null) {
  const current = readAppSettings();
  return writeAppSettings({ ...current, trackPollMinutes: minutes });
}

/** null = back to DAILY_SYNC_MINUTES from .env. */
export function saveDailySyncSchedule(cfg: SyncScheduleConfig | null) {
  const current = readAppSettings();
  return writeAppSettings({ ...current, dailySync: cfg });
}

/** null removes it: later backups are not encrypted. */
export function saveBackupPassword(password: string | null) {
  const current = readAppSettings();
  const { password: _old, ...rest } = current.backup;
  return writeAppSettings({ ...current, backup: password ? { ...rest, password } : rest });
}

/** v3 异地备份的位置（offsiteBackup.ts 试恢复通过才存）。 */
export function saveOffsiteTargets(offsite: OffsiteTarget[]) {
  const current = readAppSettings();
  const { offsite: _old, ...rest } = current.backup;
  return writeAppSettings({ ...current, backup: offsite.length ? { ...rest, offsite } : rest });
}

/** v2.38.0 邮件自动 / 手动 */
export function saveMailAuto(auto: boolean) {
  const current = readAppSettings();
  return writeAppSettings({ ...current, mailAuto: auto });
}

export function setSetupDone(done: boolean) {
  const current = readAppSettings();
  return writeAppSettings({ ...current, setupDone: done });
}

export const mailKeyPath = () => secretKeyPath(appSettingsPath());

/** 设置页存的邮箱，按添加的先后。authCode 解不开时为 null（unreadable = true）。 */
export function pageMailboxes() {
  return readAppSettings().mailboxes.map((m) => {
    const authCode = m.auth ? open(m.auth, mailKeyPath()) : null;
    return { ...m, authCode, unreadable: Boolean(m.auth && authCode === null) };
  });
}

export type MailboxInput = {
  /** 不给 = 新加一个 */
  id?: string;
  provider: string;
  user: string;
  host: string;
  port: number;
  authCode?: string | null;
  verifiedAt?: string | null;
};

/**
 * 加一个邮箱或改一个。authCode：字符串 = 换新的；undefined = 留着原来的；null = 清掉。
 * 改的时候保留顺序和停用状态。返回它的 id。
 */
export function saveMailbox(input: MailboxInput): string {
  const current = readAppSettings();
  const prev = input.id ? current.mailboxes.find((m) => m.id === input.id) : undefined;
  const auth =
    input.authCode === undefined ? (prev?.auth ?? null) : input.authCode === null ? null : seal(input.authCode, mailKeyPath());
  const next: PageMailbox = {
    id: prev?.id ?? randomUUID(),
    enabled: prev?.enabled ?? true,
    provider: input.provider,
    user: input.user,
    host: input.host,
    port: input.port,
    auth,
    verifiedAt: input.verifiedAt ?? null,
    savedAt: new Date().toISOString(),
  };
  writeAppSettings({
    ...current,
    mailboxes: prev ? current.mailboxes.map((m) => (m.id === prev.id ? next : m)) : [...current.mailboxes, next],
  });
  return next.id;
}

/** 停用 / 启用一个邮箱。 */
export function setMailboxEnabled(id: string, enabled: boolean) {
  const current = readAppSettings();
  writeAppSettings({ ...current, mailboxes: current.mailboxes.map((m) => (m.id === id ? { ...m, enabled } : m)) });
}

/** 删掉一个邮箱；全删光就回到 .env。 */
export function removeMailbox(id: string) {
  const current = readAppSettings();
  writeAppSettings({ ...current, mailboxes: current.mailboxes.filter((m) => m.id !== id) });
}

/** 一个可以读信的邮箱来源：设置页存的，或 .env 里那个（id = "env"）。 */
export type MailAccount = {
  id: string;
  enabled: boolean;
  provider: string | null;
  user: string | null;
  authCode: string | null;
  host: string | null;
  port: number;
  source: "settings" | "env";
  unreadable: boolean;
  savedAt: string | null;
};

/**
 * 所有邮箱，含停用的。设置页存过就只认设置页的，一个都没存才用 .env
 * (MAIL_PROVIDER / MAIL_USER / MAIL_AUTH_CODE / MAIL_IMAP_HOST / MAIL_IMAP_PORT).
 */
export function mailAccounts(): MailAccount[] {
  const page = pageMailboxes();
  if (page.length) {
    return page.map((m) => ({
      id: m.id,
      enabled: m.enabled,
      provider: m.provider,
      user: m.user,
      authCode: m.authCode,
      host: m.host,
      port: m.port,
      source: "settings" as const,
      unreadable: m.unreadable,
      savedAt: m.savedAt,
    }));
  }
  const env = (k: string) => String(process.env[k] || "").trim() || null;
  const provider = env("MAIL_PROVIDER");
  const user = env("MAIL_USER");
  const authCode = env("MAIL_AUTH_CODE");
  if (!provider && !user && !authCode) return [];
  const known = mailProvider(provider);
  return [
    {
      id: "env",
      enabled: true,
      provider,
      user,
      authCode,
      host: env("MAIL_IMAP_HOST") || (known ? mailHostFor(known, user || "") : "") || null,
      port: Number(env("MAIL_IMAP_PORT") || 0) || known?.port || 993,
      source: "env",
      unreadable: false,
      savedAt: null,
    },
  ];
}

export type ReadyMailAccount = MailAccount & { provider: string; user: string; authCode: string; host: string };

/** 启用、填全了、授权码解得开：可以登录去读。 */
export function isReadyMailAccount(a: MailAccount): a is ReadyMailAccount {
  return Boolean(a.enabled && a.provider && a.user && a.authCode && a.host);
}

/** 排在最前面的可用邮箱；都不可用时是第一个，给「设到哪一步了」用。 */
export function effectiveMailConfig() {
  const all = mailAccounts();
  const a = all.find(isReadyMailAccount) ?? all[0];
  return {
    provider: a?.provider ?? null,
    user: a?.user ?? null,
    authCode: a?.authCode ?? null,
    host: a?.host ?? null,
    port: a?.port ?? 993,
    source: a?.source ?? null,
  };
}

/** Effective poll interval in minutes (0 = off) and where it came from. */
export function effectiveTrackPollMinutes() {
  const s = readAppSettings().trackPollMinutes;
  if (s !== null) return { minutes: s, source: "settings" as const };
  const env = Number(process.env.TRACK_POLL_MINUTES || 0);
  return {
    minutes: Number.isFinite(env) && env > 0 ? env : 0,
    source: process.env.TRACK_POLL_MINUTES ? ("env" as const) : null,
  };
}
