/** v2.36.1 页面的完整 CSP：内联主题脚本按哈希放行，其余脚本只认本站文件。 */
import { describe, expect, it } from "vitest";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { IncomingMessage, ServerResponse } from "node:http";
import { inlineScriptHashes, pageCsp } from "../../server/http/securityHeaders.ts";
import { tryServeStatic } from "../../server/staticServe.ts";

const sha = (s: string) => `'sha256-${createHash("sha256").update(s, "utf8").digest("base64")}'`;

function serve(dist: string, url: string) {
  const headers: Record<string, string> = {};
  const res = {
    statusCode: 0,
    setHeader(k: string, v: string) {
      headers[k.toLowerCase()] = v;
    },
    end() {},
  };
  const served = tryServeStatic({ method: "HEAD", url, headers: {} } as unknown as IncomingMessage, res as unknown as ServerResponse, dist);
  return { served, headers };
}

describe("page CSP", () => {
  it("hashes inline scripts only, exactly as written", () => {
    const theme = "\n  (function(){ document.documentElement.dataset.theme='sand' })();\n";
    const html = `<head><script>${theme}</script><script type="module" crossorigin src="/assets/index.js"></script><SCRIPT type="text/javascript">x=1</SCRIPT></head>`;
    expect(inlineScriptHashes(html)).toEqual([sha(theme), sha("x=1")]);
    expect(inlineScriptHashes(`<script>${theme}</script><script>${theme}</script>`)).toEqual([sha(theme)]);
    expect(inlineScriptHashes("<p>no scripts</p>")).toEqual([]);
  });

  it("allows only the board's own scripts, its API and local pictures", () => {
    const csp = pageCsp("<script>a()</script>");
    const parts = Object.fromEntries(csp.split("; ").map((d) => [d.split(" ")[0], d.split(" ").slice(1).join(" ")]));
    expect(parts["script-src"]).toBe(`'self' 'wasm-unsafe-eval' ${sha("a()")}`);
    expect(parts["script-src"]).not.toContain("unsafe-inline");
    expect(parts["script-src"]).not.toMatch(/'unsafe-eval'/);
    expect(parts["connect-src"]).toBe("'self'");
    expect(parts["img-src"]).toBe("'self' data: blob:");
    expect(parts["frame-ancestors"]).toBe("'none'");
    expect(parts["object-src"]).toBe("'none'");
    expect(parts["default-src"]).toBe("'self'");
  });

  it("is sent with the page (and SPA routes), not with other files, and follows a rebuild", () => {
    const dist = mkdtempSync(join(tmpdir(), "csp-dist-"));
    try {
      writeFileSync(join(dist, "index.html"), "<script>one()</script>");
      writeFileSync(join(dist, "app.js"), "console.log(1)");
      const page = serve(dist, "/");
      expect(page.served).toBe(true);
      expect(page.headers["content-security-policy"]).toContain(sha("one()"));
      expect(serve(dist, "/ledger").headers["content-security-policy"]).toContain(sha("one()"));
      expect(serve(dist, "/app.js").headers["content-security-policy"]).toBeUndefined();
      writeFileSync(join(dist, "index.html"), "<script>two()</script>");
      const later = new Date(Date.now() + 5000);
      utimesSync(join(dist, "index.html"), later, later);
      const again = serve(dist, "/").headers["content-security-policy"];
      expect(again).toContain(sha("two()"));
      expect(again).not.toContain(sha("one()"));
    } finally {
      rmSync(dist, { recursive: true, force: true });
    }
  });

  it("matches the real index.html theme script", async () => {
    const { readFileSync } = await import("node:fs");
    const html = readFileSync(join(process.cwd(), "index.html"), "utf8");
    expect(inlineScriptHashes(html)).toHaveLength(1);
  });
});
