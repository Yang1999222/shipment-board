/**
 * Start the real API for a live-HTTP test, and stop all of it afterwards.
 *
 * Runs tsx's CLI with this node directly (not `npx tsx`): killing `npx` left
 * the actual server running in the background. On Linux / macOS the server
 * gets its own process group and the whole group is stopped; on Windows
 * `taskkill /T` stops the tree.
 *
 * Everything the server writes goes into a temporary home (database, settings,
 * logs, backups), never into the project folder, and background jobs are off
 * unless the test turns them on.
 */
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");

export type TestServer = {
  base: string;
  /** Temporary home: pglite/, app-settings.json, provider-settings.json, logs/, backups/. */
  home: string;
  child: ChildProcess;
  /** stdout + stderr so far. */
  output: () => string;
  stop: () => Promise<void>;
};

/**
 * Environment for a test server whose files all live in `home`, with background
 * jobs and network fetches off. `extra` adds or overrides; `undefined` removes.
 */
export function testServerEnv(home: string, port: number, extra: Record<string, string | undefined> = {}): NodeJS.ProcessEnv {
  const env: Record<string, string | undefined> = {
    ...process.env,
    API_HOST: "127.0.0.1",
    API_PORT: String(port),
    PGLITE_DATA_DIR: join(home, "pglite"),
    APP_SETTINGS_PATH: join(home, "app-settings.json"),
    PROVIDER_SETTINGS_PATH: join(home, "provider-settings.json"),
    STORAGE_LOCATION_PATH: join(home, "storage-location.json"),
    BACKUP_DIR: join(home, "backups"),
    LOG_DIR: join(home, "logs"),
    BOARD_API_TOKEN: "",
    SERVE_DIST: "0",
    TRACK_POLL_MINUTES: "0",
    NOTION_MIRROR_MINUTES: "0",
    DAILY_SYNC_MINUTES: "0",
    BACKUP_INTERVAL_HOURS: "0",
    FX_REFRESH: "0",
    ...extra,
  };
  for (const [k, v] of Object.entries(env)) if (v === undefined) delete env[k];
  return env as NodeJS.ProcessEnv;
}

/**
 * Start `server/index.ts` with tsx's CLI under this node, in its own process
 * group (Linux / macOS), so {@link stopProcessTree} can stop all of it.
 */
export function spawnTestServer(env: NodeJS.ProcessEnv): ChildProcess {
  return spawn(process.execPath, [join(projectRoot, "node_modules/tsx/dist/cli.mjs"), "server/index.ts"], {
    cwd: projectRoot,
    env,
    stdio: ["ignore", "pipe", "pipe"],
    detached: process.platform !== "win32",
  });
}

/** Stop a spawned server and everything under it: SIGTERM, then SIGKILL after 5 s. */
export async function stopProcessTree(child: ChildProcess | null | undefined): Promise<void> {
  if (!child?.pid || child.exitCode !== null || child.signalCode !== null) return;
  const exited = new Promise((r) => child.once("exit", r));
  try {
    if (process.platform === "win32") spawnSync("taskkill", ["/pid", String(child.pid), "/T", "/F"], { stdio: "ignore" });
    else process.kill(-child.pid, "SIGTERM");
  } catch {
    /* already gone */
  }
  const done = await Promise.race([exited.then(() => true), new Promise((r) => setTimeout(() => r(false), 5_000))]);
  if (!done && process.platform !== "win32") {
    try {
      process.kill(-child.pid, "SIGKILL");
    } catch {
      /* gone */
    }
  }
}

let tried = 0;
/**
 * A port nobody uses. Not one the system hands out: a board that restarts leaves its port free for a few
 * seconds, and any outgoing connection could be given it meanwhile (Linux from 32768, Windows from 49152).
 * Test files run side by side, so each process starts looking from its own place.
 */
export async function freePort(): Promise<number> {
  for (;;) {
    const port = 20_000 + ((process.pid * 7 + tried++) % 12_000);
    const probe = createServer();
    const free = await new Promise<boolean>((ok) => probe.once("error", () => ok(false)).listen(port, "127.0.0.1", () => ok(true)));
    if (!free) continue;
    await new Promise((ok) => probe.close(ok));
    return port;
  }
}

export async function startTestServer(opts: {
  /** Prefix of the temporary home folder. */
  name: string;
  /** Extra / overriding variables; `undefined` removes one. */
  env?: Record<string, string | undefined>;
  timeoutMs?: number;
  /** Runs before the server starts, e.g. to put files in the home. */
  prepare?: (home: string) => void;
  /** Called with the first OK /api/health body. */
  onHealth?: (body: Record<string, unknown>) => void;
}): Promise<TestServer> {
  const home = mkdtempSync(join(tmpdir(), `wuliu-${opts.name}-`));
  const port = await freePort();
  const base = `http://127.0.0.1:${port}`;
  const env = testServerEnv(home, port, opts.env);
  opts.prepare?.(home);

  const child = spawnTestServer(env);
  let out = "";
  child.stdout!.on("data", (b) => (out += b));
  child.stderr!.on("data", (b) => (out += b));

  let stopped = false;
  const stop = async () => {
    if (stopped) return;
    stopped = true;
    await stopProcessTree(child);
    rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  };

  const server: TestServer = { base, home, child, output: () => out, stop };
  const start = Date.now();
  let last = "";
  while (Date.now() - start < (opts.timeoutMs ?? 55_000)) {
    if (child.exitCode !== null) break;
    try {
      const res = await fetch(`${base}/api/health`, { signal: AbortSignal.timeout(2_000) });
      if (res.ok) {
        opts.onHealth?.((await res.json()) as Record<string, unknown>);
        return server;
      }
      last = `HTTP ${res.status}`;
    } catch (err) {
      last = err instanceof Error ? err.message : String(err);
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  await stop();
  throw new Error(`test server did not start (${last})\n${out.slice(-2000)}`);
}
