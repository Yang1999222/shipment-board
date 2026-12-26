#!/usr/bin/env node
/**
 * 一键启动 (双击「启动看板.bat」runs this):
 *   1. Board already running → just open the browser.
 *   2. Dependencies missing or installed for another system → npm install.
 *   3. Page not built, or the source changed since → build it. Same for the
 *      server: v3.9.1 bundled into one file (scripts/lib/serverBundle.mjs), so
 *      the first start of the day does not read a thousand small files.
 *      Both up to date → step 2 is skipped too.
 *   4. Start the server (board + API in one process) and open the browser.
 * Closing the window stops the board.
 *
 *   node scripts/launch.mjs              start + open browser
 *   node scripts/launch.mjs --no-open    start, do not open a browser
 *   node scripts/launch.mjs --background v2.62.0 (the desktop shortcut): check
 *                                        and build in this window, then run the
 *                                        board in a hidden process and return;
 *                                        output goes to data/launcher.log, and
 *                                        设置 → 关于与诊断 →「关闭看板」 stops it
 *   node scripts/launch.mjs --shortcut   put a 「物流看板」 shortcut on the desktop (Windows)
 */
import { spawn, spawnSync } from "node:child_process";
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, readdirSync, renameSync, statSync, writeSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { accessWarnings } from "./lib/startProdAuth.mjs";
import { buildServerBundle, bundleFiles, serverBundleReady } from "./lib/serverBundle.mjs";
import { staleDependencies } from "./lib/staleDeps.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const args = new Set(process.argv.slice(2));
const isWin = process.platform === "win32";
/** Set for the hidden process started by --background (inherited by an upgrade's relaunch). */
const inBackground = process.env.BOARD_BACKGROUND === "1";
/** What the hidden board and its launcher print; replaced past LAUNCHER_LOG_MAX. */
const LAUNCHER_LOG = process.env.BOARD_LAUNCHER_LOG || join(root, "data", "launcher.log");
const LAUNCHER_LOG_MAX = 2 * 1024 * 1024;
/** Same as server/lifecycle.ts. */
const RESTART_EXIT_CODE = 75;
/** Same as server/lifecycle.ts: the page switched the code to a new version. */
const UPGRADE_EXIT_CODE = 76;
/** 多久看一次「能打开了没有」。 */
const POLL_MS = 150;

function say(text) {
  console.log(`[看板] ${text}`);
}

function fail(text) {
  console.error(`[看板] ${text}`);
  process.exit(1);
}

/** .env values the launcher needs (port, token); the server loads .env itself. */
async function loadDotEnv() {
  const path = join(root, ".env");
  if (!existsSync(path)) return;
  try {
    const { config } = await import("dotenv");
    config({ path, quiet: true });
  } catch {
    /* dotenv not installed yet: defaults apply */
  }
}

function boardUrl() {
  const port = Number(process.env.API_PORT || 43125);
  return `http://127.0.0.1:${port}/`;
}

async function isRunning(url) {
  try {
    const res = await fetch(`${url}api/health`, { signal: AbortSignal.timeout(1500) });
    return res.ok;
  } catch {
    return false;
  }
}

function openBrowser(url) {
  if (args.has("--no-open")) return;
  const cmd = isWin ? "cmd" : process.platform === "darwin" ? "open" : "xdg-open";
  const cmdArgs = isWin ? ["/c", "start", '""', url] : [url];
  try {
    spawn(cmd, cmdArgs, { stdio: "ignore", detached: true, windowsHide: true, windowsVerbatimArguments: isWin }).unref();
  } catch {
    say(`请在浏览器里打开 ${url}`);
  }
}

/**
 * npm is npm.cmd on Windows and needs a shell. Nothing else may go through one:
 * the shell gets the command line unquoted, so node in C:\Program Files\nodejs
 * (or a project folder with a space) would break.
 */
function run(cmd, cmdArgs, env = {}) {
  // windowsHide: a hidden board (no console of its own) must not pop up a new window.
  const r = spawnSync(cmd, cmdArgs, { cwd: root, stdio: "inherit", windowsHide: true, shell: isWin && cmd === "npm", env: { ...process.env, ...env } });
  return r.status === 0;
}

/**
 * Native parts (esbuild, rolldown) are installed per system: a node_modules
 * copied from another computer has the files but cannot run them.
 */
function dependenciesWork() {
  if (!existsSync(join(root, "node_modules"))) return false;
  // A dependency added since the last install (e.g. after git pull) is missing.
  try {
    const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
    const names = Object.keys({ ...pkg.dependencies, ...pkg.devDependencies });
    if (names.some((n) => !existsSync(join(root, "node_modules", n, "package.json")))) return false;
    // v2.66.5 A dependency whose version changed (e.g. a security update after
    // 升级看板) is present but old: compare with package-lock.json.
    if (staleDependencies(root, names).length) return false;
  } catch {
    return false;
  }
  const probe = [
    "import { createRequire } from 'node:module';",
    "const req = createRequire(process.cwd() + '/');",
    "req('esbuild').transformSync('let a = 1');",
    "await import('rolldown');",
    "req.resolve('tsx/cli');",
  ].join("\n");
  const r = spawnSync(process.execPath, ["--input-type=module", "-e", probe], { cwd: root, stdio: "ignore" });
  return r.status === 0;
}

/** Newest modification time under the given paths (files or folders). */
function newestMtime(paths) {
  let newest = 0;
  const walk = (p) => {
    if (!existsSync(p)) return;
    const st = statSync(p);
    if (st.isDirectory()) {
      for (const name of readdirSync(p)) walk(join(p, name));
    } else if (st.mtimeMs > newest) {
      newest = st.mtimeMs;
    }
  };
  for (const p of paths) walk(join(root, p));
  return newest;
}

function needsBuild() {
  // DIST_DIR 可以是绝对路径，和服务端（server/staticServe.ts）一样认
  const built = resolve(root, process.env.DIST_DIR || "dist", "index.html");
  if (!existsSync(built)) return true;
  const sources = newestMtime(["src", "shared", "public", "index.html", "vite.config.ts", "package.json"]);
  return sources > statSync(built).mtimeMs;
}

function createShortcut() {
  if (!isWin) fail("桌面快捷方式目前只支持 Windows。");
  const target = join(root, "启动看板.bat");
  if (!existsSync(target)) fail(`找不到 ${target}`);
  // Paths travel in environment variables so no quoting can break the script.
  const ps = [
    "$d = [Environment]::GetFolderPath('Desktop')",
    "$s = (New-Object -ComObject WScript.Shell).CreateShortcut((Join-Path $d '物流看板.lnk'))",
    "$s.TargetPath = $env:BOARD_LAUNCH_TARGET",
    // v2.62.0: the window only shows the checks, then closes; the board runs in the background.
    "$s.Arguments = '--background'",
    "$s.WorkingDirectory = $env:BOARD_LAUNCH_DIR",
    "$s.IconLocation = \"$env:SystemRoot\\System32\\shell32.dll,13\"",
    "$s.Description = '打开物流看板'",
    "$s.Save()",
  ].join("; ");
  const r = spawnSync("powershell", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-Command", ps], {
    stdio: "inherit",
    env: { ...process.env, BOARD_LAUNCH_TARGET: target, BOARD_LAUNCH_DIR: root },
  });
  if (r.status !== 0) fail("创建快捷方式失败。可以手动右键「启动看板.bat」→ 发送到 → 桌面快捷方式。");
  say("已在桌面创建「物流看板」快捷方式，以后双击它就能打开看板。");
  say("看板会在后台运行，黑色窗口几秒后自己关掉；要关闭看板，去 设置 → 关于与诊断 →「关闭看板」。");
}

async function main() {
  if (args.has("--shortcut")) {
    createShortcut();
    return;
  }

  const [major] = process.versions.node.split(".").map(Number);
  if (major < 20) fail(`Node.js 版本太旧（${process.versions.node}），请到 https://nodejs.org 安装 LTS 版本。`);

  await loadDotEnv();
  const url = boardUrl();

  if (await isRunning(url)) {
    say(`看板已经在运行，直接打开 ${url}`);
    openBrowser(url);
    return;
  }

  // 页面和服务端都是现成的：不用再试跑打包工具、逐个核对依赖（机械硬盘上要好几秒）。
  const buildPage = needsBuild();
  const bundled = serverBundleReady(root);
  if ((buildPage || !bundled) && !dependenciesWork()) {
    say("第一次在这台电脑上运行，正在安装依赖（几分钟，只需一次）…");
    if (!run("npm", ["install", "--no-audit", "--no-fund"])) fail("安装依赖失败，请检查网络后再试。");
    restoreLockfile();
    if (!dependenciesWork()) fail("依赖装好了但还是不能运行。请把上面的报错发给开发者。");
  }

  for (const warning of accessWarnings(process.env)) say(warning);

  if (buildPage) {
    say("正在准备页面（代码有更新时才需要，约 1 分钟）…");
    const vite = join(root, "node_modules", "vite", "bin", "vite.js");
    // 外面设了 NODE_ENV（跑测试时是 test）也打正式版：开发版大一倍、慢不少
    if (!run(process.execPath, [vite, "build"], { NODE_ENV: "production" })) fail("页面构建失败，请把上面的报错发给开发者。");
  }

  if (!bundled) {
    try {
      const r = await buildServerBundle(root);
      say(`服务端已打包（${(r.ms / 1000).toFixed(1)} 秒），以后打开更快。`);
    } catch (err) {
      say(`服务端没打包成，这次用原来的方式启动，会慢一些：${err instanceof Error ? err.message.split("\n")[0] : err}`);
    }
  }

  if (args.has("--background") && !inBackground) {
    await startInBackground(url);
    return;
  }

  say("正在启动…");
  const tsx = join(root, "node_modules", "tsx", "dist", "cli.mjs");
  // BOARD_SUPERVISED: the page may ask for a restart (恢复备份, 数据存放位置);
  // the server then exits with RESTART_EXIT_CODE and is started again here.
  const startServer = () =>
    spawn(process.execPath, serverBundleReady(root) ? [bundleFiles(root).js] : [tsx, "server/index.ts"], {
      cwd: root,
      stdio: "inherit",
      windowsHide: true,
      env: { ...process.env, NODE_ENV: process.env.NODE_ENV || "production", SERVE_DIST: "1", BOARD_SUPERVISED: "1" },
    });
  let server = startServer();
  const restarts = [];
  const onExit = (code) => {
    if (code === UPGRADE_EXIT_CODE) {
      // The code on disk is the new version now: run ITS launcher, which
      // installs new dependencies, rebuilds the page and starts the server.
      say("代码已更新到新版本，正在安装依赖、准备页面并重新启动（可能要几分钟）…");
      const next = spawn(process.execPath, [join(root, "scripts", "launch.mjs"), "--no-open"], {
        cwd: root,
        stdio: "inherit",
        windowsHide: true,
      });
      next.on("exit", (c) => process.exit(c ?? 0));
      process.removeListener("SIGINT", stop);
      process.removeListener("SIGTERM", stop);
      process.on("SIGINT", () => next.kill("SIGINT"));
      process.on("SIGTERM", () => next.kill("SIGTERM"));
      return;
    }
    if (code === RESTART_EXIT_CODE) {
      const now = Date.now();
      restarts.push(now);
      while (restarts.length && now - restarts[0] > 60_000) restarts.shift();
      if (restarts.length <= 5) {
        say("正在重启看板…");
        server = startServer();
        server.on("exit", onExit);
        return;
      }
      say(inBackground ? "一分钟内重启太多次，先停下。请双击「物流看板」重新打开。" : "一分钟内重启太多次，先停下。请关掉这个窗口再重新打开。");
    }
    process.exit(code ?? 0);
  };
  server.on("exit", onExit);
  const stop = () => server.kill("SIGINT");
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);

  for (let i = 0; i < 400; i++) {
    if (server.exitCode !== null) return;
    if (await isRunning(url)) {
      say(`看板已启动：${url}`);
      if (!inBackground) say("用完直接关掉这个窗口即可（数据已保存）。");
      openBrowser(url);
      return;
    }
    await new Promise((r) => setTimeout(r, POLL_MS));
  }
  say(`启动较慢，稍后请手动在浏览器打开 ${url}`);
}

/**
 * v2.66.3 npm install on this computer may rewrite package-lock.json with only
 * metadata; put it back so the folder stays clean and later upgrades are not
 * stopped by 「改过的文件」. Not a git checkout, or nothing to restore: no-op.
 */
function restoreLockfile() {
  const status = spawnSync("git", ["status", "--porcelain", "--untracked-files=no", "--", "package-lock.json"], {
    cwd: root,
    encoding: "utf8",
    windowsHide: true,
  });
  if (status.status !== 0 || !String(status.stdout || "").trim()) return;
  spawnSync("git", ["checkout", "--", "package-lock.json"], { cwd: root, stdio: "ignore", windowsHide: true });
}

/** Last lines of the launcher log, to show in the window when the hidden board failed. */
function logTail(path, lines = 30) {
  try {
    return readFileSync(path, "utf8").split(/\r?\n/).slice(-lines).join("\n");
  } catch {
    return "";
  }
}

/**
 * --background: the board runs in a hidden, detached copy of this launcher
 * (BOARD_BACKGROUND=1, so restarts and upgrades keep working there); this
 * window waits until the board answers, opens the browser and returns, so the
 * window closes. If the board stops before that, show why and fail (the .bat
 * then pauses so the message can be read).
 */
async function startInBackground(url) {
  mkdirSync(dirname(LAUNCHER_LOG), { recursive: true });
  try {
    if (statSync(LAUNCHER_LOG).size > LAUNCHER_LOG_MAX) renameSync(LAUNCHER_LOG, `${LAUNCHER_LOG}.old`);
  } catch {
    /* no log yet */
  }
  const fd = openSync(LAUNCHER_LOG, "a");
  writeSync(fd, `\n===== ${new Date().toISOString()} 后台启动 =====\n`);
  say("正在后台启动…");
  const child = spawn(process.execPath, [join(root, "scripts", "launch.mjs"), "--no-open"], {
    cwd: root,
    detached: true,
    windowsHide: true,
    stdio: ["ignore", fd, fd],
    env: { ...process.env, BOARD_BACKGROUND: "1" },
  });
  closeSync(fd);
  let exitCode = null;
  child.on("exit", (code) => {
    exitCode = code ?? 1;
  });
  child.unref();

  for (let i = 0; i < 800; i++) {
    if (await isRunning(url)) {
      say(`看板已在后台运行：${url}`);
      say("这个窗口会自己关掉。要关闭看板：设置 → 关于与诊断 →「关闭看板」。");
      openBrowser(url);
      await new Promise((r) => setTimeout(r, 2000));
      process.exit(0);
    }
    if (exitCode !== null) {
      console.error(logTail(LAUNCHER_LOG));
      fail(`看板没能启动（上面是最后几行记录，完整的在 ${LAUNCHER_LOG}）。`);
    }
    await new Promise((r) => setTimeout(r, POLL_MS));
  }
  say(`启动较慢，看板还在后台准备。稍后请在浏览器打开 ${url}；有问题看 ${LAUNCHER_LOG}`);
  process.exit(0);
}

main().catch((err) => fail(err instanceof Error ? err.message : String(err)));
