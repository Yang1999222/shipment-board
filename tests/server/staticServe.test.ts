import { describe, expect, it } from "vitest";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  resolveDistFile,
  shouldServeDist,
} from "../../server/staticServe.ts";
import { authorizeBoardRequest } from "../../server/auth.ts";
import type { IncomingMessage } from "node:http";

describe("G5 static serve helpers", () => {
  it("shouldServeDist respects SERVE_DIST and NODE_ENV", () => {
    const prevServe = process.env.SERVE_DIST;
    const prevNode = process.env.NODE_ENV;
    try {
      delete process.env.SERVE_DIST;
      process.env.NODE_ENV = "production";
      expect(shouldServeDist()).toBe(true);
      process.env.SERVE_DIST = "0";
      expect(shouldServeDist()).toBe(false);
      process.env.SERVE_DIST = "1";
      process.env.NODE_ENV = "development";
      expect(shouldServeDist()).toBe(true);
    } finally {
      if (prevServe === undefined) delete process.env.SERVE_DIST;
      else process.env.SERVE_DIST = prevServe;
      if (prevNode === undefined) delete process.env.NODE_ENV;
      else process.env.NODE_ENV = prevNode;
    }
  });

  it("resolveDistFile blocks path escape and maps SPA routes", () => {
    const dir = mkdtempSync(join(tmpdir(), "wuliu-dist-"));
    try {
      mkdirSync(join(dir, "assets"), { recursive: true });
      writeFileSync(join(dir, "index.html"), "<html></html>");
      writeFileSync(join(dir, "assets", "app.js"), "console.log(1)");

      expect(resolveDistFile(dir, "/")?.file).toMatch(/index\.html$/);
      expect(resolveDistFile(dir, "/board")?.file).toMatch(/index\.html$/);
      expect(resolveDistFile(dir, "/assets/app.js")?.file).toMatch(/app\.js$/);
      expect(resolveDistFile(dir, "/assets/missing.js")).toBeNull();
      expect(resolveDistFile(dir, "/../etc/passwd")).toBeNull();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("auth allows static paths without board token", () => {
    const prev = process.env.BOARD_API_TOKEN;
    process.env.BOARD_API_TOKEN = "secret-token";
    try {
      const req = {
        headers: {},
        socket: { remoteAddress: "10.0.0.1" },
      } as unknown as IncomingMessage;
      expect(authorizeBoardRequest(req, "/").ok).toBe(true);
      expect(authorizeBoardRequest(req, "/assets/app.js").ok).toBe(true);
      expect(authorizeBoardRequest(req, "/api/orders").ok).toBe(false);
    } finally {
      if (prev === undefined) delete process.env.BOARD_API_TOKEN;
      else process.env.BOARD_API_TOKEN = prev;
    }
  });
});
