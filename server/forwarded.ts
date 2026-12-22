/**
 * Requests passed on by a reverse proxy or tunnel on this computer (外网访问).
 *
 * They reach the board from 127.0.0.1, so the socket address alone cannot tell
 * them from someone sitting at this computer. The proxy's own headers can.
 * A header is only ever used to be stricter, or to pick a rate-limit bucket
 * (with a total cap on top, see guessBuckets), so forging one gains nothing.
 */
import type { IncomingMessage } from "node:http";
import { isIP } from "node:net";

const MARKS = ["forwarded", "x-forwarded-for", "x-forwarded-host", "x-forwarded-proto", "x-real-ip", "cf-connecting-ip", "tailscale-user-login"];

const header = (req: IncomingMessage, name: string) => {
  const v = req.headers[name];
  return String(Array.isArray(v) ? v.join(",") : v || "").trim();
};

export const isForwarded = (req: IncomingMessage) => MARKS.some((h) => header(req, h));

/** The visitor's address as the nearest proxy saw it: the last entry, since each proxy appends. */
export function forwardedFor(req: IncomingMessage): string | null {
  const last = header(req, "x-forwarded-for").split(",").at(-1)!.trim() || header(req, "x-real-ip");
  const ip = last.replace(/^\[|\](:\d+)?$/g, "").replace(/^::ffff:/i, "");
  return isIP(ip) ? ip.toLowerCase() : null;
}

/** true = https, false = http, null = the proxy does not say. */
export function forwardedHttps(req: IncomingMessage): boolean | null {
  const proto = header(req, "x-forwarded-proto").split(",").at(-1)!.trim().toLowerCase();
  return proto ? proto === "https" : null;
}

/** Home / office networks and Tailscale (100.64/10): http is acceptable there. */
export function isPrivateAddress(ip: string): boolean {
  const m = /^(\d+)\.(\d+)\./.exec(ip);
  if (!m) return ip === "::1" || /^f[cd][0-9a-f]{2}:/.test(ip) || /^fe80:/.test(ip);
  const [a, b] = [Number(m[1]), Number(m[2])];
  return a === 10 || a === 127 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127);
}

/** 只在自己家里、公司里或这台电脑上才有的名字和地址；其余的 Host 都是从外面打开的。 */
export function isInsideHost(hostname: string): boolean {
  const h = hostname.toLowerCase().replace(/^\[|\]$/g, "").replace(/\.$/, "");
  return isIP(h) ? isPrivateAddress(h) : !h.includes(".") || /\.(localhost|local|lan|home|internal|home\.arpa)$/.test(h);
}

export type RemoteVisit = { at: string; host: string; https: boolean | null };
let last: RemoteVisit | null = null;
/** 设置页「外网访问」：最近一次经代理打开的样子。只记在内存里，不记来访地址。 */
export const lastRemoteVisit = () => last;
export function noteRemoteVisit(req: IncomingMessage) {
  last = { at: new Date().toISOString(), host: String(req.headers.host || "").slice(0, 200), https: forwardedHttps(req) };
}
