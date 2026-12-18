# G0 基线核查报告

对照：[物流看板架构设计与实施方案](./ARCHITECTURE_PLAN_v1.md)（v1.0 · 2026-12-03）  
仓库快照日期：2026-12-03（Asia/Shanghai）· 分支 `cursor/p0-samples-and-tests-197a`

判定约定：`已确认` / `需要改造` / `不适用`。仅有目录名不构成确认。

---

## 1. 写入入口清单

| 入口 | 服务 | 主要表 | 与常驻服务并发 |
| --- | --- | --- | --- |
| `POST /api/orders` | `orders.createOrder` | orders / items / packages / order_packages / audit | 经 API |
| `POST /api/orders/:id/packages` | `orders.linkPackage` | packages / links / orders | 经 API |
| `POST /api/packages/:id/events\|refresh\|complete` | orders / trackRefresh | events / packages / orders / audit | 经 API |
| `POST /api/track/poll\|webhook` | trackRefresh | 同上 + sync_runs（poll） | 经 API |
| `POST /api/source-records` · mail sync/process | mailIngest | source_records → 业务/核实 | 经 API |
| `POST /api/tasks*` · `review-items*` | tasks / reviewItems | tasks / review_items（可副作用建单） | 经 API |
| `POST /api/sync/notion*` | notionSync | notion_mirrors / sync_runs / import_rows | 经 API |
| `npm run db:export` / `db:migrate` | 直接 `getDb()` | 读写 PGlite 目录 | **风险**：与常驻服务争用同一 dataDir |
| `npm run db:backup\|restore` | 目录拷贝 | 文件系统 | **须先停服务**（脚本已提示） |
| `npm run mail:sync` | HTTP 调 API | — | 安全 |
| `npm run sync:notion` | 写 `src/data` 快照 | 非台账库 | 不适用台账锁 |

**结论**：业务写入经 `server/services` — **已确认**。离线维护与常驻服务互斥 — **需要改造**（锁文件或启动检查）。

---

## 2. 实际数据库约束（摘要）

| 约束 | 状态 | 证据 |
| --- | --- | --- |
| `source_records.dedupe_key` UNIQUE | 已确认 | schema / migrate |
| `events (object_type, object_id, fingerprint)` UNIQUE（fingerprint 非空） | 已确认 | fingerprint=`time\|desc` |
| `orders.merge_key` UNIQUE（部分） | 已确认 | |
| `notion_mirrors.order_id` UNIQUE | 已确认 | |
| 运单全局唯一 | 不适用（仅索引；符合方案「不作全局永久主键」） | |
| 持久待同步作业表（目标版本 / 不确定态 / 租约） | **需要改造** | 现仅有 mirrors + sync_runs |
| 字段级人工锁定元数据 | **需要改造** | |
| 独立运输段表 | `package_legs` 已落地；`packages.stage` 为镜像 | 已落地首片 |
| consolidations* | T09 合箱+拆箱服务已接；履约过滤 | 已落地（API；看板表单仍缺） |

---

## 3. 状态与履约覆盖

| 项 | 现状 | 判定 |
| --- | --- | --- |
| 仓签收 ≠ 关单 | `at_warehouse` → 订单「待集运」；`delivered` 才进最终签收路径 | 已确认（T07 部分） |
| 整单「已签收」 | 当前=关联活跃包裹全部 `delivered` | **需要改造**：缺商品数量覆盖（§5.3 / T08） |
| `order_items.quantity` | 有字段；`order_item_allocations` 可覆盖计算 | 已落地首片（API） |
| 人工完成 | `completePackage` + `undoCompletePackage`；履约确认可撤销 | 已确认（§5.4） |

---

## 4. 列表粒度决策（G0 锁定）

| 方案默认 | 当前实现 | **本轮决策** |
| --- | --- | --- |
| 主列表一行=一个订单；包裹在详情展开 | `apiOrderToShipments` 一包裹一卡；分页按卡计数 | **过渡期保留运单卡**（习惯与「需关注」按票），**G1 增加订单聚合视图/计数合同**：`totalOrders` 与卡片数分列；文档与 UI 不得把卡片数标成「订单数」 |

验收：搜索/筛选/分页的 `total` 标明单位；订单详情仍是履约真相源。

---

## 5. 履约覆盖决策（G0 锁定）

| 决策 | 内容 |
| --- | --- |
| 短期 | 保持「已知包裹全签收 → 已签收」；待集运不关单（已落地） |
| G1 | 引入覆盖门闩：存在未关联商品行或 `quantityUnknown` 时不得升「已签收」，最多「部分签收/待确认」 |
| 过渡 | 允许人工确认「已发齐」并记确认人/时间/范围（审计），作为无数量明细时的逃生舱 |

---

## 6. 字段保护 / 同步作业 / 访问边界

| 项 | 判定 | 缺口 |
| --- | --- | --- |
| 字段级人工锁 + 版本 | 需要改造 | `mergeFields` 仅跳过空值；核实无乐观锁版本 |
| Notion 持久作业 | 需要改造 | 无目标版本、不确定远端结果、租约；进程内 mutex |
| 鉴权 | 已确认（令牌+回环） | |
| `/api/health` 匿名载荷 | 需要改造→本批收紧 | 曾暴露 dataDir / sync / provider；应最少存活信息 |
| Webhook | 已确认 | `TRACK_WEBHOOK_TOKEN` + Bearer |

---

## 7. 备份恢复证据

| 机制 | 证据 | 判定 |
| --- | --- | --- |
| 逻辑导出/导入 | `tests/server/ledgerBackup.test.ts` 通过（本机 2026-12-03 复跑） | 已确认 |
| 目录 backup/restore | 脚本存在；**停写+独立目录演练未自动化** | 需要改造（G0 记录缺口，G5 补演练） |
| 冻结窗口 + 外部同步关闭恢复 | 未证明 | 需要改造 |

---

## 8. 附录 A 答复

1. 有 items 数量；无分配/拆合箱血缘；consolidations 未用。  
2. mail：pending→process→processed/ignored；来源与业务非同一原子事务保证。  
3. 无字段锁/版本校验。  
4. 事件唯一=对象+`time|desc`；无供应商稳定 eventId。  
5. Notion：pageId+payloadHash；无目标版本/不确定态/租约。  
6. export/migrate 直开 PGlite；backup 拷目录；mail:sync 走 API。  
7. 列表=包裹卡；统计按卡。  
8. 默认 43123/43125 回环；health 曾过宽；webhook 独立令牌。

---

## 9. 进入 G1 的排序

1. 健康探针最小化（T14）— 本批完成  
2. 履约覆盖门闩（T07–T08）— **本批完成**：`assessFulfillmentCoverage` · `fulfillment_confirmed_*` · `POST …/confirm-fulfillment` · 详情「确认履约已齐」  
3. 字段级人工锁 + 核实版本（T11）— **本批完成**：`field_locks` / `row_version` · `mergeFieldsWithLocks` · `PATCH /api/orders/:id` · 核实 `expectedVersion` · 详情「保存并锁定」备注  
4. 列表单位合同（订单 total vs 运单卡）— **本批完成过渡**：`boardUnits` + 分页 `unitHint`（运单卡 · 单）  
5. 持久同步作业语义（T02–T04）— **本批完成**：`notion_mirrors` 目标版本/租约/uncertain · `enqueueNotionMirrorJob` · 来源 `processing` 可恢复  
6. PGlite 离线维护互斥 — **本批完成**：`dataDir.lock.json` runtime/maintenance · backup/restore/migrate/export 拒并发  
7. 停写→独立恢复演练自动化（T15）— **本批完成**：`write-freeze` · `npm run db:restore-drill` · restoreDrill 核对人工值与作业状态  

---

## 10. 浏览器来源盘点（占位）

本云环境无真实用户浏览器 localStorage。正式迁移前须在用户使用过的每个源（协议/主机/端口）导出本地票摘要；「新地址看不到本地票 ≠ 已迁完」。
