#!/usr/bin/env node
/**
 * G5 process-level restart drill: start API on ephemeral port + data dir,
 * hit /api/health, SIGTERM, restart, health again. Does not require Vite.
 */
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const dataDir = mkdtempSync(join(tmpdir(), "wuliu-restart-"));
const port = 43190 + Math.floor(Math.random() * 40);
const host = "127.0.0.1";
const base = `http://${host}:${port}`;

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

function startServer() {
  return spawn("npx", ["tsx", "server/index.ts"], {
    cwd: root,
    env: {
      ...process.env,
      API_HOST: host,
      API_PORT: String(port),
      PGLITE_DATA_DIR: dataDir,
      SERVE_DIST: "0",
      TRACK_POLL_MINUTES: "0",
      NOTION_MIRROR_MINUTES: "0",
    },
    stdio: ["ignore", "pipe", "pipe"],
    shell: process.platform === "win32",
  });
}

async function waitHealth(timeoutMs = 20_000) {
  const start = Date.now();
  let lastErr = "";
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(`${base}/api/health`);
      if (res.ok) {
        const body = await res.json();
        if (body?.ok) return body;
      }
      lastErr = `HTTP ${res.status}`;
    } catch (err) {
      lastErr = err instanceof Error ? err.message : String(err);
    }
    await sleep(250);
  }
  throw new Error(`health timeout: ${lastErr}`);
}

async function stopServer(child) {
  if (!child.pid) return;
  child.kill("SIGTERM");
  await Promise.race([
    new Promise((r) => child.once("exit", r)),
    sleep(8_000).then(() => {
      try {
        child.kill("SIGKILL");
      } catch {
        /* ignore */
      }
    }),
  ]);
}

async function main() {
  console.log(`[restart-drill] dataDir=${dataDir} port=${port}`);
  let child = startServer();
  child.stderr?.on("data", (buf) => {
    const s = String(buf);
    if (/error|Error|EADDRINUSE/i.test(s)) process.stderr.write(s);
  });

  try {
    const first = await waitHealth();
    console.log("[restart-drill] first boot ok", first.status || first.ok);

    await stopServer(child);
    console.log("[restart-drill] stopped (SIGTERM)");

    child = startServer();
    const second = await waitHealth();
    console.log("[restart-drill] second boot ok", second.status || second.ok);

    // Create an order via API to prove write path after restart
    const create = await fetch(`${base}/api/orders`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        platform: "Amazon.co.jp",
        orderNo: "250-G5-RESTART-1",
        notes: "restart drill",
      }),
    });
    const created = await create.json();
    if (!create.ok || created.conflict) {
      throw new Error(`create order failed: ${JSON.stringify(created)}`);
    }
    console.log("[restart-drill] post-restart write ok", created.order?.id);

    await stopServer(child);
    writeFileSync(
      join(dataDir, "restart-drill-ok.json"),
      JSON.stringify(
        {
          ok: true,
          at: new Date().toISOString(),
          port,
          orderId: created.order?.id,
        },
        null,
        2,
      ),
    );
    console.log("[restart-drill] PASS");
    process.exitCode = 0;
  } catch (err) {
    console.error("[restart-drill] FAIL", err);
    try {
      await stopServer(child);
    } catch {
      /* ignore */
    }
    process.exitCode = 1;
  } finally {
    try {
      rmSync(dataDir, { recursive: true, force: true });
      rmSync(`${dataDir}.lock.json`, { force: true });
      rmSync(`${dataDir}.write-freeze.json`, { force: true });
    } catch {
      /* ignore */
    }
    process.exit(process.exitCode ?? 0);
  }
}

main();
