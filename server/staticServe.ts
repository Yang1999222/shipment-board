/**
 * Serve Vite build output (dist/) from the API process in production (G5 §9.3).
 */
import {
  createReadStream,
  existsSync,
  readFileSync,
  statSync,
} from "node:fs";
import { extname, join, normalize, resolve, sep } from "node:path";
import type { IncomingMessage, ServerResponse } from "node:http";
import { pageCsp } from "./http/securityHeaders.ts";

const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".map": "application/json; charset=utf-8",
  ".txt": "text/plain; charset=utf-8",
};

export function shouldServeDist(): boolean {
  if (process.env.SERVE_DIST === "0" || process.env.SERVE_DIST === "false") {
    return false;
  }
  if (process.env.SERVE_DIST === "1" || process.env.SERVE_DIST === "true") {
    return true;
  }
  return process.env.NODE_ENV === "production";
}

export function resolveDistDir(
  cwd = process.cwd(),
  override = process.env.DIST_DIR,
): string {
  return resolve(cwd, override || "dist");
}

/** Map URL path → absolute file under dist, or null if unsafe / missing. */
export function resolveDistFile(
  distDir: string,
  urlPath: string,
): { file: string; spa: boolean } | null {
  const decoded = decodeURIComponent((urlPath || "/").split("?")[0] || "/");
  const rel =
    decoded === "/" ? "index.html" : decoded.replace(/^\/+/, "");
  // Reject traversal segments before SPA fallback.
  if (rel.split(/[/\\]/).some((p) => p === "..")) {
    return null;
  }
  const hasExt = Boolean(extname(rel));
  const candidateRel = hasExt ? rel : "index.html";
  const abs = normalize(join(distDir, candidateRel));
  const root = normalize(distDir + sep);
  if (!abs.startsWith(root) && abs !== normalize(distDir)) {
    return null;
  }
  if (existsSync(abs) && statSync(abs).isFile()) {
    return { file: abs, spa: !hasExt && decoded !== "/" };
  }
  // Missing hashed asset → not found (caller may 404). Extensionless → SPA.
  if (!hasExt) {
    const index = join(distDir, "index.html");
    if (existsSync(index)) return { file: index, spa: true };
  }
  return null;
}

/**
 * Attempt to serve a static file. Returns true if response was finished.
 * Never serves under /api/*.
 */
export function tryServeStatic(
  req: IncomingMessage,
  res: ServerResponse,
  distDir: string,
): boolean {
  const method = req.method || "GET";
  if (method !== "GET" && method !== "HEAD") return false;
  const rawUrl = req.url || "/";
  const pathOnly = rawUrl.split("?")[0] || "/";
  if (pathOnly.startsWith("/api/") || pathOnly === "/api") return false;

  const resolved = resolveDistFile(distDir, pathOnly);
  if (!resolved) return false;

  const ext = extname(resolved.file).toLowerCase();
  res.statusCode = 200;
  res.setHeader("Content-Type", MIME[ext] || "application/octet-stream");
  res.setHeader(
    "Cache-Control",
    ext === ".html" || resolved.spa
      ? "no-cache"
      : "public, max-age=31536000, immutable",
  );
  if (ext === ".html") {
    // v2.36.1 the page gets the full CSP (hash of its inline theme script)
    const csp = htmlCsp(resolved.file);
    if (csp) res.setHeader("Content-Security-Policy", csp);
  }
  if (method === "HEAD") {
    res.end();
    return true;
  }
  createReadStream(resolved.file).pipe(res);
  return true;
}

const cspCache = new Map<string, { mtimeMs: number; csp: string }>();

/** Full CSP for an HTML file, recomputed when the file changes (a rebuild). */
function htmlCsp(file: string): string | null {
  try {
    const { mtimeMs } = statSync(file);
    const hit = cspCache.get(file);
    if (hit && hit.mtimeMs === mtimeMs) return hit.csp;
    const csp = pageCsp(readFileSync(file, "utf8"));
    cspCache.set(file, { mtimeMs, csp });
    return csp;
  } catch {
    return null;
  }
}
