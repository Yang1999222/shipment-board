# G5 发布与收尾

依据 `ARCHITECTURE_PLAN_v1.md` §9.3 / §10.6 / §13。

## 独立启动

开发：

```bash
npm run dev          # Vite :43123 + API :43125
```

发布（单进程：UI `dist/` + `/api`）：

```bash
npm run build        # 或交给 start
npm run start        # SERVE_DIST=1 · NODE_ENV=production
# 已有 dist 时：SKIP_BUILD=1 npm run start
# 仅 API+静态：npm run start:api
```

`vite preview` **不**代理 API，不能当正式发布入口。

## 发布门槛清单

| 项 | 要求 |
| --- | --- |
| 访问 | 默认 `API_HOST=127.0.0.1`；对外开放须设访问密码 `BOARD_API_TOKEN`，页面先登录（会话 cookie）。v1.3.0 起不再需要 `VITE_BOARD_API_TOKEN`（残留时启动只提示，不再打进页面）；公网前面加 HTTPS 反代 |
| 备份 | 升级前 `npm run db:backup` 或台账导出 |
| 迁移 | API 启动自动 `applyMigrations`；亦可 `npm run db:migrate` |
| Webhook | `TRACK_WEBHOOK_TOKEN`；停写期入队见 G3 |
| 镜像定时 | 可选 `NOTION_MIRROR_MINUTES` / `TRACK_POLL_MINUTES` |
| 快照 | 默认 `data/orders-snapshot.json`（gitignore）；`sync:notion` 不再写入 `src/`；读路径兼容旧 `src/data/orders.json`；可用 `NOTION_SNAPSHOT_PATH` |

## 重启演练

自动化（临时目录 + 临时端口）：

```bash
npm run restart-drill
```

手工：

1. `POST /api/ops/write-freeze`（可选）
2. `npm run db:backup`
3. 停 API（SIGINT/SIGTERM）
4. `npm run start` / `start:api`
5. `GET /api/health` · `GET /api/ops/health`
6. 抽查订单 / 今日同步 / 到期镜像

台账级恢复仍用 `npm run db:restore-drill`（T15）。

## 观察期（§10.6）

至少各完成一次再谈清理旧源：

1. 正式录入订单  
2. 邮件同步（或来源处理）  
3. 轨迹刷新 / webhook  
4. Notion 镜像 due 冲刷  
5. 程序重启（上节）

### 清理门槛（默认 dry-run）

探针与脚本**不会**静默删除快照或本机草稿：

```bash
# CLI（读台账 + 打印 blockers / readyToArchiveSnapshot）
npm run observation:cleanup

# 运维探针（需看板鉴权）
curl -s -H "Authorization: Bearer $BOARD_API_TOKEN" \
  http://127.0.0.1:43125/api/ops/observation | jq .
```

| 动作 | 命令 / 说明 |
| --- | --- |
| 只读评估 | `npm run observation:cleanup` |
| 归档仓库内遗留 `src/data/orders.json` | **仅当** 仍解析到旧路径且 `readyToArchiveSnapshot=true` 并已备份：`npm run observation:cleanup -- --apply --i-have-backup` |
| 本机草稿键 | 浏览器手动清 `wuliu-local-packages-v1` / `wuliu-last-daily-sync-v1`（草稿已导入后） |
| 回查 | `GET /api/ledger/delta?since=` · `npm run db:backup` / `db:export` |

`--apply` 会把快照拷到 `data/archive/orders-*.json`，原文件改名为 `.bak`，再写入空 stub；缺少 `--i-have-backup` 或门槛未过则拒绝。生产可用 `NOTION_SNAPSHOT_PATH` 指到归档副本。

## 相关

- 切换：`docs/G3_CUTOVER.md`
- 同步：`docs/G4_SYNC.md`
