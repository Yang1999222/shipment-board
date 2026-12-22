# Agent notes — shipment-status / 物流订单看板

## 仓库

**开发、发版、升级都在 `Yang1999222/shipment-board`（公开）**，用户 2026-12-22 决定搬过来。推上去的代码、文档、PR 文字任何人都能看。这里只有起始提交 `d1f7e45` 以来的历史，不带旧历史和个人信息；**不要把旧仓库的分支、标签或提交推到这里**，要搬代码就照搬文件内容再提交。

- 旧仓库 `Yang1999222/shipment-status` 是私有存档，不再推送，也不要改回公开。
- 台账、CHANGELOG 里 v3.0.0-alpha.2 及以前的 PR 号（到 #113）和提交号，除特别注明外都指旧仓库；本仓库的 PR 号另外从 #1 算起。
- 本仓库的标签只有 v2.66.1、v2.66.2、v2.66.5 和 v2.67.0 以后的版本。同名标签在两个仓库指向不同提交：本地文件夹换到这个仓库时，用 `git fetch --tags --force` 对齐一次。

## 开发台账（必须）

凡有开发推进，必须同步维护台账，不能只在聊天里报进度。

| 位置 | 用途 |
| --- | --- |
| 仓库：`docs/DEV_LEDGER.md` | 开发台账（状态、版本、证据：PR、合并提交、测试） |
| 规格：MVP 开发规格（在 Notion 里，链接不放仓库） | 需求与字段权威（只读参考） |

Notion 上的开发台账 2026-12-07 起停用（用户决定），不用再同步，也不用在报告里提。看板本身的 Notion 单向镜像功能不受影响。

### 更新规则

1. **开工**：`docs/DEV_LEDGER.md` 把任务记到「进行中」并注明分支。
2. **收工**：挪到「已完成」，写版本、PR、合并提交、测试证据。
3. **阻塞**：记到「阻塞」，写清原因与下一步。
4. 台账随每个 PR 一起提交。

## 版本管理（每次都做）

1. 每批改动升 `package.json` 版本（`npm version <x.y.z> --no-git-tag-version`）：修问题升第三位，加功能升第二位，数据不兼容升第一位。
2. `docs/CHANGELOG.md` 该条标题以 `v<版本> · 日期` 开头；台账写明版本。
3. 合进 `main` 后打 `v<版本>` 标签并建 GitHub Release（说明取自 CHANGELOG）。
   - **测试在本地跑，不用 GitHub Actions**（v2.66.4 起，用户 2026-12-18 决定：私有仓库每月免费分钟数快用完）。两个工作流只留手动触发。每个 PR 合并前：
     - Linux（开发机）：全量 `npx vitest run`、`tsc -b`、`tsc -p tsconfig.server.json --noEmit`、oxlint、`vite build`；
     - Windows（用户电脑上、看板文件夹之外的临时文件夹）：在 `%TEMP%\board-local-ci` 里重新 `git clone`，`git checkout --detach origin/<分支>`，`npm ci`，`npm run test:windows -- --force`（`--force` 告诉冒烟测试这是临时克隆，它会把代码切到上一个版本；Windows 专项测试 + 发布冒烟，端口 43190、临时数据，不碰正在用的看板和 `data/`）。只改前端或文档的 PR 可以不跑 Windows 这步。
     - 结果写进 PR 说明和台账，代替 CI 证据。
   - 合并前确认 PR 基于**当前** `main`（`gh pr view <N> --json baseRefOid` 和 `git ls-remote origin refs/heads/main` 一致）；不一致就先把 `main` 合进分支，重新跑上面的本地测试再合并。合并后 `main` 不再自动测，这一步就是那道检查。
4. 设置页「关于与诊断」显示当前版本和构建号，用来核对用户跑的是哪一版。

## 仓库不放真实资料（必须）

推到 GitHub 的每个版本只放代码和说明（用户 2026-12-07 要求）。

- 订单、邮件、运单号、Notion 快照 / 页面 ID / 数据库 ID、数据库文件、备份、日志、设置文件都不进 git；它们只在用户电脑的 `data/`、`backups/`（已在 `.gitignore`）。
- 测试和示例只用编造的数据（`p0/samples` 标 `desensitized: true`；运单号用 `1234567890`、`1Z999AA10123456784` 这类，商品用 `Acme …`）。
- `tests/repoHygiene.test.ts` 在 CI 里检查：有数据类文件被提交就失败。

## 产品边界（已锁定）

- 只管理**买入**的跨境购物 / 转运物流
- 使用者：自己 + 团队内部（不做对外多租户）
- 主库：自建 PostgreSQL；Notion **单向**镜像
- 部署：暂不确定（P0–P1 本地 / Docker 即可）
- 通知：MVP **不做推送**（站内待办即可）

## P0 / P1 入口

- 样本与规则说明：`p0/README.md`
- 领域纯函数：`src/domain/`
- 数据面：`server/db/`（Drizzle schema）· `server/services/` · `npm run server`
- 测试：`npm test`
- 前端仍可用 localStorage；服务端 API 已可持久化订单/包裹
