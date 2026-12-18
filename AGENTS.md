# Agent notes — shipment-status / 物流订单看板

## 仓库

2026-12-18 起代码放在新的私有仓库 `Yang1999222/shipment-board`（只有一个起始提交，不带旧历史和个人信息）。旧仓库 `Yang1999222/shipment-status` 先保留不动，不再往里推。台账、CHANGELOG 里 v2.66.1 及以前的 PR 号、合并提交号都是旧仓库的。新仓库的 `v2.66.1` 标签指起始提交（文件和旧仓库的 v2.66.1 一样，发布冒烟测「回到上个版本」要用）；更早的版本没有标签。本机旧克隆里同名标签指旧提交，切到新仓库时要 `git fetch --tags --force` 对齐一次，不然升级时 `git fetch --tags` 会冲突。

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
   - 合并前确认 PR 的 CI 是基于**当前** `main` 跑的（`gh pr view <N> --json baseRefOid` 和 `git rev-parse origin/main` 一致）；不一致就先把 `main` 合进分支，等 CI 重新跑绿再合并。CI 只在 PR 上跑（v2.36.3 起），合并后 `main` 不再自动测，这一步就是那道检查。只改文档的 PR 没有 CI，本地测试通过即可合并。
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
