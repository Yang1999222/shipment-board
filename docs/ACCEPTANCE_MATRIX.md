# 验收矩阵 T01–T18（落地对照）

对照 `ARCHITECTURE_PLAN_v1.md` §12.1。状态：`已覆盖` / `部分` / `人工门控`。

| ID | 场景 | 状态 | 主要证据 |
| --- | --- | --- | --- |
| T01 | 同邮件连续及并发 | 已覆盖 | `processSourceRecord` 原子 claim + lease · `tests/server/mailIngest.test.ts` |
| T02 | 来源已存业务未提交退出 | 已覆盖 | `processing` 可恢复 · syncJobs / mail recover |
| T03 | 本地提交后立即退出 | 已覆盖 | `createOrder` 事务内镜像意图 · G4 |
| T04 | Notion 成功本地回执丢失 | 已覆盖 | mirrors uncertain + 对账 · syncJobs |
| T05 | 轮询/webhook 重复事件 | 已覆盖 | event fingerprint · G4 |
| T06 | 同时刻不同扫描均保留 | 已覆盖 | eventIdentity · G4 |
| T07 | 转运仓签收不关单 | 已覆盖 | `at_warehouse`→待集运 · trackRefresh |
| T08 | 一单两件仅一件签收 | 已覆盖 | `assessFulfillmentCoverage` · confirm-fulfillment · `order_item_allocations` |
| T09 | 合箱 / 拆箱 | 已覆盖 | `createBox` / `updateBox` / `undoBox`（`tests/server/boxes.test.ts`）· `createSplit` · BoxList · SplitTools · final-delivery 过滤；旧合箱数据仍能读（`tests/server/helpers/legacyConsolidation.ts`） |
| T10 | 终态旧轨迹不倒退；更正可审计 | 已覆盖 | `shouldApplyStageProgress`；`correctPackageStage` + 详情更正表单；complete 可撤销 |
| T11 | 人工锁后重解析 | 已覆盖 | field_locks · mergeFieldsWithLocks · PATCH |
| T12 | 导入中断重试 | 已覆盖 | import_batches idempotent commit · G2 |
| T13 | 换浏览器/端口 · 迁移有记录 | 已覆盖 | import batches provenance · ImportCutoverBar |
| T14 | 无凭证远程访问拒绝 | 已覆盖 | BOARD_API_TOKEN · boardAuthHttp（含登录会话）· sessionCookie · bundleSecrets（页面不含密码） |
| T15 | 备份恢复可核对 | 已覆盖 | restoreDrill · db:restore-drill |
| T16 | 切换后增量与回滚演练 | 已覆盖 | ledger/delta · G3 |
| T17 | 整单取消不伪签收 | 已覆盖 | order_items.cancelled · cancelOrder |
| T18 | 冻结窗口邮件/webhook 补偿 | 已覆盖 | deferred_inbounds · G3 |

## 人工门控（不自动执行）

| 项 | 条件 |
| --- | --- |
| 观察期归档 `observation:cleanup --apply` | 须用户确认已备份 |
| Notion 实推 | 须配置有效 `NOTION_TOKEN` |

## 已知余量

- 运输段事件已挂 `events.package_leg_id`；详情展示按段近期轨迹；历史事件可能仍为空
- 合箱/分配工具已改为看板订单·包裹点选；大批量勾选列表仍可继续优化
