/**
 * v2.62.0 后台运行 + 关闭看板: the desktop shortcut runs the board hidden
 * (scripts/launch.mjs --background), and the page can stop it.
 */
import { afterAll, describe, expect, it } from "vitest";
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { freePort, projectRoot, spawnTestServer, startTestServer, stopProcessTree, testServerEnv } from "./helpers/testServer.ts";

async function healthy(base: string): Promise<boolean> {
  try {
    return (await fetch(`${base}/api/health`, { signal: AbortSignal.timeout(2000) })).ok;
  } catch {
    return false;
  }
}

async function until(check: () => Promise<boolean> | boolean, ms: number): Promise<boolean> {
  const t = Date.now();
  while (Date.now() - t < ms) {
    if (await check()) return true;
    await new Promise((r) => setTimeout(r, 250));
  }
  return false;
}

const post = (base: string, path: string) =>
  fetch(`${base}${path}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });

describe("关闭看板 over HTTP", () => {
  it("is refused when nobody started it through the launcher", async () => {
    const server = await startTestServer({ name: "stop-plain", env: { TRACK_PROVIDER: "mock" } });
    try {
      const r = await post(server.base, "/api/shutdown");
      expect(r.status).toBe(409);
      expect(((await r.json()) as { code: string }).code).toBe("no_supervisor");
      const about = (await (await fetch(`${server.base}/api/settings/about`)).json()) as { runtime: Record<string, unknown> };
      expect(about.runtime).toMatchObject({ supervised: false, background: false });
      expect(await healthy(server.base)).toBe(true);
    } finally {
      await server.stop();
    }
  }, 90_000);

  it("stops a supervised board with exit code 0", async () => {
    const home = mkdtempSync(join(tmpdir(), "wuliu-stop-sup-"));
    const port = await freePort();
    const base = `http://127.0.0.1:${port}`;
    const child = spawnTestServer(testServerEnv(home, port, { BOARD_SUPERVISED: "1", BOARD_BACKGROUND: "1", TRACK_PROVIDER: "mock" }));
    const exited = new Promise<number | null>((r) => child.once("exit", (code) => r(code)));
    try {
      expect(await until(() => healthy(base), 60_000)).toBe(true);
      const about = (await (await fetch(`${base}/api/settings/about`)).json()) as { runtime: Record<string, unknown> };
      expect(about.runtime).toMatchObject({ supervised: true, background: true });
      const r = await post(base, "/api/shutdown");
      expect(r.status).toBe(200);
      expect(await r.json()).toMatchObject({ ok: true, stopping: true });
      expect(await Promise.race([exited, new Promise((r2) => setTimeout(() => r2("timeout"), 15_000))])).toBe(0);
    } finally {
      await stopProcessTree(child);
      rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    }
  }, 90_000);
});

const launcherPort = await freePort();
describe("launch.mjs --background", () => {
  const home = mkdtempSync(join(tmpdir(), "wuliu-bg-"));
  const port = launcherPort;
  const base = `http://127.0.0.1:${port}`;
  const log = join(home, "launcher.log");

  afterAll(async () => {
    // The hidden board is detached: if a check failed before 关闭看板, stop it here.
    if (await healthy(base)) await post(base, "/api/shutdown").catch(() => {});
    await until(async () => !(await healthy(base)), 15_000);
    rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  });

  it("returns once the hidden board answers; the page can then close it", async () => {
    // A "built" page newer than every source, so the launcher does not run vite build.
    const dist = join(home, "dist");
    mkdirSync(dist, { recursive: true });
    writeFileSync(join(dist, "index.html"), "<!doctype html><title>t</title>");
    const future = new Date(Date.now() + 86_400_000);
    utimesSync(join(dist, "index.html"), future, future);

    const env = testServerEnv(home, port, { TRACK_PROVIDER: "mock", DIST_DIR: dist, BOARD_LAUNCHER_LOG: log });
    const launcher = spawn(process.execPath, [join(projectRoot, "scripts", "launch.mjs"), "--background", "--no-open"], {
      cwd: projectRoot,
      env,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let out = "";
    launcher.stdout!.on("data", (b) => (out += b));
    launcher.stderr!.on("data", (b) => (out += b));
    const code = await new Promise<number | null>((r) => launcher.once("exit", (c) => r(c)));
    expect(code, out).toBe(0);
    expect(out).toContain("看板已在后台运行");
    // 用的是上面那份页面，没有另打一份盖掉代码文件夹里的 dist
    expect(out).not.toContain("正在准备页面");

    // The launcher is gone; the board keeps running.
    expect(await healthy(base)).toBe(true);
    const about = (await (await fetch(`${base}/api/settings/about`)).json()) as { runtime: Record<string, unknown> };
    expect(about.runtime).toMatchObject({ supervised: true, background: true });

    expect((await post(base, "/api/shutdown")).status).toBe(200);
    expect(await until(async () => !(await healthy(base)), 15_000)).toBe(true);
    const text = readFileSync(log, "utf8");
    expect(text).toContain("后台启动");
    expect(text).toContain("看板已启动");
  }, 120_000);
});
