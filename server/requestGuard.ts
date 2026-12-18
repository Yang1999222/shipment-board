/**
 * Browser-facing request guards for the local board API.
 *
 * - Host allowlist: blocks DNS-rebinding (evil.example → 127.0.0.1) because the
 *   browser still sends the attacker's hostname in `Host`. Loopback names, IP
 *   addresses and API_ALLOWED_HOSTS pass.
 * - Cross-site writes: blocks "simple" POSTs from other sites (text/plain,
 *   no-cors) that skip CORS preflight, by checking Sec-Fetch-Site / Origin and
 *   requiring a JSON content type whenever a body is sent.
 * - Body parsing: size cap and a 400 for malformed JSON instead of silently `{}`.
 */
import type { IncomingMessage } from "node:http";

export class HttpError extends Error {
  status: number;
  code: string;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export type GuardDecision =
  | { ok: true }
  | { ok: false; status: number; code: string; message: string };

const LOOPBACK_NAMES = new Set(["localhost", "127.0.0.1", "[::1]", "::1"]);

/** Hostname (lowercase, no port) from a Host header value. */
export function hostnameOf(hostHeader: string): string {
  const raw = hostHeader.trim().toLowerCase();
  if (!raw) return "";
  if (raw.startsWith("[")) {
    const end = raw.indexOf("]");
    return end > 0 ? raw.slice(0, end + 1) : raw;
  }
  const colon = raw.lastIndexOf(":");
  return colon > 0 ? raw.slice(0, colon) : raw;
}

/**
 * Extra hostnames from API_ALLOWED_HOSTS (comma list). `*` / `all` disables
 * the check (only for deployments behind a trusted reverse proxy).
 */
export function configuredAllowedHosts(): Set<string> | "any" {
  const raw = String(process.env.API_ALLOWED_HOSTS || "").trim();
  if (raw === "*" || raw.toLowerCase() === "all") return "any";
  const set = new Set(LOOPBACK_NAMES);
  for (const part of raw.split(",")) {
    const h = part.trim().toLowerCase();
    if (h) set.add(h);
  }
  return set;
}

/**
 * An IP address as the host (192.168.1.5, [fe80::1]). A DNS-rebinding page
 * always reaches the board through a host *name* it controls, so addresses are
 * safe to allow, as Vite does. This is what lets colleagues open
 * http://<this computer's address>:43125 without extra settings.
 */
export function isIpLiteral(name: string): boolean {
  const v4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(name);
  if (v4) return v4.slice(1).every((part) => Number(part) <= 255);
  return /^\[[0-9a-f:.]+\]$/.test(name) && name.includes(":");
}

export function isAllowedHost(hostHeader: string | undefined): boolean {
  const allowed = configuredAllowedHosts();
  if (allowed === "any") return true;
  const name = hostnameOf(String(hostHeader || ""));
  if (!name) return false;
  if (allowed.has(name) || isIpLiteral(name)) return true;
  // Leading-dot entries allow subdomains: ".example.com"
  for (const entry of allowed) {
    if (entry.startsWith(".") && name.endsWith(entry)) return true;
  }
  return false;
}

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

function header(req: IncomingMessage, name: string): string {
  const v = req.headers[name];
  return Array.isArray(v) ? String(v[0] || "") : String(v || "");
}

/** Server-to-server callers (webhooks) are exempt from browser-origin checks. */
const ORIGIN_EXEMPT_PATHS = new Set(["/api/track/webhook"]);

export function guardBrowserRequest(
  req: IncomingMessage,
  path: string,
): GuardDecision {
  if (!path.startsWith("/api/") && path !== "/api") return { ok: true };

  if (!isAllowedHost(req.headers.host)) {
    return {
      ok: false,
      status: 421,
      code: "host_not_allowed",
      message:
        "Host 不在允许列表内（防 DNS 重绑定）；用域名访问时在 API_ALLOWED_HOSTS 里加上它",
    };
  }

  const method = (req.method || "GET").toUpperCase();
  if (SAFE_METHODS.has(method) || ORIGIN_EXEMPT_PATHS.has(path)) {
    return { ok: true };
  }

  const fetchSite = header(req, "sec-fetch-site").toLowerCase();
  if (fetchSite && fetchSite !== "same-origin" && fetchSite !== "none") {
    return {
      ok: false,
      status: 403,
      code: "cross_site",
      message: "拒绝跨站写请求",
    };
  }

  const origin = header(req, "origin");
  if (origin) {
    let originHost = "";
    try {
      originHost = new URL(origin).host.toLowerCase();
    } catch {
      originHost = "";
    }
    const reqHost = String(req.headers.host || "").toLowerCase();
    if (!originHost || originHost !== reqHost) {
      return {
        ok: false,
        status: 403,
        code: "cross_origin",
        message: "拒绝跨源写请求",
      };
    }
  }

  const length = Number(header(req, "content-length") || 0);
  const chunked = header(req, "transfer-encoding").toLowerCase() === "chunked";
  if (length > 0 || chunked) {
    const type = header(req, "content-type").toLowerCase();
    if (!type.startsWith("application/json")) {
      return {
        ok: false,
        status: 415,
        code: "json_required",
        message: "写请求的请求体必须是 application/json",
      };
    }
  }
  return { ok: true };
}

export function maxBodyBytes(): number {
  const n = Number(process.env.API_MAX_BODY_BYTES || 0);
  return Number.isFinite(n) && n > 0 ? n : 2 * 1024 * 1024;
}

type Json =
  | Record<string, unknown>
  | unknown[]
  | string
  | number
  | boolean
  | null;

/** Read a JSON body with a size cap; empty body → `{}`; bad JSON → HttpError 400. */
export async function readJsonBody(
  req: IncomingMessage,
  limit = maxBodyBytes(),
): Promise<Json> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const c of req) {
    const buf = c as Buffer;
    size += buf.length;
    if (size > limit) {
      throw new HttpError(413, "body_too_large", `请求体超过 ${limit} 字节上限`);
    }
    chunks.push(buf);
  }
  if (!chunks.length) return {};
  const text = Buffer.concat(chunks).toString("utf8");
  if (!text.trim()) return {};
  try {
    return JSON.parse(text) as Json;
  } catch {
    throw new HttpError(400, "invalid_json", "请求体不是合法的 JSON");
  }
}
