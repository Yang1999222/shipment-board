# G2 导入闭环

依据 `ARCHITECTURE_PLAN_v1.md` §8.1 / §10.3–10.4 / §7。

## 合同

| 动作 | API | 要点 |
| --- | --- | --- |
| 预演 | `POST /api/import/preview` `{ source: "notion_snapshot" }` | 不改正式台账；写入 `import_batches` + items；绑定 `ledger_digest` |
| 查询 | `GET /api/import/batches` · `GET /api/import/batches/:id` | 逐条 `planned|processing|committed|skipped|failed` |
| 提交 | `POST /api/import/batches/:id/commit` | 校验 digest；`idempotencyKey`；`limit` 部分提交续跑；提交租约防并发 |

台账变化后旧预演提交返回 `409 ledger_digest_mismatch`，须重新预演。

## 并发与丢响应

- 提交占用 `import_batches.lease_owner` / `lease_expires_at`；其他持有者收到 `409 lease_held`。
- 同幂等键在租约有效期内重试返回 `inProgress` 快照（不重复建单）；租约过期后 `recoverExpiredImportLeases` 回收并把 `processing` 行退回 `planned`。
- 逐条 `planned → processing` 原子认领；`createOrder` 合并键冲突记为 `skipped`。

## 验收

- T12：中断后重试不重复建单（`tests/server/importBatches.test.ts`）
- 并发租约 / 丢响应续跑（同文件）
- 预演绑定版本；UI：试导入对照「生成快照导入预演 / 按预演提交」
