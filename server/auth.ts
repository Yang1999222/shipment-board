/**
 * Board API access control (architecture review §4).
 * - Prefer loopback bind (API_HOST default 127.0.0.1).
 * - When BOARD_API_TOKEN (the access password) is set, require either the
 *   session cookie from 登录 (session.ts / sessionCookie.ts) or the password
 *   itself as a header (scripts, curl).
 * - When token unset, reject non-loopback callers (defense if bound to 0.0.0.0).
 * - API_TRUST_CONTAINER_NETWORK=1 (compose.yaml only): inside a container,
 *   requests from the host arrive from the bridge gateway, a private address,
 *   not loopback. Treat private-network callers as local. Safe only when the
 *   published port is bound to 127.0.0.1 on the host, as compose.yaml does.
 */

import { createHash, timingSafeEqual } from "node:crypto";
import type { IncomingMessage } from "node:http";
import { forwardedFor, forwardedHttps, isForwarded, isInsideHost, isPrivateAddress, noteRemoteVisit } from "./forwarded.ts";
import { checkRateLimit, peekRateLimit, recordRateLimitHit, type RateLimitResult } from "./rateLimit.ts";
import { hostnameOf } from "./requestGuard.ts";
import { hasValidSession } from "./sessionCookie.ts";

/**
 * Compare a presented token with the configured one in constant time. Both are
 * hashed first, so neither the content nor the length can be guessed from how
 * long a refusal takes. An empty token never matches.
 */
export function tokensMatch(presented: string, expected: string): boolean {
  if (!presented || !expected) return false;
  const a = createHash("sha256").update(presented).digest();
  const b = createHash("sha256").update(expected).digest();
  return timingSafeEqual(a, b);
}

export function configuredBoardToken(): string {
  return String(process.env.BOARD_API_TOKEN || "").trim();
}

/**
 * Caller's address as a rate-limit key (IPv4-mapped IPv6 shown as plain IPv4).
 * Behind a proxy on this computer: the visitor's address, so one stranger
 * guessing does not lock everyone out.
 */
export function remoteKey(req: IncomingMessage): string {
  const direct = String(req.socket.remoteAddress || "?").replace(/^::ffff:/, "");
  return (viaLocalProxy(req) && forwardedFor(req)) || direct;
}

/** A proxy on this computer (or the container host) passed this request on. */
export function viaLocalProxy(req: IncomingMessage): boolean {
  return isForwarded(req) && (isLoopbackRemote(req) || (trustContainerNetwork() && isPrivateNetworkRemote(req)));
}

/**
 * Tries of one password count per address; those through a proxy also count
 * together (60 a minute), because a visitor may be able to forge the address.
 */
function guessBuckets(kind: "login" | "board_token" | "webhook_token", req: IncomingMessage): [string, string][] {
  const own: [string, string] = [kind, remoteKey(req)];
  return viaLocalProxy(req) ? [own, ["proxied_guess", kind]] : [own];
}
const firstRefusal = (results: RateLimitResult[]): RateLimitResult => results.find((r) => !r.ok) ?? { ok: true };
export const checkGuess = (kind: "login" | "board_token" | "webhook_token", req: IncomingMessage) => firstRefusal(guessBuckets(kind, req).map(([k, key]) => checkRateLimit(k, key)));
export const peekGuess = (kind: "login" | "board_token" | "webhook_token", req: IncomingMessage) => firstRefusal(guessBuckets(kind, req).map(([k, key]) => peekRateLimit(k, key)));
export const recordGuess = (kind: "login" | "board_token" | "webhook_token", req: IncomingMessage) => guessBuckets(kind, req).forEach(([k, key]) => recordRateLimitHit(k, key));

/**
 * Opened from the public internet without https: passwords and orders would
 * travel in the clear. When the proxy does not say which it was, assume http.
 */
export function insecureRemote(req: IncomingMessage): AuthDecision | null {
  const host = req.headers.host ? hostnameOf(req.headers.host) : "";
  const marked = viaLocalProxy(req);
  // A tunnel that adds no headers still shows the outside name in Host.
  if (!marked && !(host && !isInsideHost(host) && isLoopbackRemote(req))) return null;
  noteRemoteVisit(req);
  const https = forwardedHttps(req);
  if (https) return null;
  // No password yet: refused further on, with the advice to set one first.
  if (https === null && !configuredBoardToken()) return null;
  const from = forwardedFor(req);
  if (from ? isPrivateAddress(from) : https === null && isInsideHost(host)) return null;
  const message =
    https === false
      ? "从外网打开看板要用 https:// 开头的地址，这次是 http://，已拒绝"
      : "看板没法确认这次用的是不是 https://，已拒绝。请让反向代理带上 X-Forwarded-Proto；就在这台电脑上看的话，用 http://127.0.0.1 打开";
  return { ok: false, status: 403, code: "https_required", message };
}

export function isLoopbackRemote(req: IncomingMessage): boolean {
  const raw = String(req.socket.remoteAddress || "");
  return (
    raw === "127.0.0.1" ||
    raw === "::1" ||
    raw === "::ffff:127.0.0.1" ||
    raw.endsWith("/127.0.0.1")
  );
}

function normalizeRemote(raw: string): string {
  const lower = raw.trim().toLowerCase();
  return lower.startsWith("::ffff:") ? lower.slice(7) : lower;
}

function parseIpv4(addr: string): number | null {
  const parts = /^(0|[1-9]\d{0,2})\.(0|[1-9]\d{0,2})\.(0|[1-9]\d{0,2})\.(0|[1-9]\d{0,2})$/.exec(addr);
  if (!parts) return null;
  let out = 0;
  for (let i = 1; i <= 4; i++) {
    const n = Number(parts[i]);
    if (!Number.isInteger(n) || n < 0 || n > 255) return null;
    out = out * 256 + n;
  }
  return out >>> 0;
}

/** 10/8, 172.16/12, 192.168/16, IPv6 ULA fc00::/7 (also as ::ffff:-mapped v4). */
export function isPrivateNetworkRemote(req: IncomingMessage): boolean {
  const raw = String(req.socket.remoteAddress || "").toLowerCase();
  const v4 = raw.startsWith("::ffff:") ? raw.slice(7) : raw;
  const m = /^(\d+)\.(\d+)\.\d+\.\d+$/.exec(v4);
  if (m) {
    const a = Number(m[1]);
    const b = Number(m[2]);
    return a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168);
  }
  return /^f[cd][0-9a-f]{2}:/.test(raw);
}

/** Comma-separated IPv4 CIDRs or exact IPv4/IPv6 addresses from API_TRUSTED_CIDRS. */
export function configuredTrustedCidrs(): string[] {
  return String(process.env.API_TRUSTED_CIDRS || "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
}

function matchesTrustedEntry(remoteAddr: string, entry: string): boolean {
  const remoteNorm = normalizeRemote(remoteAddr);
  if (!remoteNorm) return false;
  const entryTrimmed = entry.trim();
  if (!entryTrimmed) return false;
  const slash = entryTrimmed.indexOf("/");
  if (slash !== -1) {
    const netStr = normalizeRemote(entryTrimmed.slice(0, slash));
    const prefixStr = entryTrimmed.slice(slash + 1);
    if (!/^\d{1,2}$/.test(prefixStr)) return false;
    const prefix = Number(prefixStr);
    if (prefix < 0 || prefix > 32) return false;
    const netIp = parseIpv4(netStr);
    const remoteIp = parseIpv4(remoteNorm);
    if (netIp === null || remoteIp === null) return false;
    const mask = prefix === 0 ? 0 : (0xffffffff << (32 - prefix)) >>> 0;
    return ((remoteIp & mask) >>> 0) === ((netIp & mask) >>> 0);
  }
  return remoteNorm === normalizeRemote(entryTrimmed);
}

export function isTrustedCidrRemote(req: IncomingMessage, cidrs = configuredTrustedCidrs()): boolean {
  const raw = String(req.socket.remoteAddress || "");
  return cidrs.some((entry) => matchesTrustedEntry(raw, entry));
}

export function trustContainerNetwork(): boolean {
  const v = String(process.env.API_TRUST_CONTAINER_NETWORK || "").trim().toLowerCase();
  return v === "1" || v === "true";
}

export function extractBoardToken(req: IncomingMessage): string {
  const header = req.headers["x-board-token"];
  if (typeof header === "string" && header.trim()) return header.trim();
  const auth = req.headers.authorization;
  if (typeof auth === "string") {
    const m = /^Bearer\s+(.+)$/i.exec(auth.trim());
    if (m?.[1]) return m[1].trim();
  }
  return "";
}

const LOCAL_NAMES = new Set(["localhost", "127.0.0.1", "[::1]"]);

export type AuthDecision =
  | { ok: true }
  | { ok: false; status: number; code: "login_required" | "local_only" | "rate_limited" | "https_required"; message: string; retryAfterSec?: number };

/**
 * Protect data-plane /api routes. The static UI (G5 SERVE_DIST) stays loadable
 * without a login: it holds no data and shows the 登录 screen, after which the
 * browser sends the session cookie with every API call.
 */
export function authorizeBoardRequest(
  req: IncomingMessage,
  path: string,
): AuthDecision {
  // Non-API paths (static SPA assets) — not board data plane.
  if (!path.startsWith("/api/") && path !== "/api") {
    return { ok: true };
  }

  // Health stays public for probes; 登录 has to answer before a login.
  if (path === "/api/health" || path === "/api/session") return { ok: true };

  const insecure = insecureRemote(req);
  if (insecure) return insecure;

  // Google、飞书授权跳回本机（v2.7.0）：浏览器可能没带看板的登录 cookie（127.0.0.1 和
  // localhost 算不同站点）；靠一次性 state 校验，只能完成由看板发起的那一次连接。
  if (path === "/api/google/callback" || path === "/api/task-sync/feishu/callback") return { ok: true };

  // Track webhook uses its own token check downstream.
  if (path === "/api/track/webhook") return { ok: true };

  const expected = configuredBoardToken();
  if (expected) {
    if (hasValidSession(req, expected)) return { ok: true };
    const got = extractBoardToken(req);
    if (got) {
      // v2.36.1 猜令牌限流：带了令牌头（X-Board-Token / Bearer）猜错，每分钟每地址 10 次
      // （「board_token」额度，和页面登录分开算）。超了以后连对的也先不答，免得还能一直试；
      // 只有猜错的才算一次。
      const key = remoteKey(req);
      const locked = peekGuess("board_token", req);
      if (!locked.ok) {
        return {
          ok: false,
          status: 429,
          code: "rate_limited",
          retryAfterSec: locked.retryAfterSec,
          message: `访问密码试错太多次，请 ${locked.retryAfterSec} 秒后再试`,
        };
      }
      if (tokensMatch(got, expected)) return { ok: true };
      recordGuess("board_token", req);
      console.warn(`[访问] 来自 ${key} 的请求带了错误的访问密码（X-Board-Token / Bearer）`);
    }
    return {
      ok: false,
      status: 401,
      code: "login_required",
      message: "需要先登录：在页面上输入访问密码（脚本可用 X-Board-Token）",
    };
  }

  const trustedCidrs = configuredTrustedCidrs();
  const containerTrusted =
    trustContainerNetwork() &&
    (trustedCidrs.length > 0
      ? isTrustedCidrRemote(req, trustedCidrs)
      : isPrivateNetworkRemote(req));
  // Behind a proxy or tunnel, "from this computer" proves nothing. One that adds
  // no headers still shows the outside name or address in Host.
  const outsideName = isLoopbackRemote(req) && Boolean(req.headers.host) && !LOCAL_NAMES.has(hostnameOf(req.headers.host!));
  if (isForwarded(req) || outsideName || (!isLoopbackRemote(req) && !containerTrusted)) {
    return {
      ok: false,
      status: 403,
      code: "local_only",
      message:
        "这台看板没有设置访问密码（BOARD_API_TOKEN），只允许本机打开；要让别的电脑访问，先设置访问密码",
    };
  }
  return { ok: true };
}
