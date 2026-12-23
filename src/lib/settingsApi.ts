/**
 * 设置 API (server/routes/settings.ts): automatic 查件, the first-run wizard,
 * storage, access. Mail is read-only here: it can only be set in .env.
 */
import { boardFetch } from "./boardFetch.ts";

export type BoardSettings = {
  setup: { done: boolean; needed: boolean };
  /** Mail read over IMAP: 设置页 (v2.27.0) or MAIL_* in .env. */
  mail: {
    configured: boolean;
    source: "settings" | "env" | null;
    userMasked: string | null;
    /** v2.38.0 false = 手动：定时同步不读邮箱。Optional: older servers do not send it. */
    auto?: boolean;
    /** v3.4.0 同时读几个邮箱；只有一个时没有这一项 */
    active?: number;
  };
  track: { pollMinutes: number; source: "settings" | "env" | null; choices: number[] };
  /** 同步时间 (v2.4.0). Optional: an older server does not send it. */
  sync?: SyncSettings;
  /** 版本更新 (v2.6.0): the last check. Optional: older servers do not send it. */
  update?: UpdateStatus;
  provider: { active: string; activeName: string; manual: boolean; isMock: boolean };
  storage: StorageInfo;
  /** Started by the launcher: the page can restart the board. */
  canRestart: boolean;
  access: AccessInfo;
};

/** 访问与登录 (server/routes/settings.ts accessPayload). Never the password itself. */
export type AccessInfo = {
  /** An access password is set: the page asks for it (登录). */
  authRequired: boolean;
  /** Other computers on the network can reach the board. */
  lan: boolean;
  /** Addresses for colleagues, e.g. http://192.168.1.23:43125/. */
  urls: string[];
  /** The password is shorter than 12 characters. */
  weakPassword: boolean;
  /** 外网访问的检查 */
  remote: {
    port: number;
    /** API_ALLOWED_HOSTS=* */
    anyHost: boolean;
    hosts: string[];
    /** 最近一次经代理打开；https 为 null = 代理没说 */
    lastVisit: { at: string; host: string; https: boolean | null } | null;
  };
};

export type StorageSource = "env" | "settings" | "default";

export type StorageInfo = {
  /** current = the folder holding the database (pglite/) and settings files. */
  dataDir: { current: string; database: string; source: StorageSource; cloud: boolean };
  backupDir: { current: string; source: StorageSource; cloud: boolean };
  /** A new data folder chosen; the move happens at the next start. */
  pending: { to: string; requestedAt: string } | null;
  lastMove: { from: string; to: string; at: string; ok: boolean; message: string } | null;
  defaultHome: string;
};

export type StorageInput = {
  dataDir?: string | null;
  backupDir?: string | null;
  acceptCloud?: boolean;
  useExisting?: boolean;
};

/** Error with the server's code (cloud / has_data / env) so the page can ask. */
export class StorageError extends Error {
  code?: string;
  constructor(message: string, code?: string) {
    super(message);
    this.code = code;
  }
}

export async function saveStorage(input: StorageInput) {
  const res = await boardFetch("/api/settings/storage", {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });
  let data: (BoardSettings & { ok?: boolean; code?: string; message?: string; result?: { restartNeeded: boolean; message: string } }) | null = null;
  try {
    data = await res.json();
  } catch {
    /* non-JSON */
  }
  if (!res.ok || !data) throw new StorageError(data?.message || `请求失败（HTTP ${res.status}）`, data?.code);
  return data as BoardSettings & { result: { restartNeeded: boolean; message: string } };
}

async function call<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await boardFetch(path, {
    ...init,
    headers: init?.body ? { "Content-Type": "application/json" } : undefined,
  });
  let data: (T & { ok?: boolean; message?: string }) | null = null;
  try {
    data = await res.json();
  } catch {
    /* non-JSON */
  }
  if (!res.ok || !data) {
    throw new Error(data?.message || `请求失败（HTTP ${res.status}）`);
  }
  return data;
}

export function fetchSettings() {
  return call<BoardSettings>("/api/settings", { cache: "no-store" });
}

export type UpdateStatus = {
  current: string;
  latest: string | null;
  available: boolean;
  checkedAt: string | null;
  error: string | null;
  blockers: string[];
  canUpgrade: boolean;
  notes: { version: string; date: string; title: string }[];
  notesUrl: string | null;
  upgrading: string | null;
};

/** check = true goes online (git fetch); false returns the last result. */
/** auto = 打开设置页时顺便查：10 分钟内查过的直接给上次的结果 */
export function fetchUpdateStatus(check: "now" | "auto") {
  return call<{ ok: true; update: UpdateStatus }>(`/api/settings/update?check=${check === "now" ? "1" : "auto"}`);
}

/** 两份检查结果里较新的那份（打开设置时读的、自动查的、点「检查更新」查的）。 */
export function newerUpdate<T extends { checkedAt: string | null }>(a: T | null | undefined, b: T | null | undefined): T | null {
  if (!a || !b) return a ?? b ?? null;
  return (b.checkedAt ?? "") > (a.checkedAt ?? "") ? b : a;
}

export function startBoardUpgrade(version: string) {
  return call<{ ok: true; from: string; to: string; restarting: true }>("/api/settings/update", {
    method: "POST",
    body: JSON.stringify({ version }),
  });
}

export type SyncScheduleConfig = {
  mode: "interval" | "times" | "off";
  everyMinutes: number;
  /** "HH:MM", Shanghai time. */
  times: string[];
  /** 1 = Monday … 7 = Sunday. */
  weekdays: number[];
  /** One-off runs, "YYYY-MM-DDTHH:MM" Shanghai time. */
  dates: string[];
};

export type SyncSettings = {
  config: SyncScheduleConfig;
  source: "settings" | "env" | "default";
  nextAt: string | null;
  label: string;
  intervalChoices: number[];
  maxTimes: number;
  maxDates: number;
};

/** null = back to DAILY_SYNC_MINUTES from .env. */
export function saveSyncSchedule(config: SyncScheduleConfig | null) {
  return call<BoardSettings>("/api/settings/sync", { method: "PUT", body: JSON.stringify({ config }) });
}

export function saveTrackPoll(pollMinutes: number | null) {
  return call<BoardSettings>("/api/settings/track", { method: "PUT", body: JSON.stringify({ pollMinutes }) });
}

/** v2.38.0 邮件自动读 / 只手动拉取 */
export function saveMailAuto(auto: boolean) {
  return call<BoardSettings>("/api/settings/mail-auto", { method: "PUT", body: JSON.stringify({ auto }) });
}

export function setSetupDone(done: boolean) {
  return call<BoardSettings>("/api/settings/setup", { method: "PUT", body: JSON.stringify({ done }) });
}

export function pollLabel(minutes: number) {
  if (!minutes) return "关闭";
  if (minutes < 60) return `每 ${minutes} 分钟`;
  return `每 ${minutes / 60} 小时`;
}

/** 「ab***yz@qq.com」；接了好几个时「ab***yz@qq.com 等 3 个邮箱」。 */
export function mailboxesText(mail: BoardSettings["mail"], fallback: string): string {
  const who = mail.userMasked || fallback;
  return mail.active && mail.active > 1 ? `${who} 等 ${mail.active} 个邮箱` : who;
}
