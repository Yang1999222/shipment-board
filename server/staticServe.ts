/**
 * Serve Vite build output (dist/) from the API process in production (G5 §9.3).
 */
import {
  createReadStream,
  existsSync,
  readFileSync,
  realpathSync,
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

const SVG_CSP = "default-src 'none'; style-src 'unsafe-inline'; sandbox";

function safeDecodePath(rawPath: string): string | null {
  let decoded: string;
  try {
    decoded = decodeURIComponent((rawPath || "/").split("?")[0] || "/");
  } catch {
    return null;
  }
  if (decoded.includes("\0")) return null;
  return decoded;
}

function realPathInside(candidate: string, realRoot: string): string | null {
  let realCandidate: string;
  try {
    realCandidate = realpathSync(candidate);
  } catch {
    return null;
  }
  const rootPrefix = realRoot.endsWith(sep) ? realRoot : realRoot + sep;
  if (!realCandidate.startsWith(rootPrefix) && realCandidate !== realRoot) {
    return null;
  }
  return realCandidate;
}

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

function resolveDecodedDistFile(
  distDir: string,
  decoded: string,
): { file: string; spa: boolean } | null {
  const rel =
    decoded === "/" ? "index.html" : decoded.replace(/^\/+/, "");
  // Reject traversal segments before SPA fallback.
  if (rel.split(/[/\\]/).some((p) => p === "..")) {
    return null;
  }
  let realRoot: string;
  try {
    realRoot = realpathSync(distDir);
  } catch {
    return null;
  }
  const hasExt = Boolean(extname(rel));
  const candidateRel = hasExt ? rel : "index.html";
  const abs = normalize(join(realRoot, candidateRel));
  const rootPrefix = realRoot.endsWith(sep) ? realRoot : realRoot + sep;
  if (!abs.startsWith(rootPrefix) && abs !== realRoot) {
    return null;
  }
  if (existsSync(abs)) {
    const realFile = realPathInside(abs, realRoot);
    if (!realFile) {
      return null;
    }
    try {
      if (statSync(realFile).isFile()) {
        return { file: realFile, spa: !hasExt && decoded !== "/" };
      }
    } catch {
      return null;
    }
  }
  // Missing hashed asset → not found (caller may 404). Extensionless → SPA.
  if (!hasExt) {
    const index = join(realRoot, "index.html");
    if (existsSync(index)) {
      const realIndex = realPathInside(index, realRoot);
      if (!realIndex) return null;
      try {
        if (statSync(realIndex).isFile()) return { file: realIndex, spa: true };
      } catch {
        return null;
      }
    }
  }
  return null;
}

/** Map URL path → absolute file under dist, or null if unsafe / missing. */
export function resolveDistFile(
  distDir: string,
  urlPath: string,
): { file: string; spa: boolean } | null {
  const decoded = safeDecodePath(urlPath);
  if (decoded === null) return null;
  return resolveDecodedDistFile(distDir, decoded);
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
  const decodedPath = safeDecodePath(req.url || "/");
  if (decodedPath === null) return false;
  if (decodedPath.startsWith("/api/") || decodedPath === "/api") return false;

  const resolved = resolveDecodedDistFile(distDir, decodedPath);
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
  } else if (ext === ".svg") {
    res.setHeader("Content-Security-Policy", SVG_CSP);
  }
  if (method === "HEAD") {
    res.end();
    return true;
  }
  createReadStream(resolved.file)
    .on("error", () => {
      if (!res.headersSent) res.statusCode = 404;
      res.end();
    })
    .pipe(res);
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
