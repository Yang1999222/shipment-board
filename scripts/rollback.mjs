#!/usr/bin/env node
/**
 * 回到上个版本.bat → 代码和数据一起回到升级前。
 *
 *   1. 检查：看板已关闭、没有改过的文件、在 main 或某个正式版本上
 *   2. 找上一个正式版本，和升级到当前版本时自动做的那份备份
 *      （备份文件夹/safety/pglite-upgrade-<旧>-to-<当前>-….tar.gz）
 *   3. 确认后：先把现在的数据另存一份（safety/pglite-before-rollback-…），
 *      数据恢复到升级前，代码切回上一个版本，再启动
 * 升级之后新录入的内容会回到升级前（另存的那份还在，可以在设置页恢复回来）。
 *
 *   node scripts/rollback.mjs [--to 1.1.0] [--yes] [--no-start] [--code-only]
 */
import { spawn } from "node:child_process";
import { existsSync, readFileSync, readdirSync, renameSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { compareVersions, confirm, currentVersion, fail, git, preflight, releaseTags, say } from "./lib/release.mjs";
import { restoreSnapshotInto, snapshotOffline } from "./lib/restoreSnapshot.mjs";
import { boardBackupDir, boardBackupPassword, boardPgliteDir } from "./lib/storageHome.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const argv = process.argv.slice(2);
const args = new Set(argv);
const toFlag = argv.indexOf("--to");

/** Newest safety snapshot taken when upgrading to `version`. */
export function upgradeSnapshotFor(safetyDir, version) {
  let names = [];
  try {
    names = readdirSync(safetyDir);
  } catch {
    return null;
  }
  const re = new RegExp(`^pglite-upgrade-([0-9A-Za-z.-]+)-to-${version.replace(/\./g, "\\.")}-\\d{4}-.*\\.tar\\.gz(\\.enc)?$`);
  const hits = names
    .filter((n) => re.test(n))
    .map((n) => ({ name: n, file: join(safetyDir, n), at: statSync(join(safetyDir, n)).mtime }))
    .sort((a, b) => b.at - a.at);
  return hits[0] ?? null;
}

function writeDataVersion(pglite, from, to, backup) {
  const path = join(dirname(resolve(pglite)), "data-version.json");
  let old = { history: [] };
  try {
    old = JSON.parse(readFileSync(path, "utf8"));
  } catch {
    /* none yet */
  }
  const at = new Date().toISOString();
  const history = Array.isArray(old.history) ? old.history : [];
  history.push({ from, to, at, backup, migrations: [], rollback: true });
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify({ version: to, updatedAt: at, history: history.slice(-20) }, null, 2));
  renameSync(tmp, path);
}

async function main() {
  await preflight(root);
  const current = currentVersion(root);
  const target =
    toFlag >= 0 && argv[toFlag + 1]
      ? argv[toFlag + 1].replace(/^v/, "")
      : releaseTags(root).find((v) => compareVersions(v, current) < 0);
  if (!target) fail(`找不到比 v${current} 更早的正式版本。`);
  if (!releaseTags(root).includes(target)) fail(`没有 v${target} 这个正式版本。`);

  const pglite = boardPgliteDir(root);
  const safety = join(boardBackupDir(root), "safety");
  const snap = args.has("--code-only") ? null : upgradeSnapshotFor(safety, current);
  const password = boardBackupPassword(root);

  say(`现在是 v${current}，将回到 v${target}。`);
  if (snap) {
    say(`数据会回到 ${snap.at.toLocaleString("zh-CN", { hour12: false })} 升级前的样子（${snap.name}）。`);
    say("升级之后新录入的内容会看不到；现在的数据会先另存一份，以后可以在「设置 → 备份与恢复」里换回来。");
  } else {
    say(
      args.has("--code-only")
        ? "只回退代码，数据保持现在的样子。"
        : `没有找到升级到 v${current} 前的自动备份：只回退代码，数据保持现在的样子（旧版本一般能读，但不保证）。`,
    );
  }
  if (!(await confirm(`回到 v${target}？`, args.has("--yes")))) {
    say("已取消，什么都没改。");
    return;
  }

  let saved = null;
  if (snap) {
    if (existsSync(pglite)) {
      say("正在另存现在的数据…");
      try {
        saved = await snapshotOffline(pglite, safety, "before-rollback", { password });
      } catch (err) {
        fail(`另存现在的数据失败，为了安全什么都没改：${err instanceof Error ? err.message : String(err)}`);
      }
      say(`已另存：${saved}`);
    }
    say("正在恢复升级前的数据…");
    const r = await restoreSnapshotInto(pglite, snap.file, { password });
    if (!r.ok) fail(`${r.message}\n代码没有回退。`);
    say(`数据已回到升级前（订单 ${r.orders} 条）。`);
  }
  const co = git(root, ["checkout", "--quiet", `refs/tags/v${target}`]);
  if (!co.ok) {
    fail(
      `切换代码到 v${target} 失败：${co.err}\n` +
        (snap ? "数据已经恢复到升级前；修好 git 问题后再运行一次，或在设置页恢复另存的那份。" : ""),
    );
  }
  writeDataVersion(pglite, current, target, saved ? saved.split(/[\\/]/).pop() : null);
  say(`已回到 v${target}。`);
  if (!existsSync(join(root, "scripts", "upgrade.mjs"))) {
    // Versions before 1.2.0 have no 升级看板.bat.
    say(`v${target} 还没有「升级看板」按钮；以后想再升级，在项目文件夹里运行：git checkout v${current}`);
  }
  if (args.has("--no-start")) return;
  say("正在启动（会重新准备页面，可能要一两分钟）…");
  const child = spawn(process.execPath, [join(root, "scripts", "launch.mjs")], { cwd: root, stdio: "inherit" });
  child.on("exit", (code) => process.exit(code ?? 0));
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((err) => fail(err instanceof Error ? err.message : String(err)));
}
