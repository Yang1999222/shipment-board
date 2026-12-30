#!/usr/bin/env node
/**
 * Release smoke test — what a person on Windows does with the board, end to end.
 * Runs in CI (.github/workflows/windows.yml); on Linux / macOS
 * the same steps run the .mjs scripts instead of the .bat files.
 *
 *   1. 启动看板.bat: dependency check, page build, start, page served
 *   2. 从页面重启: POST /api/restart → the launcher starts it again (new boot id)
 *   3. 升级前自动备份: data marked as from the previous release → next start snapshots it
 *   4. 升级看板.bat --check: preflight + fetch release tags
 *   5. 回到上个版本.bat --yes --no-start: data back to before the upgrade, a copy
 *      of the current data kept, code back to the previous release — while git
 *      replaces the very .bat that is running
 *   6. the previous release starts on that data
 *
 * Uses its own data folder (temp) and port, but **switches the checkout to the
 * previous release**: CI only, or pass --force in a throwaway clone.
 */
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const isWin = process.platform === "win32";
if (!process.env.CI && !process.argv.includes("--force")) {
  console.error("这个测试会把代码切到上一个版本：只在 CI 里运行，或在临时克隆里加 --force。");
  process.exit(2);
}

const home = mkdtempSync(join(tmpdir(), "board-smoke-"));
const PORT = 43190;
const BASE = `http://127.0.0.1:${PORT}`;
const env = {
  ...process.env,
  API_PORT: String(PORT),
  PGLITE_DATA_DIR: join(home, "pglite"),
  APP_SETTINGS_PATH: join(home, "app-settings.json"),
  PROVIDER_SETTINGS_PATH: join(home, "provider-settings.json"),
  BACKUP_DIR: join(home, "backups"),
  STORAGE_LOCATION_PATH: join(home, "storage-location.json"),
  LOG_DIR: join(home, "logs"),
  DAILY_SYNC_MINUTES: "0",
  FX_REFRESH: "0",
  BACKUP_INTERVAL_HOURS: "0",
  TRACK_POLL_MINUTES: "0",
  NOTION_MIRROR_MINUTES: "0",
  TRACK_PROVIDER: "mock",
};
delete env.BOARD_SUPERVISED;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const failures = [];
const logs = [];
const children = [];

function check(name, ok, detail = "") {
  const line = `${ok ? "通过" : "失败"}  ${name}${detail ? `  — ${String(detail).slice(0, 300)}` : ""}`;
  console.log(line);
  if (!ok) failures.push(line);
  return ok;
}

function compareVersions(a, b) {
  const pa = a.split(".").map(Number);
  const pb = b.split(".").map(Number);
  for (let i = 0; i < 3; i++) if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) > (pb[i] || 0) ? 1 : -1;
  return 0;
}

function git(args) {
  const r = spawnSync("git", args, { cwd: root, encoding: "utf8", windowsHide: true });
  return (r.stdout || "").trim();
}

async function health() {
  try {
    const r = await fetch(`${BASE}/api/health`, { signal: AbortSignal.timeout(2000) });
    return r.ok ? await r.json() : null;
  } catch {
    return null;
  }
}

/** `child` 退出了就不再等：没启动成的看板，等多久也不会好。 */
async function waitFor(pred, ms, child) {
  const t = Date.now();
  while (Date.now() - t < ms && !(child && child.exitCode !== null)) {
    const h = await health();
    if (pred(h)) return h ?? true;
    await sleep(500);
  }
  return null;
}

async function api(method, path, body) {
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers: body === undefined ? {} : { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  let json = {};
  try {
    json = await res.json();
  } catch {
    /* not JSON */
  }
  return { status: res.status, json };
}

async function orderNos() {
  const r = await api("GET", "/api/orders");
  return (r.json.orders || []).map((o) => o.orderNo).sort();
}

function start(label, cmd, args) {
  const child = spawn(cmd, args, {
    cwd: root,
    env,
    stdio: ["ignore", "pipe", "pipe"],
    detached: !isWin,
    windowsHide: true,
  });
  const entry = { label, text: "" };
  logs.push(entry);
  child.stdout.on("data", (b) => (entry.text += b));
  child.stderr.on("data", (b) => (entry.text += b));
  children.push(child);
  return child;
}

async function stop(child) {
  if (child.pid && child.exitCode === null) {
    if (isWin) spawnSync("taskkill", ["/pid", String(child.pid), "/T", "/F"], { stdio: "ignore" });
    else {
      try {
        process.kill(-child.pid, "SIGTERM");
      } catch {
        /* gone */
      }
    }
  }
  await waitFor((h) => h === null, 30_000);
  await sleep(1000);
}

/** A .bat on Windows (through cmd, like a double-click), the .mjs elsewhere. */
function runScript(bat, mjs, args) {
  const r = isWin
    ? spawnSync("cmd.exe", ["/d", "/c", bat, ...args], { cwd: root, env, encoding: "utf8", windowsHide: true, timeout: 300_000 })
    : spawnSync(process.execPath, [join("scripts", mjs), ...args], { cwd: root, env, encoding: "utf8", timeout: 300_000 });
  const out = `${r.stdout || ""}${r.stderr || ""}`;
  logs.push({ label: bat, text: out });
  return { code: r.status, out };
}

const server = () => start("server", process.execPath, [join("node_modules", "tsx", "dist", "cli.mjs"), join("server", "index.ts")]);

/** 打开上个版本。v3.17.2 和更早的在 Windows 上偶尔把刚关掉的自己当成还开着（见 scripts/lib/lockOwner.mjs），再开一次就好；这次要测的版本不许这样。 */
async function openPrevious(name, previous) {
  for (let again = compareVersions(previous, "3.17.2") <= 0; ; again = false) {
    const child = server();
    const ok = Boolean(await waitFor((h) => Boolean(h?.ok), 120_000, child));
    if (ok || !again || !logs.at(-1).text.includes("data_dir_busy")) {
      check(name, ok);
      return child;
    }
    console.log(`      v${previous} 以为自己还开着，再开一次`);
  }
}

async function main() {
  const version = JSON.parse(readFileSync(join(root, "package.json"), "utf8")).version;
  const previous = git(["tag", "-l", "v*"])
    .split(/\r?\n/)
    .filter((t) => /^v\d+\.\d+\.\d+$/.test(t))
    .map((t) => t.slice(1))
    .filter((v) => compareVersions(v, version) < 0)
    .sort((a, b) => compareVersions(b, a))[0];
  console.log(`当前 v${version}，上一个正式版本 ${previous ? `v${previous}` : "（没有）"}，平台 ${process.platform}，数据 ${home}`);
  if (!check("找到上一个正式版本标签（checkout 需要 fetch-depth: 0）", Boolean(previous))) return;

  // 1–2. The launcher, as a double-click would start it.
  const launcher = isWin
    ? start("启动看板.bat", "cmd.exe", ["/d", "/c", "启动看板.bat", "--no-open"])
    : start("launch.mjs", process.execPath, [join("scripts", "launch.mjs"), "--no-open"]);
  const h1 = await waitFor((h) => Boolean(h?.ok), 300_000, launcher);
  if (!check("启动看板：依赖检查、构建页面、启动", Boolean(h1))) return;
  check("服务端已打包，下次直接用", existsSync(join(root, "dist-ssr", "server.json")));
  const pageRes = await fetch(`${BASE}/`).catch(() => null);
  const page = pageRes ? await pageRes.text() : "";
  check("页面由看板自己提供", page.includes('id="root"'));
  const frame = pageRes?.headers.get("x-frame-options");
  const csp = pageRes?.headers.get("content-security-policy") || "";
  check("页面禁止被别的网站嵌入", frame === "DENY" && csp.includes("frame-ancestors 'none'"), `${frame} · ${csp}`);
  const about = await api("GET", "/api/settings/about");
  check("关于：版本号", about.json.app?.version === version, about.json.app?.version);
  const created = await api("POST", "/api/orders", { platform: "淘宝", orderNo: "OLD-1", currency: "CNY", amount: "1" });
  check("录入订单", created.status === 201 || created.status === 200, created.status);
  const restart = await api("POST", "/api/restart", {});
  check("从页面重启：被接受", restart.status === 200, JSON.stringify(restart.json));
  const h2 = await waitFor((h) => Boolean(h?.boot && h.boot !== h1.boot), 90_000);
  check("从页面重启：启动器把看板重新启动", Boolean(h2));
  check("重启后订单还在", JSON.stringify(await orderNos()) === '["OLD-1"]');
  await stop(launcher);

  // 3. Data last used by the previous release → the next start backs it up first.
  writeFileSync(join(home, "data-version.json"), JSON.stringify({ version: previous, updatedAt: "2026-01-01T00:00:00Z", history: [] }));
  const s2 = server();
  check("新版本第一次启动", Boolean(await waitFor((h) => Boolean(h?.ok), 120_000, s2)));
  const safety = () => {
    try {
      return readdirSync(join(home, "backups", "safety"));
    } catch {
      return [];
    }
  };
  const upgradeSnap = safety().find((n) => n.startsWith(`pglite-upgrade-${previous}-to-${version}-`));
  check("升级前自动备份", Boolean(upgradeSnap), upgradeSnap || safety().join(", "));
  await api("POST", "/api/orders", { platform: "淘宝", orderNo: "NEW-2", currency: "CNY", amount: "2" });
  check("升级后又录了一单", JSON.stringify(await orderNos()) === '["NEW-2","OLD-1"]');
  await stop(s2);

  // 4. 升级看板 --check (preflight: board closed, no edited files, release / main).
  let up = runScript("升级看板.bat", "upgrade.mjs", ["--check"]);
  for (let i = 0; i < 3 && up.out.includes("连不上 GitHub"); i++) {
    console.log("      连不上 GitHub，过几秒再试");
    await sleep(5000);
    up = runScript("升级看板.bat", "upgrade.mjs", ["--check"]);
  }
  check("升级看板 --check", up.code === 0 && /已经是最新版本|有新版本/.test(up.out), up.out.trim().split(/\r?\n/).pop());

  // 5a. 只退代码: the previous release opens the upgraded data, nothing entered is lost. Then back to this version.
  const head = git(["rev-parse", "HEAD"]);
  const co = runScript("回到上个版本.bat", "rollback.mjs", ["--code-only", "--yes", "--no-start"]);
  check("只退代码：成功，数据没动", co.code === 0 && co.out.includes(`已回到 v${previous}。数据没动。`), co.out.trim().split(/\r?\n/).slice(-2).join(" / "));
  check("只退代码：没有另存或恢复数据", !safety().some((n) => n.startsWith("pglite-before-rollback-")));
  const sOld = await openPrevious("只退代码：上个版本能打开升级后的数据", previous);
  check("只退代码：升级后录的还在", JSON.stringify(await orderNos()) === '["NEW-2","OLD-1"]');
  await stop(sOld);
  git(["checkout", "--quiet", head]);
  check("回到这次要测的版本", git(["rev-parse", "HEAD"]) === head);

  // 5. 回到上个版本 — git replaces / deletes the .bat while it runs.
  const rb = runScript("回到上个版本.bat", "rollback.mjs", ["--yes", "--no-start"]);
  check("回到上个版本：成功", rb.code === 0 && rb.out.includes(`已回到 v${previous}`), rb.out.trim().split(/\r?\n/).slice(-2).join(" / "));
  const noise = /batch file cannot be found|找不到批处理文件|系统找不到|is not recognized|不是内部或外部命令/i;
  check("运行中的 .bat 被替换也不报错", ![up, co, rb].some((r) => noise.test(r.out)));
  check("代码回到上个版本", git(["describe", "--tags", "--exact-match"]) === `v${previous}`, git(["describe", "--tags"]));
  check("回退前的数据另存了一份", safety().some((n) => n.startsWith("pglite-before-rollback-")));
  const dv = JSON.parse(readFileSync(join(home, "data-version.json"), "utf8"));
  check("版本记录改成上个版本", dv.version === previous, dv.version);

  // 6. The previous release runs on the restored data.
  const s3 = await openPrevious("上个版本能启动", previous);
  check("数据回到升级前", JSON.stringify(await orderNos()) === '["OLD-1"]');
  await stop(s3);
}

try {
  await main();
} catch (err) {
  check("测试脚本出错", false, err instanceof Error ? err.stack : String(err));
}
// 中途停下的，自己开的看板也要关掉
for (const child of children) if (child.exitCode === null && child.signalCode === null) await stop(child);
if (failures.length) {
  for (const l of logs) console.log(`\n----- ${l.label} -----\n${l.text.slice(-4000)}`);
}
rmSync(home, { recursive: true, force: true, maxRetries: 3 });
// 没过的最后再列一遍：上面的记录很长，只看结尾也要知道是哪一项
console.log(failures.length ? `\n${failures.join("\n")}\n发布冒烟测试失败` : "\n发布冒烟测试全部通过");
process.exit(failures.length ? 1 : 0);
