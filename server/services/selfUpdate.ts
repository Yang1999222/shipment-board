/**
 * 设置 → 版本更新 (v2.6.0): the same upgrade as 升级看板.bat, from the page.
 *
 *   check   git fetch --tags; newest vX.Y.Z tag above the running version,
 *           with the CHANGELOG headings in between (read from that tag)
 *   upgrade the same checks as scripts/lib/release.mjs preflight (a git
 *           checkout, no edited files, on main or a release), then
 *           `git checkout vX.Y.Z` and exit with UPGRADE_EXIT_CODE. The
 *           launcher then runs the NEW scripts/launch.mjs, which installs
 *           dependencies, rebuilds the page and starts the server; the first
 *           start of a new version backs the data up before migrating
 *           (upgradeGuard.ts). 回到上个版本.bat still undoes it.
 *
 * Only for a board started by the launcher (BOARD_SUPERVISED): otherwise
 * nobody would start it again, so the page says to use 升级看板.bat.
 */
import { execFile } from "node:child_process";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { appVersion } from "./about.ts";
import { compareVersions } from "./upgradeGuard.ts";
import { canRestart, scheduleUpgradeRestart } from "../lifecycle.ts";
import { fetchTags } from "../../scripts/lib/fetchTags.mjs";
import { realEdits, regeneratedEdits } from "../../scripts/lib/gitDirty.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const REPO_URL = "https://github.com/Yang1999222/shipment-board";

export type ReleaseNote = { version: string; date: string; title: string };

export type UpdateStatus = {
  current: string;
  latest: string | null;
  available: boolean;
  checkedAt: string | null;
  /** The last check could not reach GitHub (or git failed). */
  error: string | null;
  /** Why 「立即升级」 is not offered here (each a sentence). Empty = can upgrade. */
  blockers: string[];
  canUpgrade: boolean;
  /** Releases after the running one, newest first (CHANGELOG headings). */
  notes: ReleaseNote[];
  notesUrl: string | null;
  /** An upgrade was started and the board is restarting. */
  upgrading: string | null;
};

type Git = { ok: boolean; out: string; err: string };

/** Overridable in tests. */
export let runGit = (args: string[], timeoutMs = 60_000): Promise<Git> =>
  new Promise((done) => {
    execFile(
      "git",
      args,
      { cwd: ROOT, timeout: timeoutMs, windowsHide: true, maxBuffer: 8 * 1024 * 1024, env: { ...process.env, GIT_TERMINAL_PROMPT: "0" } },
      (err, stdout, stderr) =>
        done({ ok: !err, out: String(stdout || "").trim(), err: String(stderr || (err as Error | null)?.message || "").trim() }),
    );
  });

export function setGitRunnerForTests(fn: typeof runGit) {
  runGit = fn;
}

/** vX.Y.Z tags, newest first. */
export function releaseVersions(tagList: string): string[] {
  return tagList
    .split(/\r?\n/)
    .map((t) => t.trim())
    .filter((t) => /^v\d+\.\d+\.\d+$/.test(t))
    .map((t) => t.slice(1))
    .sort((a, b) => compareVersions(b, a));
}

/**
 * CHANGELOG headings newer than `current`: 「## v2.5.0 · 2026-12-10 · 分支 …」
 * and the first 「### 49. 标题」 under it.
 */
export function notesBetween(changelog: string, current: string, limit = 12): ReleaseNote[] {
  const out: ReleaseNote[] = [];
  const lines = changelog.split(/\r?\n/);
  for (let i = 0; i < lines.length && out.length < limit; i++) {
    const m = /^## v(\d+\.\d+\.\d+)\s*·\s*(\d{4}-\d{2}-\d{2})?/.exec(lines[i]!);
    if (!m) continue;
    if (compareVersions(m[1]!, current) <= 0) continue;
    let title = "";
    for (let j = i + 1; j < lines.length && !lines[j]!.startsWith("## "); j++) {
      const t = /^###\s+(?:\d+\.\s*)?(.+)$/.exec(lines[j]!);
      if (t) {
        title = t[1]!.trim();
        break;
      }
    }
    out.push({ version: m[1]!, date: m[2] || "", title });
  }
  return out;
}

/** The same checks as scripts/lib/release.mjs preflight, minus 「看板还开着」. */
export async function upgradeBlockers(): Promise<string[]> {
  const out: string[] = [];
  if (!(await runGit(["--version"], 10_000)).ok) return ["这台电脑没有 git，只能重新下载新版本。"];
  if (!(await runGit(["rev-parse", "--is-inside-work-tree"], 10_000)).ok) {
    return ["这个文件夹不是用 git 下载的，没法自动升级。"];
  }
  // v2.66.3 npm 改写的 package-lock.json 不算（升级前会还原），见 scripts/lib/gitDirty.mjs
  const dirty = realEdits((await runGit(["status", "--porcelain", "--untracked-files=no"], 20_000)).out).length > 0;
  if (dirty) out.push("项目里有改过的文件，为了不覆盖它们，自动升级先停下（开发者请自己用 git 处理）。");
  const branch = (await runGit(["rev-parse", "--abbrev-ref", "HEAD"], 10_000)).out;
  if (branch !== "HEAD" && branch !== "main") out.push(`现在在开发分支 ${branch} 上，自动升级只用于正式版本。`);
  if (!canRestart()) out.push("看板不是用「启动看板.bat / 物流看板」快捷方式打开的，页面没法让它重启；请关掉看板后双击「升级看板.bat」。");
  return out;
}

let last: UpdateStatus | null = null;
let inFlight: Promise<UpdateStatus> | null = null;
let upgrading: string | null = null;

function blank(): UpdateStatus {
  return {
    current: appVersion(),
    latest: null,
    available: false,
    checkedAt: null,
    error: null,
    blockers: [],
    canUpgrade: false,
    notes: [],
    notesUrl: null,
    upgrading,
  };
}

/** The last result without going online (null fields until the first check). */
export function lastUpdateStatus(): UpdateStatus {
  return last ? { ...last, upgrading } : blank();
}

/** Fetch tags and compare. Concurrent calls share one check. */
export function checkForUpdate(): Promise<UpdateStatus> {
  inFlight ??= (async () => {
    const status = blank();
    try {
      status.blockers = await upgradeBlockers();
      const fetched = await fetchTags((args) => runGit(args, 90_000));
      if (!fetched.ok) {
        status.error = "连不上 GitHub，检查网络后再试。";
      }
      const latest = releaseVersions((await runGit(["tag", "-l", "v*"], 10_000)).out)[0] ?? null;
      status.latest = latest;
      status.available = Boolean(latest && compareVersions(latest, status.current) > 0);
      if (status.available && latest) {
        status.notesUrl = `${REPO_URL}/releases/tag/v${latest}`;
        const log = await runGit(["show", `refs/tags/v${latest}:docs/CHANGELOG.md`], 20_000);
        if (log.ok) status.notes = notesBetween(log.out, status.current);
      }
      status.canUpgrade = fetched.ok && status.available && status.blockers.length === 0;
      status.checkedAt = new Date().toISOString();
    } catch (err) {
      status.error = err instanceof Error ? err.message : String(err);
    }
    last = status;
    return { ...status, upgrading };
  })().finally(() => {
    inFlight = null;
  });
  return inFlight;
}

export type UpgradeResult =
  | { ok: true; from: string; to: string }
  | { ok: false; code: "not_available" | "blocked" | "busy" | "git_failed"; message: string };

/** Switch the code to v`target` and restart through the launcher. */
export async function startUpgrade(target: string): Promise<UpgradeResult> {
  if (upgrading) return { ok: false, code: "busy", message: `正在升级到 v${upgrading}，请稍等。` };
  const current = appVersion();
  if (!/^\d+\.\d+\.\d+$/.test(target) || compareVersions(target, current) <= 0) {
    return { ok: false, code: "not_available", message: `v${target} 不比现在的 v${current} 新。` };
  }
  upgrading = target;
  try {
    const tags = releaseVersions((await runGit(["tag", "-l", "v*"], 10_000)).out);
    if (!tags.includes(target)) {
      upgrading = null;
      return { ok: false, code: "not_available", message: `没有找到 v${target}，先点「检查更新」。` };
    }
    const blockers = await upgradeBlockers();
    if (blockers.length) {
      upgrading = null;
      return { ok: false, code: "blocked", message: blockers.join(" ") };
    }
    if (process.env.UPDATE_VERIFY_TAG === "1") {
      const verified = await runGit(["verify-tag", `refs/tags/v${target}`], 15_000);
      if (!verified.ok) {
        upgrading = null;
        return { ok: false, code: "git_failed", message: `v${target} 标签签名校验未通过，什么都没改：${verified.err || "未签名或签名无效"}` };
      }
    }
    const regenerated = regeneratedEdits((await runGit(["status", "--porcelain", "--untracked-files=no"], 20_000)).out);
    if (regenerated.length) {
      const restored = await runGit(["checkout", "--", ...regenerated], 20_000);
      if (!restored.ok) {
        upgrading = null;
        return { ok: false, code: "git_failed", message: `还原 ${regenerated.join("、")} 失败，什么都没改：${restored.err}` };
      }
    }
    const co = await runGit(["checkout", "--quiet", `refs/tags/v${target}`], 60_000);
    if (!co.ok) {
      upgrading = null;
      return { ok: false, code: "git_failed", message: `切换到 v${target} 失败，什么都没改：${co.err}` };
    }
    scheduleUpgradeRestart(`升级到 v${target}`);
    return { ok: true, from: current, to: target };
  } catch (err) {
    upgrading = null;
    return { ok: false, code: "git_failed", message: `切换到 v${target} 失败，什么都没改：${err instanceof Error ? err.message : String(err)}` };
  }
}

/** 打开设置页时要不要顺便查一次（v3.4.2）：10 分钟内查过的不再查；UPDATE_CHECK=0 = 不自动上网查。 */
export function updateCheckDue(nowMs = Date.now()): boolean {
  if (process.env.UPDATE_CHECK === "0") return false;
  return !last?.checkedAt || nowMs - Date.parse(last.checkedAt) > 10 * 60_000;
}

/** Check quietly once after start and then twice a day (UPDATE_CHECK=0 turns it off). */
export function startUpdateChecker() {
  if (process.env.UPDATE_CHECK === "0") return { stop() {} };
  const run = () => void checkForUpdate().catch(() => {});
  const first = setTimeout(run, 60_000);
  const every = setInterval(run, 12 * 3_600_000);
  first.unref?.();
  every.unref?.();
  return {
    stop() {
      clearTimeout(first);
      clearInterval(every);
    },
  };
}
