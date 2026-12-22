/**
 * Shared by `npm run upgrade` / `npm run rollback` (升级看板.bat / 回到上个版本.bat):
 * git, versions, and the checks both make before touching anything.
 */
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { createInterface } from "node:readline/promises";
import { join } from "node:path";
import { realEdits, regeneratedEdits } from "./gitDirty.mjs";

export function say(text) {
  console.log(`[看板] ${text}`);
}

export function fail(text) {
  console.error(`[看板] ${text}`);
  process.exit(1);
}

export function git(root, args, { quiet = true } = {}) {
  const r = spawnSync("git", args, { cwd: root, encoding: "utf8", stdio: quiet ? "pipe" : "inherit", windowsHide: true });
  return { ok: r.status === 0, out: (r.stdout || "").trim(), err: (r.stderr || "").trim() };
}

export function currentVersion(root) {
  return JSON.parse(readFileSync(join(root, "package.json"), "utf8")).version;
}

/** -1 / 0 / 1 for dotted numeric versions, prerelease before final; same as server/services/upgradeGuard.ts. */
export function compareVersions(a, b) {
  const parse = (v) => {
    const [core = "", ...pre] = String(v).split("-");
    return { core: core.split(".").map((n) => Number.parseInt(n, 10) || 0), pre: pre.join("-") };
  };
  const x = parse(a);
  const y = parse(b);
  for (let i = 0; i < Math.max(x.core.length, y.core.length); i++) {
    const d = (x.core[i] ?? 0) - (y.core[i] ?? 0);
    if (d) return d > 0 ? 1 : -1;
  }
  if (x.pre === y.pre) return 0;
  if (!x.pre || !y.pre) return x.pre ? -1 : 1;
  return Math.sign(x.pre.localeCompare(y.pre, "en", { numeric: true }));
}

/** Release tags vX.Y.Z, newest first. */
export function releaseTags(root) {
  const r = git(root, ["tag", "-l", "v*"]);
  if (!r.ok) return [];
  return r.out
    .split(/\r?\n/)
    .map((t) => t.trim())
    .filter((t) => /^v\d+\.\d+\.\d+$/.test(t))
    .map((t) => t.slice(1))
    .sort((a, b) => compareVersions(b, a));
}

async function boardRunning() {
  const port = Number(process.env.API_PORT || 43125);
  try {
    const res = await fetch(`http://127.0.0.1:${port}/api/health`, { signal: AbortSignal.timeout(1500) });
    return res.ok;
  } catch {
    return false;
  }
}

/**
 * git available, a git checkout, board closed, no edited files, and on main
 * or a release (not a development branch). Returns the branch name.
 */
export async function preflight(root) {
  if (!git(root, ["--version"]).ok) fail("没有找到 git。这个功能需要用 git 下载的项目（git clone）。");
  if (!git(root, ["rev-parse", "--is-inside-work-tree"]).ok) fail("这个文件夹不是用 git 下载的，没法自动升级 / 回退。");
  if (await boardRunning()) fail("看板还开着：先关掉看板的黑色窗口，再运行这个。");
  const status = git(root, ["status", "--porcelain", "--untracked-files=no"]).out;
  const edits = realEdits(status);
  if (edits.length) {
    fail(`项目里有改过的文件，为了不覆盖它们先停下：\n${edits.join("\n")}\n（开发者请自己用 git 处理）`);
  }
  // v2.66.3 npm 装依赖时改写的 package-lock.json：不是你的改动，还原后继续。
  const regenerated = regeneratedEdits(status);
  if (regenerated.length && !git(root, ["checkout", "--", ...regenerated]).ok) {
    fail(`还原 ${regenerated.join("、")} 失败，先停下（开发者请自己用 git 处理）。`);
  }
  const branch = git(root, ["rev-parse", "--abbrev-ref", "HEAD"]).out;
  if (branch !== "HEAD" && branch !== "main") {
    fail(`现在在开发分支 ${branch} 上，自动升级 / 回退只用于正式版本。开发者请自己用 git 切换。`);
  }
  return branch;
}

export async function confirm(question, yes) {
  if (yes) return true;
  if (!process.stdin.isTTY) return false;
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    const a = (await rl.question(`${question}（输入 y 回车确认，直接回车取消）：`)).trim().toLowerCase();
    return a === "y" || a === "yes" || a === "是";
  } finally {
    rl.close();
  }
}

/** 问一句，返回输入的内容（去空格）；不是在窗口里运行时返回空串。 */
export async function ask(question) {
  if (!process.stdin.isTTY) return "";
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    return (await rl.question(question)).trim();
  } finally {
    rl.close();
  }
}
