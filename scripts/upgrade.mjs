#!/usr/bin/env node
/**
 * 升级看板.bat → 升级到最新正式版本（最新的 vX.Y.Z 标签）。
 *
 *   1. 检查：看板已关闭、没有改过的文件、在 main 或某个正式版本上
 *   2. git fetch 取到最新版本号，确认后切到那个版本
 *   3. 启动看板：第一次启动会先自动备份数据（备份文件夹/safety/），再更新数据库
 * 出问题可以运行「回到上个版本.bat」（npm run rollback）。
 *
 *   node scripts/upgrade.mjs [--yes] [--no-start] [--check]
 */
import { spawn } from "node:child_process";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { fetchTags } from "./lib/fetchTags.mjs";
import { compareVersions, confirm, currentVersion, fail, git, preflight, releaseTags, say } from "./lib/release.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const args = new Set(process.argv.slice(2));

async function main() {
  await preflight(root);
  const current = currentVersion(root);
  say(`当前版本 v${current}，正在检查新版本…`);
  const fetched = await fetchTags((a) => git(root, a));
  if (!fetched.ok) fail(`连不上 GitHub，检查网络后再试。\n${fetched.err}`);
  const latest = releaseTags(root)[0];
  if (!latest || compareVersions(latest, current) <= 0) {
    say(`已经是最新版本 v${current}。`);
    return;
  }
  say(`有新版本 v${latest}。更新内容见 https://github.com/Yang1999222/shipment-board/releases/tag/v${latest}`);
  if (args.has("--check")) return;
  say("升级时：第一次启动会先把数据自动备份一份，再更新数据库；不满意可以运行「回到上个版本」。");
  if (!(await confirm(`升级到 v${latest}？`, args.has("--yes")))) {
    say("已取消，什么都没改。");
    return;
  }
  const co = git(root, ["checkout", "--quiet", `refs/tags/v${latest}`]);
  if (!co.ok) fail(`切换到 v${latest} 失败，什么都没改：\n${co.err}`);
  say(`代码已更新到 v${latest}。`);
  if (args.has("--no-start")) return;
  say("正在启动（第一次会自动安装依赖、准备页面，可能要几分钟）…");
  const child = spawn(process.execPath, [join(root, "scripts", "launch.mjs")], { cwd: root, stdio: "inherit" });
  child.on("exit", (code) => process.exit(code ?? 0));
}

main().catch((err) => fail(err instanceof Error ? err.message : String(err)));
