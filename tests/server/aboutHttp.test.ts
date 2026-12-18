/**
 * Live HTTP: 关于与诊断, the log file, page crash reports, and a clear
 * message when the port is already taken.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { projectRoot, spawnTestServer, startTestServer, stopProcessTree, testServerEnv, type TestServer } from "./helpers/testServer.ts";

const VERSION = JSON.parse(readFileSync(join(projectRoot, "package.json"), "utf8")).version as string;

function logText(dir: string): string {
  const logs = join(dir, "logs");
  return readdirSync(logs)
    .filter((n) => n.endsWith(".log"))
    .map((n) => readFileSync(join(logs, n), "utf8"))
    .join("");
}

describe("关于与诊断 / 日志 over HTTP", () => {
  let server: TestServer;
  let dir = "";
  let base = "";
  let port = 0;

  beforeAll(async () => {
    server = await startTestServer({ name: "about-http", portBase: 43600, env: { TRACK_PROVIDER: "mock" } });
    dir = server.home;
    base = server.base;
    port = Number(new URL(base).port);
  }, 90_000);

  afterAll(async () => {
    await server?.stop();
  });

  it("reports version, counts and where things are", async () => {
    const res = await fetch(`${base}/api/settings/about`);
    expect(res.status).toBe(200);
    const j = (await res.json()) as Record<string, any>;
    expect(j.app.version).toBe(VERSION);
    expect(j.data).toMatchObject({ orders: 0, packages: 0, database: join(dir, "pglite") });
    expect(j.data.databaseBytes).toBeGreaterThan(0);
    expect(j.logs.dir).toBe(join(dir, "logs"));
    expect(j.logs.keepDays).toBe(14);
    expect(j.backups).toMatchObject({ count: 0, latest: null });
    expect(j.runtime.node).toBe(process.version);
  });

  it("cannot restart from the page without the launcher", async () => {
    const r = await fetch(`${base}/api/restart`, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
    expect(r.status).toBe(409);
    const s = (await (await fetch(`${base}/api/settings`)).json()) as { canRestart: boolean };
    expect(s.canRestart).toBe(false);
  });

  it("writes the startup line to the log file", () => {
    expect(logText(dir)).toMatch(new RegExp(`\\[INFO\\] 物流订单看板 v${VERSION.replace(/\./g, "\\.")}`));
    expect(logText(dir)).toContain("API server listening on");
  });

  it("logs page crash reports, masked and trimmed; rejects junk and other sites", async () => {
    const ok = await fetch(`${base}/api/client-error`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ message: "Cannot read x of undefined token=abc999", stack: "at A\nat B", page: "bill", version: VERSION }),
    });
    expect(ok.status).toBe(200);
    const text = logText(dir);
    expect(text).toContain("[ERROR] [页面错误] （bill）Cannot read x of undefined token=***");
    expect(text).not.toContain("abc999");
    expect(text).toContain("    at B");

    const bad = await fetch(`${base}/api/client-error`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ stack: "no message" }),
    });
    expect(bad.status).toBe(400);

    const cross = await fetch(`${base}/api/client-error`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: "https://evil.example" },
      body: JSON.stringify({ message: "spam" }),
    });
    expect(cross.status).toBe(403);
  });

  it("a second board on the same port exits with a clear message", async () => {
    const other = mkdtempSync(join(tmpdir(), "wuliu-about-http2-"));
    try {
      const second = spawnTestServer(testServerEnv(other, port, { TRACK_PROVIDER: "mock" }));
      let out = "";
      second.stdout!.on("data", (b) => (out += b));
      second.stderr!.on("data", (b) => (out += b));
      const code = await Promise.race([
        new Promise<number | null>((r) => second.once("exit", (c) => r(c))),
        new Promise<number | null>((r) => setTimeout(() => r(-999), 60_000)),
      ]);
      if (code === -999) await stopProcessTree(second);
      expect(code).toBe(1);
      expect(out).toContain(`端口 ${port} 已被占用`);
    } finally {
      rmSync(other, { recursive: true, force: true });
    }
  }, 90_000);
});
