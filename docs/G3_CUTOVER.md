# G3 正式切换

依据 `ARCHITECTURE_PLAN_v1.md` §10.4–10.6 / T16 / T18。

## 窗口顺序

1. 备份（`npm run db:backup` / 台账导出）
2. `POST /api/ops/write-freeze` — 普通写入 503
3. 冻结窗口内仍可：`POST /api/import/preview` · `…/commit` · `…/reconcile` · `…/release`
4. **T18**：`POST /api/track/webhook` · `POST /api/mail/sync` 返回 `202 deferred` 并写入 `deferred_inbounds`（不解冻前不应用）
5. `GET|POST /api/import/batches/:id/reconcile` — §10.5 对账；POST 写入 `reconciledAt`
6. `POST /api/import/batches/:id/release` `{ unfreeze: true }` — 标记 `releasedAt`、解冻，并自动 `flushDeferredInbounds`
7. **T16**：`GET /api/ledger/delta?since=<releasedAt>` 导出切换后增量，供回滚演练保全

试导入面板「正式切换（停写·对账·放行）」串联停写→提交→对账→放行。本机草稿经 `source=local_packages` 走同一 `import_batches` 闭环。

## 源种类

| source | 预演入参 | 说明 |
| --- | --- | --- |
| `notion_snapshot` | 无 | 服务端读取脱敏快照 |
| `local_packages` | `{ packages: [...] }` | 浏览器草稿上传后分类绑定 digest |

## 运维

| API | 作用 |
| --- | --- |
| `GET /api/ops/deferred` | 查看待补偿入站 |
| `POST /api/ops/deferred/flush` | 手动冲刷（解冻也会冲刷） |
| `GET /api/ledger/delta?since=` | T16 增量导出 |
| `GET /api/import/batches` | **T13** 批次列表 + `latestReleased`（含 `releasedAt` / `reconciledAt`） |

工具区「迁移批次记录」条展示最近放行批次，换浏览器/端口后仍可回查切换记录。

## 验收

- `tests/server/importReconcile.test.ts` — 对账放行
- `tests/server/deferredInbounds.test.ts` — T18 入队冲刷
- `tests/server/localPackagesImport.test.ts` — 本机草稿批次
- `tests/server/ledgerDelta.test.ts` — T16 delta
