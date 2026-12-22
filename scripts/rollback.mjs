#!/usr/bin/env node
/**
 * 回到上个版本.bat → 回到升级前的版本；窗口里选「只退代码」还是「代码和数据一起退」。
 *
 *   1. 检查：看板已关闭、没有改过的文件、在 main 或某个正式版本上
 *   2. 找上一个正式版本，和升级到当前版本时自动做的那份备份
 *      （备份文件夹/safety/pglite-upgrade-<旧>-to-<当前>-….tar.gz）
 *   3. 数一数升级之后录了什么，给出建议，由人选（lib/rollbackChoice.mjs）：
 *      只退代码     数据原样留着，只把代码切回去
 *      一起退       先把现在的数据另存一份（safety/pglite-before-rollback-…），
 *                   数据恢复到升级前，代码切回去；另存的那份可以在设置页恢复回来
 *   4. 再启动
 *
 *   node scripts/rollback.mjs [--to 1.1.0] [--yes] [--no-start] [--code-only | --with-data]
 *
 * --yes 不问直接做：有升级前的备份就一起退，加 --code-only 只退代码；退到上一个正式版本。
 * 窗口里（没有 --yes、--to）退到升级前用的那个版本：从 2.67.0 直接升到 3.1.0 的，就回 2.67.0。
 */
import { spawn } from "node:child_process";
import { existsSync, readFileSync, readdirSync, renameSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { compareVersions, confirm, currentVersion, fail, git, preflight, releaseTags, say } from "./lib/release.mjs";
import { lockHolder, restoreSnapshotInto, snapshotOffline } from "./lib/restoreSnapshot.mjs";
import { ageText, askChoice, choiceLines, enteredText, readEntered, snapshotTime, suggest } from "./lib/rollbackChoice.mjs";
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
    .map((n) => ({ name: n, from: re.exec(n)[1], file: join(safetyDir, n), at: snapshotTime(n, statSync(join(safetyDir, n)).mtime) }))
    .sort((a, b) => b.at - a.at);
  return hits[0] ?? null;
}

const dataVersionPath = (pglite) => join(dirname(resolve(pglite)), "data-version.json");

function readDataVersion(pglite) {
  try {
    return JSON.parse(readFileSync(dataVersionPath(pglite), "utf8")) ?? {};
  } catch {
    return {}; // none yet
  }
}

/** 升级到 `version` 之前用的版本和那次的数据库改动。 */
function lastUpgradeTo(pglite, version) {
  const { history } = readDataVersion(pglite);
  return (Array.isArray(history) ? history : []).filter((h) => h?.to === version && !h.rollback && h.from !== version).pop() ?? null;
}

function writeDataVersion(pglite, from, to, backup) {
  const path = dataVersionPath(pglite);
  const old = readDataVersion(pglite);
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
  const pglite = boardPgliteDir(root);
  const safety = join(boardBackupDir(root), "safety");
  const yes = args.has("--yes");
  const upgradeSnap = upgradeSnapshotFor(safety, current);
  const step = lastUpgradeTo(pglite, current);
  const tags = releaseTags(root);
  const cameFrom = [step?.from, upgradeSnap?.from].find((v) => v && tags.includes(v) && compareVersions(v, current) < 0);
  const target =
    toFlag >= 0 && argv[toFlag + 1]
      ? argv[toFlag + 1].replace(/^v/, "")
      : ((!yes && cameFrom) || tags.find((v) => compareVersions(v, current) < 0));
  if (!target) fail(`找不到比 v${current} 更早的正式版本。`);
  if (!tags.includes(target)) fail(`没有 v${target} 这个正式版本。`);

  if (args.has("--code-only") && args.has("--with-data")) fail("--code-only 和 --with-data 只能选一个。");
  if (args.has("--with-data") && !upgradeSnap) fail(`没有找到升级到 v${current} 前的自动备份，数据没法一起退。什么都没改。`);
  let snap = args.has("--code-only") ? null : upgradeSnap;
  const password = boardBackupPassword(root);

  say(`现在是 v${current}，将回到 v${target}。`);
  if (snap && !yes && !args.has("--with-data")) {
    const holder = lockHolder(pglite);
    if (holder) fail(`数据库正被另一个看板使用（进程 ${holder}），先关掉它再运行这个。`);
    const when = snap.at.toLocaleString("zh-CN", { hour12: false });
    const age = Date.now() - snap.at.getTime();
    say(`${when} 升级到 v${current}，到现在${ageText(age)}。正在看升级后录了什么…`);
    const entered = existsSync(pglite) ? await readEntered(pglite, snap.at) : null;
    say(enteredText(entered));
    console.log(`\n${choiceLines({ target, when, pick: suggest(age, entered), hidden: Boolean(step?.migrations?.length) }).join("\n")}\n`);
    const choice = await askChoice();
    if (!choice) {
      say("已取消，什么都没改。");
      return;
    }
    if (choice === "code") snap = null;
    await rollBack({ current, target, pglite, safety, snap, password });
    return;
  }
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
  if (!(await confirm(`回到 v${target}？`, yes))) {
    say("已取消，什么都没改。");
    return;
  }
  await rollBack({ current, target, pglite, safety, snap, password });
}

/** `snap` 为空 = 只退代码。 */
async function rollBack({ current, target, pglite, safety, snap, password }) {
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
  say(`已回到 v${target}。${snap ? "" : "数据没动。"}`);
  if (password && !process.env.BACKUP_PASSWORD && compareVersions(target, "3.0.1") < 0) {
    say(`注意：v${target} 读不懂现在保存的备份密码，打开后请到「设置 → 备份」重新设一次，否则之后的备份不加密。`);
  }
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
