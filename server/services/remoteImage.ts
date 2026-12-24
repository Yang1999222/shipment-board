/**
 * 从链接取图片（v2.14.0）：添加图片的「从链接获取」和批量表格导入的图片列都走这里。
 *
 * 链接是用户贴的，所以按「不可信」处理：
 * - 只认 http / https，不带用户名密码；端口只能是默认的 80 / 443。
 * - 先解析域名，任何一个地址是内网 / 本机 / 保留段就拒绝；连接时直接连这个已检查过的地址
 *   （lookup 固定），防止解析两次拿到不同地址（DNS rebinding）。
 * - 自己跟跳转，最多 3 次，每一跳都重新检查。
 * - 整体 10 秒超时，最多读 10 MB；只收文件头是 JPEG / PNG / WEBP 的。
 * - 给的是商品页（HTML）：读 og:image / twitter:image / link rel=image_src，再取那张图（只跟一层）。
 */
import { lookup as dnsLookup } from "node:dns/promises";
import http from "node:http";
import https from "node:https";
import { isIP } from "node:net";
import type { LookupFunction } from "node:net";
import { sniffImage } from "./mediaImages.ts";

export const MAX_REMOTE_BYTES = 10 * 1024 * 1024;
const MAX_HTML_BYTES = 2 * 1024 * 1024;
const TIMEOUT_MS = 10_000;
const MAX_REDIRECTS = 3;

export type RemoteImage = { mimeType: "image/jpeg" | "image/png" | "image/webp"; bytes: Buffer; url: string; fileName: string };
export type RemoteFail = { ok: false; code: string; message: string };

function ipv4ToInt(ip: string): number {
  return ip.split(".").reduce((n, p) => (n << 8) + Number(p), 0) >>> 0;
}

const V4_BLOCKED: [string, number][] = [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.0.2.0", 24],
  ["192.168.0.0", 16],
  ["198.18.0.0", 15],
  ["198.51.100.0", 24],
  ["203.0.113.0", 24],
  ["224.0.0.0", 4],
  ["240.0.0.0", 4],
];

const V4_META_BLOCKED: [string, number][] = [
  ["0.0.0.0", 8],
  ["169.254.0.0", 16],
  ["224.0.0.0", 4],
];

function matchV4Ranges(ip: string, ranges: [string, number][]): boolean {
  const n = ipv4ToInt(ip);
  return ranges.some(([base, bits]) => {
    const mask = bits === 0 ? 0 : (~0 << (32 - bits)) >>> 0;
    return (n & mask) === (ipv4ToInt(base) & mask);
  });
}

function v4FromWords(hi: number, lo: number): string {
  return `${(hi >>> 8) & 0xff}.${hi & 0xff}.${(lo >>> 8) & 0xff}.${lo & 0xff}`;
}

function parseIpv6Part(part: string): number[] | null {
  if (!part) return [];
  const tokens = part.split(":");
  const words: number[] = [];
  for (let i = 0; i < tokens.length; i++) {
    const tok = tokens[i]!;
    if (tok.includes(".")) {
      if (i !== tokens.length - 1 || isIP(tok) !== 4) return null;
      const b = tok.split(".").map(Number);
      words.push(((b[0]! << 8) | b[1]!) >>> 0, ((b[2]! << 8) | b[3]!) >>> 0);
    } else {
      if (!/^[0-9a-f]{1,4}$/i.test(tok)) return null;
      words.push(parseInt(tok, 16));
    }
  }
  return words;
}

/** Parse full, compressed (::), or trailing dotted-quad IPv6 into 8 16-bit words. */
export function parseIpv6Hextets(ip: string): Uint16Array | null {
  const clean = ip.trim().toLowerCase().replace(/^\[|\]$/g, "");
  if (!clean || clean.includes("%")) return null;
  const dbl = clean.split("::");
  if (dbl.length > 2) return null;
  if (dbl.length === 2) {
    const left = parseIpv6Part(dbl[0]!);
    const right = parseIpv6Part(dbl[1]!);
    if (!left || !right) return null;
    // Dotted-quad is only valid at the end of the address (never before ::).
    if (dbl[0]!.includes(".")) return null;
    const missing = 8 - (left.length + right.length);
    if (missing < 1) return null;
    return Uint16Array.from([...left, ...new Array<number>(missing).fill(0), ...right]);
  }
  const full = parseIpv6Part(clean);
  if (!full || full.length !== 8) return null;
  return Uint16Array.from(full);
}

function isBlockedIpv6(ip: string, v4Check: (v4: string) => boolean, includePrivate: boolean): boolean {
  const w = parseIpv6Hextets(ip);
  if (!w) return true;
  const isZero = (end: number) => {
    for (let i = 0; i < end; i++) if (w[i] !== 0) return false;
    return true;
  };
  // ::/128 unspecified
  if (isZero(8)) return true;
  // ::1/128 loopback
  if (isZero(7) && w[7] === 1) return includePrivate;
  // ::/96 IPv4-compatible (low 32 bits != 0 and != 1)
  if (isZero(6)) return v4Check(v4FromWords(w[6]!, w[7]!));
  // ::ffff:0:0/96 IPv4-mapped
  if (isZero(5) && w[5] === 0xffff) return v4Check(v4FromWords(w[6]!, w[7]!));
  // ::ffff:0:0:0/96 IPv4-translated
  if (isZero(4) && w[4] === 0xffff && w[5] === 0) return v4Check(v4FromWords(w[6]!, w[7]!));
  // NAT64 well-known 64:ff9b::/96 and local-use 64:ff9b:1::/48
  if (w[0] === 0x0064 && w[1] === 0xff9b) {
    if (w[2] === 0 && w[3] === 0 && w[4] === 0 && w[5] === 0) return v4Check(v4FromWords(w[6]!, w[7]!));
    if (w[2] === 0x0001) return includePrivate ? true : v4Check(v4FromWords(w[6]!, w[7]!));
  }
  // 6to4 2002::/16 (embedded IPv4 in words 1 & 2)
  if (w[0] === 0x2002 && v4Check(v4FromWords(w[1]!, w[2]!))) return true;
  // fe80::/10 link-local
  if ((w[0]! & 0xffc0) === 0xfe80) return true;
  // ff00::/8 multicast
  if ((w[0]! & 0xff00) === 0xff00) return true;
  if (!includePrivate) return false;
  // 0100::/64 discard
  if (w[0] === 0x0100 && w[1] === 0 && w[2] === 0 && w[3] === 0) return true;
  // 2001:0000::/32 Teredo
  if (w[0] === 0x2001 && w[1] === 0x0000) return true;
  // 2001:0002::/48 benchmarking
  if (w[0] === 0x2001 && w[1] === 0x0002 && w[2] === 0x0000) return true;
  // 2001:0db8::/32 documentation
  if (w[0] === 0x2001 && w[1] === 0x0db8) return true;
  // fc00::/7 ULA
  if ((w[0]! & 0xfe00) === 0xfc00) return true;
  // fec0::/10 site-local
  if ((w[0]! & 0xffc0) === 0xfec0) return true;
  return false;
}

/** 元数据、链路本地、未指定、组播地址（不含本机回环和常规内网，供 AI Base URL 校验复用）。 */
export function isMetadataOrLinkLocalAddress(ip: string): boolean {
  const clean = ip.trim().replace(/^\[|\]$/g, "");
  const kind = isIP(clean);
  if (kind === 4) return matchV4Ranges(clean, V4_META_BLOCKED);
  if (kind === 6) return isBlockedIpv6(clean, (v4) => matchV4Ranges(v4, V4_META_BLOCKED), false);
  return true;
}

/** 内网、本机、链路本地、保留、组播地址：不许连。 */
export function isBlockedAddress(ip: string): boolean {
  const clean = ip.trim().replace(/^\[|\]$/g, "");
  const kind = isIP(clean);
  if (kind === 4) return matchV4Ranges(clean, V4_BLOCKED);
  if (kind === 6) return isBlockedIpv6(clean, (v4) => matchV4Ranges(v4, V4_BLOCKED), true);
  return true;
}

/** 检查链接本身（不联网）：协议、账号、端口。 */
export function checkUrl(raw: string, anyPort = false): { ok: true; url: URL } | RemoteFail {
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    return { ok: false, code: "bad_url", message: "链接看不懂" };
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return { ok: false, code: "bad_url", message: "只支持 http / https 链接" };
  if (url.username || url.password) return { ok: false, code: "bad_url", message: "链接里不能带用户名密码" };
  if (!anyPort && url.port && url.port !== "80" && url.port !== "443") return { ok: false, code: "bad_url", message: "只支持默认端口的链接" };
  return { ok: true, url };
}

export type FetchOptions = {
  /** 测试用：放行某些地址（比如本机的测试服务器）。 */
  allowAddress?: (ip: string) => boolean;
  /** 测试用：替换 DNS。 */
  resolve?: (host: string) => Promise<string[]>;
  timeoutMs?: number;
  /** 测试用：本机测试服务器的端口不是 80 / 443。 */
  anyPort?: boolean;
};

async function resolveHost(host: string, opts: FetchOptions): Promise<string[]> {
  const bare = host.replace(/^\[|\]$/g, "");
  if (isIP(bare)) return [bare];
  if (opts.resolve) return opts.resolve(bare);
  const all = await dnsLookup(bare, { all: true, verbatim: true });
  return all.map((a) => a.address);
}

type Got = { status: number; headers: http.IncomingHttpHeaders; body: Buffer; tooLarge: boolean };

function request(url: URL, address: string, limit: number, deadline: number): Promise<Got> {
  const family = isIP(address) === 6 ? 6 : 4;
  const pinned: LookupFunction = (_host, options, cb) => {
    if (options && (options as { all?: boolean }).all) (cb as unknown as (e: null, a: { address: string; family: number }[]) => void)(null, [{ address, family }]);
    else cb(null, address, family);
  };
  const mod = url.protocol === "https:" ? https : http;
  const totalMs = Math.max(100, deadline - Date.now());
  return new Promise((resolve, reject) => {
    let settled = false;
    let ended = false;
    let timer: NodeJS.Timeout | undefined;
    const finish = (fn: () => void) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      fn();
    };
    const req = mod.request(
      url,
      {
        method: "GET",
        lookup: pinned,
        headers: {
          "User-Agent": "Mozilla/5.0 (compatible; board-image-fetch/1.0)",
          Accept: "image/avif,image/webp,image/png,image/jpeg,text/html;q=0.8,*/*;q=0.5",
        },
        timeout: totalMs,
      },
      (res) => {
        const chunks: Buffer[] = [];
        let size = 0;
        let tooLarge = false;
        const declared = Number(res.headers["content-length"] || 0);
        if (declared > limit) {
          tooLarge = true;
          res.destroy();
          finish(() => resolve({ status: res.statusCode || 0, headers: res.headers, body: Buffer.alloc(0), tooLarge }));
          return;
        }
        res.on("data", (c: Buffer) => {
          size += c.length;
          if (size > limit) {
            tooLarge = true;
            res.destroy();
            finish(() => resolve({ status: res.statusCode || 0, headers: res.headers, body: Buffer.alloc(0), tooLarge }));
            return;
          }
          chunks.push(c);
        });
        res.on("end", () => {
          ended = true;
          finish(() => resolve({ status: res.statusCode || 0, headers: res.headers, body: Buffer.concat(chunks), tooLarge }));
        });
        res.on("close", () => {
          if (tooLarge) {
            finish(() => resolve({ status: res.statusCode || 0, headers: res.headers, body: Buffer.alloc(0), tooLarge }));
          } else if (!ended) {
            finish(() => reject(new Error("premature_close")));
          }
        });
        res.on("error", (err) => finish(() => reject(err)));
      },
    );
    timer = setTimeout(() => {
      req.destroy(new Error("timeout"));
      finish(() => reject(new Error("timeout")));
    }, totalMs);
    timer.unref?.();
    req.on("timeout", () => {
      req.destroy(new Error("timeout"));
      finish(() => reject(new Error("timeout")));
    });
    req.on("error", (err) => finish(() => reject(err)));
    req.end();
  });
}

/** 取一个链接（跟跳转、每跳检查地址）。 */
async function get(raw: string, limit: number, opts: FetchOptions, deadline: number): Promise<{ ok: true; got: Got; url: URL } | RemoteFail> {
  let current = raw;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    const checked = checkUrl(current, opts.anyPort);
    if (!checked.ok) return checked;
    const url = checked.url;
    let addrs: string[];
    try {
      addrs = await resolveHost(url.hostname, opts);
    } catch {
      return { ok: false, code: "unreachable", message: "域名解析不了" };
    }
    if (!addrs.length) return { ok: false, code: "unreachable", message: "域名解析不了" };
    const allowed = (ip: string) => opts.allowAddress?.(ip) || !isBlockedAddress(ip);
    if (!addrs.every(allowed)) return { ok: false, code: "blocked", message: "不能从内网或本机地址取图片" };
    if (Date.now() > deadline) return { ok: false, code: "timeout", message: "图片链接超时" };
    let got: Got;
    try {
      got = await request(url, addrs[0]!, limit, deadline);
    } catch (e) {
      return { ok: false, code: (e as Error).message === "timeout" ? "timeout" : "unreachable", message: (e as Error).message === "timeout" ? "图片链接超时" : "图片链接无法访问" };
    }
    if (got.status >= 300 && got.status < 400 && got.headers.location) {
      try {
        current = new URL(String(got.headers.location), url).href;
      } catch {
        return { ok: false, code: "bad_url", message: "跳转链接看不懂" };
      }
      continue;
    }
    if (got.tooLarge) return { ok: false, code: "too_large", message: "图片超过 10 MB" };
    if (got.status < 200 || got.status >= 300) return { ok: false, code: "unreachable", message: `图片链接无法访问（HTTP ${got.status}）` };
    return { ok: true, got, url };
  }
  return { ok: false, code: "unreachable", message: "跳转次数太多" };
}

/** 商品页里的主图：og:image → twitter:image → link rel=image_src。 */
export function findPageImage(html: string, base: string): string | null {
  // 最后一个「>」后面不会再有完整的标签
  const head = html.slice(0, html.lastIndexOf(">", 400_000 - 1) + 1);
  const metas = head.match(/<meta\b[^>]*>/gi) || [];
  const attr = (tag: string, name: string) => {
    const m = new RegExp(`\\b${name}\\s*=\\s*("([^"]*)"|'([^']*)'|([^\\s>]+))`, "i").exec(tag);
    return m ? (m[2] ?? m[3] ?? m[4] ?? "") : null;
  };
  const pick = (keys: string[]) => {
    for (const key of keys) {
      for (const tag of metas) {
        const prop = (attr(tag, "property") || attr(tag, "name") || "").toLowerCase();
        if (prop === key) {
          const c = attr(tag, "content");
          if (c) return c;
        }
      }
    }
    return null;
  };
  let found = pick(["og:image:secure_url", "og:image", "og:image:url", "twitter:image", "twitter:image:src"]);
  if (!found) {
    for (const tag of head.match(/<link\b[^>]*>/gi) || []) {
      if ((attr(tag, "rel") || "").toLowerCase() === "image_src") {
        found = attr(tag, "href");
        if (found) break;
      }
    }
  }
  if (!found) return null;
  const decoded = found.replace(/&amp;/g, "&").replace(/&#x2F;/gi, "/").replace(/&#47;/g, "/");
  try {
    return new URL(decoded, base).href;
  } catch {
    return null;
  }
}

function nameFrom(url: URL, mime: string): string {
  const seg = url.pathname.split("/").filter(Boolean).pop() || "";
  let decoded = seg;
  try {
    decoded = decodeURIComponent(seg);
  } catch {
    /* keep raw segment on malformed percent-encoding */
  }
  const last = decoded.replace(/[\p{Cc}]/gu, "");
  const ext = mime === "image/jpeg" ? "jpg" : mime.split("/")[1]!;
  const base = (last || url.hostname).slice(0, 120);
  return /\.(jpe?g|png|webp)$/i.test(base) ? base : `${base}.${ext}`;
}

/** 链接 → 图片字节。 */
export async function fetchRemoteImage(raw: string, opts: FetchOptions = {}): Promise<({ ok: true } & RemoteImage) | RemoteFail> {
  const deadline = Date.now() + (opts.timeoutMs ?? TIMEOUT_MS);
  const first = await get(raw, Math.max(MAX_REMOTE_BYTES, MAX_HTML_BYTES), opts, deadline);
  if (!first.ok) return first;
  let { got, url } = first;
  const type = String(got.headers["content-type"] || "").toLowerCase();
  if (!sniffImage(got.body) && (type.includes("html") || /^\s*</.test(got.body.subarray(0, 200).toString("utf8")))) {
    if (got.body.length > MAX_HTML_BYTES) return { ok: false, code: "not_image", message: "页面太大，找不到商品图" };
    const img = findPageImage(got.body.toString("utf8"), url.href);
    if (!img) return { ok: false, code: "not_image", message: "这个页面里找不到商品图，请贴图片地址" };
    const second = await get(img, MAX_REMOTE_BYTES, opts, deadline);
    if (!second.ok) return second;
    ({ got, url } = second);
  }
  if (got.body.length > MAX_REMOTE_BYTES) return { ok: false, code: "too_large", message: "图片超过 10 MB" };
  const mime = sniffImage(got.body);
  if (!mime) return { ok: false, code: "not_image", message: "链接不是 JPG、PNG、WEBP 图片" };
  return { ok: true, mimeType: mime, bytes: got.body, url: url.href, fileName: nameFrom(url, mime) };
}
