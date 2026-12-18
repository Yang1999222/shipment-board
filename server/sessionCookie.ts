/**
 * 登录会话 cookie. The login itself is server/session.ts.
 *
 * `board_session` = `<expiresAtMs>.<nonce>.<signature>` (管理员, the shared
 * access password) or `<expiresAtMs>.<nonce>.m<memberId>_<passwordVersion>.<signature>`
 * (a member, v1.7.0), signed with HMAC-SHA256 under a key derived from the
 * access password (BOARD_API_TOKEN).
 * - A member session is valid only while that member exists, is not disabled
 *   and has not changed their password since (memberCache.ts).
 * - Nothing is stored on the server: a restart (恢复备份, 数据存放位置) keeps
 *   everyone logged in, and a new password logs everyone out.
 * - The cookie neither contains nor reveals the password.
 * - HttpOnly (page scripts cannot read it), SameSite=Strict (requests started
 *   by other websites do not carry it), Secure when the page came over https.
 */
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import type { IncomingMessage } from "node:http";
import { cachedMember } from "./memberCache.ts";

export const SESSION_COOKIE = "board_session";
/** 「在这台电脑上保持登录」. */
export const REMEMBER_MS = 30 * 24 * 60 * 60 * 1000;
/** Without it: one working day, and the browser drops the cookie when it closes. */
export const SESSION_MS = 12 * 60 * 60 * 1000;

// 13-digit ms timestamp . 12 random bytes . 32-byte HMAC, both base64url.
const FORMAT = /^(\d{13})\.([A-Za-z0-9_-]{16})\.([A-Za-z0-9_-]{43})$/;
// … with a member: uuid without dashes, password_changed_at in ms.
const MEMBER_FORMAT = /^(\d{13})\.([A-Za-z0-9_-]{16})\.m([0-9a-f]{32})_(\d{1,15})\.([A-Za-z0-9_-]{43})$/;

export type SessionMember = { id: string; passwordVersion: number };
export type SessionSubject = { kind: "admin" } | { kind: "member"; id: string; passwordVersion: number };

const compact = (uuid: string) => uuid.replace(/-/g, "").toLowerCase();
const dashed = (hex: string) =>
  `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;

function signature(password: string, payload: string): Buffer {
  const key = createHmac("sha256", password).update("board-session-v1").digest();
  return createHmac("sha256", key).update(payload).digest();
}

export function issueSession(
  password: string,
  remember: boolean,
  now = Date.now(),
  member?: SessionMember,
) {
  const expiresAt = now + (remember ? REMEMBER_MS : SESSION_MS);
  const who = member ? `.m${compact(member.id)}_${Math.floor(member.passwordVersion)}` : "";
  const payload = `${expiresAt}.${randomBytes(12).toString("base64url")}${who}`;
  return { value: `${payload}.${signature(password, payload).toString("base64url")}`, expiresAt };
}

function signedAndFresh(payload: string, sig: string, expiresAt: number, password: string, now: number): boolean {
  // Expired, or further ahead than any session handed out here.
  if (!(expiresAt > now) || expiresAt > now + REMEMBER_MS + 60_000) return false;
  // Compare the text, not the decoded bytes: the last of 43 base64url
  // characters carries 2 unused bits, so decoding would accept 4 spellings
  // of the same signature.
  const got = Buffer.from(sig, "latin1");
  const want = Buffer.from(signature(password, payload).toString("base64url"), "latin1");
  return got.length === want.length && timingSafeEqual(got, want);
}

/** Who the cookie belongs to, or null when it is not a valid session now. */
export function sessionSubject(value: string, password: string, now = Date.now()): SessionSubject | null {
  if (!password || !value) return null;
  const a = FORMAT.exec(value);
  if (a) return signedAndFresh(`${a[1]}.${a[2]}`, a[3]!, Number(a[1]), password, now) ? { kind: "admin" } : null;
  const m = MEMBER_FORMAT.exec(value);
  if (!m) return null;
  if (!signedAndFresh(`${m[1]}.${m[2]}.m${m[3]}_${m[4]}`, m[5]!, Number(m[1]), password, now)) return null;
  const id = dashed(m[3]!);
  const passwordVersion = Number(m[4]);
  const member = cachedMember(id);
  if (!member || member.disabled || member.passwordVersion !== passwordVersion) return null;
  return { kind: "member", id, passwordVersion };
}

export function verifySession(value: string, password: string, now = Date.now()): boolean {
  return sessionSubject(value, password, now) !== null;
}

export function readCookie(req: IncomingMessage, name: string): string {
  const raw = req.headers.cookie;
  if (!raw) return "";
  for (const part of raw.split(";")) {
    const eq = part.indexOf("=");
    if (eq > 0 && part.slice(0, eq).trim() === name) return part.slice(eq + 1).trim();
  }
  return "";
}

export function hasValidSession(req: IncomingMessage, password: string): boolean {
  return verifySession(readCookie(req, SESSION_COOKIE), password);
}

/**
 * Served over https, directly or behind a proxy that says so. Trusting the
 * header is safe here: it can only add `Secure`, which makes the cookie
 * stricter, never looser.
 */
export function isHttps(req: IncomingMessage): boolean {
  if ((req.socket as { encrypted?: boolean }).encrypted) return true;
  const proto = String(req.headers["x-forwarded-proto"] || "").split(",")[0]?.trim().toLowerCase();
  return proto === "https";
}

export function sessionCookie(value: string, opts: { maxAgeMs?: number; secure: boolean }): string {
  return [
    `${SESSION_COOKIE}=${value}`,
    "Path=/",
    "HttpOnly",
    "SameSite=Strict",
    opts.maxAgeMs !== undefined ? `Max-Age=${Math.floor(opts.maxAgeMs / 1000)}` : "",
    opts.secure ? "Secure" : "",
  ]
    .filter(Boolean)
    .join("; ");
}

export function clearedSessionCookie(secure: boolean): string {
  return sessionCookie("", { maxAgeMs: 0, secure });
}
