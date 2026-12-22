#!/usr/bin/env node
/**
 * 回到上个版本.bat → 回到升级前的版本。数据要不要一起退，在窗口里选。
 *
 *   1. 检查：看板已关闭、没有改过的文件、在 main 或某个正式版本上
 *   2. 找上一个正式版本，和升级到当前版本时自动做的那份备份
 *      （备份文件夹/safety/pglite-upgrade-<旧>-to-<当前>-….tar.gz）
 *   3. 选一种（v3.1.0 起，需求 §11 C2；会按升级后有没有新录内容给建议）：
 *      1 只退代码：数据保持现在的样子
 *      2 代码和数据一起退：先把现在的数据另存一份（safety/pglite-before-rollback-…），
 *        数据恢复到升级前。升级后新录的内容会看不到（另存的那份还在，可以在设置页恢复回来）
 *   4. 代码切回上一个版本，再启动
 *
 *   node scripts/rollback.mjs [--to 1.1.0] [--yes] [--no-start] [--code-only | --with-data]
 *   不想被问就带上 --yes：没写 --code-only 时照旧连数据一起退。
 */
import { spawn } from "node:child_process";
import { existsSync, readFileSync, readdirSync, renameSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { ask, compareVersions, confirm, currentVersion, fail, git, preflight, releaseTags, say } from "./lib/release.mjs";
import { enteredSince, lockHolder, restoreSnapshotInto, snapshotOffline } from "./lib/restoreSnapshot.mjs";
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

/** 「3 天」「5 小时」 */
export function agoText(ms) {
  const h = Math.floor(ms / 3_600_000);
  return h >= 48 ? `${Math.floor(h / 24)} 天` : h >= 1 ? `${h} 小时` : "不到 1 小时";
}

/**
 * 两种退法怎么建议：升级后录过内容就只退代码（连数据退会看不到这些）；什么都没录就一起退，最干净。
 * `entered` 是 null 表示没数出来，按录过算。
 */
export function rollbackAdvice(entered, sinceMs) {
  const what = entered?.map((e) => `${e.label} ${e.count}`).join("、");
  const codeOnly = !entered || entered.length > 0;
  return {
    codeOnly,
    summary: !entered
      ? `升级到现在 ${agoText(sinceMs)}，没能数出之后录了多少内容。`
      : entered.length
        ? `升级到现在 ${agoText(sinceMs)}，之后录了：${what}。`
        : `升级到现在 ${agoText(sinceMs)}，之后没有录过新内容。`,
  };
}

/** 窗口里的输入 → 只退代码 / 一起退 / 取消。 */
export function readChoice(raw) {
  const a = String(raw ?? "").normalize("NFKC").trim();
  return a === "1" ? "code" : a === "2" ? "data" : "cancel";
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
  const holder = lockHolder(pglite);
  if (holder) fail(`数据库正被另一个看板使用（进程 ${holder}），先关掉它再运行这个。`);
  let snap = args.has("--code-only") ? null : upgradeSnapshotFor(safety, current);
  const password = boardBackupPassword(root);
  const later = `v${current} 才有的内容在 v${target} 里看不到，但不会丢，升回来还在`;

  say(`现在是 v${current}，将回到 v${target}。`);
  if (snap && !args.has("--with-data") && !args.has("--yes")) {
    const since = Date.now() - snap.at.getTime();
    const entered = await enteredSince(pglite, snap.at).catch(() => null);
    const advice = rollbackAdvice(entered, since);
    const tip = (on) => (on ? "（建议）" : "");
    say(advice.summary);
    say(`  1  只退代码${tip(advice.codeOnly)}：数据保持现在的样子。${later}。`);
    say(`  2  代码和数据一起退${tip(!advice.codeOnly)}：数据回到 ${snap.at.toLocaleString("zh-CN", { hour12: false })} 升级前。`);
    say("     之后录的内容会看不到；现在的数据会先另存一份，以后可以在「设置 → 备份与恢复」里换回来。");
    const choice = readChoice(await ask("选 1 或 2 再按回车（直接回车取消）："));
    if (choice === "cancel") {
      say("已取消，什么都没改。");
      return;
    }
    if (choice === "code") snap = null;
  } else {
    if (snap) {
      say(`数据会回到 ${snap.at.toLocaleString("zh-CN", { hour12: false })} 升级前的样子（${snap.name}）。`);
      say("升级之后新录入的内容会看不到；现在的数据会先另存一份，以后可以在「设置 → 备份与恢复」里换回来。");
    } else {
      say(
        args.has("--code-only")
          ? `只回退代码，数据保持现在的样子。${later}。`
          : `没有找到升级到 v${current} 前的自动备份：只回退代码，数据保持现在的样子（旧版本一般能读，但不保证）。`,
      );
    }
    if (!(await confirm(`回到 v${target}？`, args.has("--yes")))) {
      say("已取消，什么都没改。");
      return;
    }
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
