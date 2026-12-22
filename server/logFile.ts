/**
 * 日志文件: everything the API prints to the black window is also appended to
 * `<数据文件夹>/logs/board-YYYY-MM-DD.log`, so a problem can still be looked
 * up after the window is closed.
 *
 * - One file per local day; files older than LOG_KEEP_DAYS (default 14) are
 *   deleted at start and when the day changes.
 * - A day's file stops growing at LOG_MAX_MB (default 20) with one note line.
 * - Secrets are masked before writing: `token=…` / `password=…`-style values,
 *   `Bearer …`, passwords in URLs, and Notion / sk- / GitHub tokens by shape.
 * - LOG_FILE=0 turns it off; LOG_DIR moves it. Off under vitest.
 * - Writing never throws: a full disk must not take the API down.
 */
import { appendFileSync, mkdirSync, readdirSync, statSync, unlinkSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { format } from "node:util";

const FILE_RE = /^board-(\d{4}-\d{2}-\d{2})\.log$/;
const LEVELS = { log: "INFO", info: "INFO", warn: "WARN", error: "ERROR" } as const;
type Method = keyof typeof LEVELS;

/**
 * `key=value` / `"key":"value"` pairs whose value must never reach a file. An
 * auth scheme after the name stays readable: `Authorization: Bearer ***`.
 */
const COOKIE_HEADER = /((?<![A-Za-z0-9_-])(?:set-cookie|cookie)["']?\s*:\s*["']?)([^\r\n"']+)/gi;

const SECRET =
  /((?:token|secret|password|passwd|pass|authorization|auth_code|authcode|api[_-]?key|apikey|board_session|set-cookie|cookie)["']?\s*[:=]\s*["']?(?:(?:Bearer|Basic|Token)\s+)?)([^\s"'&,;]{3,})/gi;

/** Short names only as a whole word: `key=` / `sign=` (快递100 and similar), not `mergeKey=`. */
const SHORT_SECRET = /((?<![A-Za-z0-9_-])(?:key|sign)["']?\s*[:=]\s*["']?)([^\s"'&,;]{3,})/gi;

/** A bearer token on its own, e.g. in a dumped header list. */
const BEARER = /(\bBearer\s+)([A-Za-z0-9._~+/=-]{8,})/gi;

/** Password in a URL: `https://user:pass@host`. */
const URL_PASSWORD = /(\/\/[^/\s:@]+:)([^@\s/]+)@/g;

/**
 * Tokens recognisable by shape wherever they appear: Notion (ntn_, secret_),
 * sk-… API keys, GitHub tokens. The prefix stays, so the log still says which
 * kind of key was involved.
 */
const TOKEN_SHAPES = /\b(ntn_|secret_|sk-|gh[pousr]_|github_pat_)[A-Za-z0-9_-]{16,}/g;

export function redact(text: string): string {
  return text
    .replace(COOKIE_HEADER, (_m, key: string) => `${key}***`)
    .replace(SECRET, (_m, key: string) => `${key}***`)
    .replace(SHORT_SECRET, (_m, key: string) => `${key}***`)
    .replace(BEARER, (_m, scheme: string) => `${scheme}***`)
    .replace(URL_PASSWORD, (_m, user: string) => `${user}***@`)
    .replace(TOKEN_SHAPES, (_m, prefix: string) => `${prefix}***`);
}

/** Local calendar day, as the person sees it on their computer. */
export function localDay(d = new Date()): string {
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

function localStamp(d = new Date()): string {
  const p = (n: number, w = 2) => String(n).padStart(w, "0");
  return `${localDay(d)} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}.${p(d.getMilliseconds(), 3)}`;
}

export function keepDays(): number {
  const n = Number(process.env.LOG_KEEP_DAYS || 14);
  return Number.isFinite(n) && n >= 1 ? Math.floor(n) : 14;
}

function maxBytes(): number {
  const n = Number(process.env.LOG_MAX_MB || 20);
  return (Number.isFinite(n) && n > 0 ? n : 20) * 1024 * 1024;
}

/** `<data home>/logs`, next to the database folder; LOG_DIR wins. */
export function logDir(pgliteDir: string): string {
  const fromEnv = String(process.env.LOG_DIR || "").trim();
  return fromEnv ? resolve(fromEnv) : join(dirname(resolve(pgliteDir)), "logs");
}

export type LogFileInfo = { name: string; bytes: number; day: string };

/** Newest first. */
export function listLogFiles(dir: string): LogFileInfo[] {
  let names: string[];
  try {
    names = readdirSync(dir).filter((n) => FILE_RE.test(n));
  } catch {
    return [];
  }
  return names
    .map((name) => {
      let bytes = 0;
      try {
        bytes = statSync(join(dir, name)).size;
      } catch {
        /* removed meanwhile */
      }
      return { name, bytes, day: FILE_RE.exec(name)![1]! };
    })
    .sort((a, b) => (a.day < b.day ? 1 : -1));
}

/** Delete day files older than `keep` days before `today`. Returns names removed. */
export function pruneLogs(dir: string, keep = keepDays(), today = localDay()): string[] {
  const cutoff = new Date(`${today}T00:00:00`);
  cutoff.setDate(cutoff.getDate() - (keep - 1));
  const oldest = localDay(cutoff);
  const removed: string[] = [];
  for (const f of listLogFiles(dir)) {
    if (f.day >= oldest) continue;
    try {
      unlinkSync(join(dir, f.name));
      removed.push(f.name);
    } catch {
      /* in use or gone: try again next day */
    }
  }
  return removed;
}

type Installed = { dir: string; restore: () => void };
let installed: Installed | null = null;

/**
 * Tee console.log/info/warn/error into the day's file. Idempotent; returns the
 * folder in use, or null when turned off.
 */
export function startLogFile(pgliteDir: string): string | null {
  if (installed) return installed.dir;
  if (String(process.env.LOG_FILE ?? "1").trim() === "0") return null;
  if (process.env.VITEST && !process.env.LOG_DIR) return null;

  const dir = logDir(pgliteDir);
  try {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
  } catch {
    return null;
  }

  let day = "";
  let file = "";
  let written = 0;
  let full = false;
  const roll = (now: Date) => {
    const d = localDay(now);
    if (d === day) return;
    day = d;
    file = join(dir, `board-${d}.log`);
    full = false;
    try {
      written = statSync(file).size;
    } catch {
      written = 0;
    }
    pruneLogs(dir, keepDays(), d);
  };

  const write = (level: string, body: string) => {
    try {
      const now = new Date();
      roll(now);
      if (full) return;
      let line = `${localStamp(now)} [${level}] ${body.replace(/\n/g, "\n    ")}\n`;
      if (written + Buffer.byteLength(line) > maxBytes()) {
        full = true;
        line = `${localStamp(now)} [WARN] 今天的日志已超过 ${Math.round(maxBytes() / 1048576)} MB，后面的内容只显示在窗口里，不再写入文件。\n`;
      }
      appendFileSync(file, line, { mode: 0o600 });
      written += Buffer.byteLength(line);
    } catch {
      /* never let logging break the API */
    }
  };

  const originals = {} as Record<Method, (...a: unknown[]) => void>;
  for (const m of Object.keys(LEVELS) as Method[]) {
    originals[m] = console[m].bind(console);
    console[m] = (...args: unknown[]) => {
      const redacted = redact(format(...args));
      if (process.env.NODE_ENV === "production") {
        originals[m](redacted);
      } else {
        originals[m](...args);
      }
      write(LEVELS[m], redacted);
    };
  }
  installed = {
    dir,
    restore: () => {
      for (const m of Object.keys(LEVELS) as Method[]) console[m] = originals[m];
    },
  };
  return dir;
}

/** Folder of the running log file, if any. */
export function activeLogDir(): string | null {
  return installed?.dir ?? null;
}

export function stopLogFileForTests(): void {
  installed?.restore();
  installed = null;
}
