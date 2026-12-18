/**
 * Headers on every response from the board: the page, its files, the API and
 * error replies alike.
 *
 * - Frames: no other website may show the board inside a frame. A page you
 *   happen to have open could otherwise lay the board invisibly under its own
 *   buttons and trick a click onto 恢复备份 / 删除 (clickjacking).
 *   X-Frame-Options for older browsers, CSP frame-ancestors for current ones.
 * - nosniff: a JSON or text reply is never run as a script or a page.
 * - no-referrer: links out (carriers, mail, Notion) do not tell that site the
 *   board's address.
 * - Cross-Origin-Resource-Policy: other sites cannot load the board's replies
 *   as images or scripts to read them through side channels.
 *
 * The board itself uses no frames, plugins or <base>, so none of this changes
 * how it works. Vite dev / preview send the same set (vite.config.ts).
 */
import { createHash } from "node:crypto";
import type { ServerResponse } from "node:http";

export const SECURITY_HEADERS: Readonly<Record<string, string>> = {
  "X-Frame-Options": "DENY",
  "Content-Security-Policy": "frame-ancestors 'none'; object-src 'none'; base-uri 'self'",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
  "Cross-Origin-Resource-Policy": "same-origin",
};

export function applySecurityHeaders(res: ServerResponse): void {
  for (const [name, value] of Object.entries(SECURITY_HEADERS)) {
    res.setHeader(name, value);
  }
}

/** sha256 of each inline <script> (no src) in the page, as CSP sources. */
export function inlineScriptHashes(html: string): string[] {
  const out: string[] = [];
  const re = /<script\b([^>]*)>([\s\S]*?)<\/script>/gi;
  for (let m = re.exec(html); m; m = re.exec(html)) {
    if (/\bsrc\s*=/i.test(m[1] || "")) continue;
    out.push(`'sha256-${createHash("sha256").update(m[2] || "", "utf8").digest("base64")}'`);
  }
  return [...new Set(out)];
}

/**
 * v2.36.1 The built page's full Content-Security-Policy (served by
 * staticServe.ts with index.html only; Vite dev keeps the short one, because
 * hot reload injects its own inline scripts).
 *
 * - Scripts: only the board's own files, plus the inline theme script in
 *   index.html by its hash. A note or mail subject that somehow got into the
 *   page as HTML still could not run code or send data elsewhere.
 * - 'wasm-unsafe-eval': OCR (tesseract.js) compiles its WebAssembly core; no
 *   JavaScript eval is allowed.
 * - Styles: own files plus inline styles (React style props, theme colours).
 * - Images: own files, data: and blob: (pasted / chosen pictures before upload).
 * - connect-src 'self': the page only talks to its own API; carriers, mail,
 *   exchange rates and image links are all fetched by the server.
 * - Workers: the OCR worker file from /ocr (blob: kept for libraries that wrap
 *   a worker).
 */
export function pageCsp(html: string): string {
  return [
    "default-src 'self'",
    ["script-src 'self' 'wasm-unsafe-eval'", ...inlineScriptHashes(html)].join(" "),
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "font-src 'self' data:",
    "connect-src 'self'",
    "worker-src 'self' blob:",
    "manifest-src 'self'",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ].join("; ");
}
