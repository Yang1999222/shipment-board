# 总分类目录规划

**性质**：单独规划稿（先定地图，再渐进搬家；本文件不强制一次大迁移）  
**对齐**：`docs/ARCHITECTURE_PLAN_v1.md` §3 工作入口、§4.2 目录职责  
**目标**：产品一眼分清「看什么 / 做什么 / 运维什么」；代码一眼分清「领域 / 用例 / 适配 / 界面」

---

## 0. 一句话地图

| 层 | 问什么 | 主单位 |
| --- | --- | --- |
| 产品界面 | 用户今天该看哪一块 | 待办 · 核实 · 台账 · 工具 |
| 业务对象 | 系统在记什么 | 订单 · 商品 · 包裹 · 运输段 · 来源 |
| 代码目录 | 改动该落在哪 | domain · services · adapters · ui · docs |
| 文档目录 | 读哪份说明 | 架构 · 门禁 · 运维 · 本规划 |

---

## 1. 产品界面总分类（看板信息架构）

首页已改为**侧边栏切换**。侧栏为固定模板：`品牌 → 快捷入口 → 置顶 → 工作区 → 更多`（见 `SIDEBAR_TEMPLATE`）；工作区含待办 / 核实 / 物流动态检测 / 清单，更多含最近更新 / 录入与运维。主区一次只展示一个分区。

### 1.1 建议四大主分区（稳定不变）

| 代号 | 名称 | 用户问题 | 放入内容 | 默认 |
| --- | --- | --- | --- | --- |
| **A 行动** | 今日行动 | 我现在要处理什么？ | 今日待办、待核实（可合并为带 Tab 的一区） | 展开 |
| **B 台账** | 订单台账 | 货到哪了、有几单？ | 筛选 / 平台 / 搜索 / 清单 / 分页；点行进详情 | 展开 |
| **C 动态** | 最近动态 / 检测 | 刚发生了什么？动态是否卡住？ | **物流动态检测看板**（缺号 / 无轨迹 / 久未更新）+ 最近更新 | 检测默认展开；最近更新可折叠 |
| **D 工具** | 录入与运维 | 怎么灌数据、对账、导出？ | 邮件、导入、Notion、合箱分配、台账导出、供应商、审计 | 默认折叠 |

详情页不属于分区，是 **台账行的下钻**（运单详情 / 轨迹 / 字段锁）。

### 1.2 工具区内二级分类（折叠面板内再分组）

| 二级 | 用途 | 现有组件（示意） |
| --- | --- | --- |
| D1 录入 | 新建、粘贴、邮件拉取 | `AddOrderPanel` `MailSyncBar` `ManualImportPanel` |
| D2 迁移对账 | 切源、试算、导入批次 | `ImportCutoverBar` `LedgerTrialPanel` `NotionSyncBar` |
| D3 履约结构 | 合箱、拆箱、数量分配 | `ConsolidationTools` `AllocationTools` |
| D4 运维观察 | 导出、供应商、审计、日同步 | `LedgerExportBar` `ProviderStatusBar` `AuditRecentBar` `DailySyncBar` |

日同步也可钉在页眉旁（全局健康），不挤在 D1。

### 1.3 与架构文档的对应

| 架构 §3.1 | 本规划 |
| --- | --- |
| 今日待办 | A |
| 待核实 | A |
| 订单台账 | B（+ 详情下钻） |
| 同步状态（机器） | D4 / 页眉健康，不制造海量用户待办 |

### 1.4 清单行单位（避免「重复感」）

- **台账主列表推荐**：一行 = 一个订单；包裹在详情展开。  
- **现状**：一行 = 一个包裹（同订单多卡）。若保留包裹视图，筛选旁增加「按订单 / 按包裹」切换，计数与分页单位必须一致（见架构 §3.2）。  
- 同运单号关联必须去重（已实现 `linkPackage` 复用），避免假重复。

---

## 2. 业务对象总分类（领域目录）

稳定五类（架构 §5.1），规划上视为「概念目录」，不必等于表名：

1. **订单** — 购买与履约关系（外部订单号 + 内部 UUID）  
2. **商品明细** — 应交付品名与数量  
3. **包裹** — 某一时刻的物理包装  
4. **运输段** — 包裹上的一段承运移动（运单挂在段上）  
5. **来源与证据** — 邮件 / 导入 / 人工决定 / 核实项  

附属：**任务**（行动）、**同步作业**（机器）、**审计**（留痕）。

---

## 3. 代码目录总分类（目标树）

### 3.1 原则

- **只规划、渐进搬**：新文件先进对的桶；旧文件随改随迁。  
- **单向依赖**：`ui → api client → services → domain`；`adapters` 不写领域结论。  
- **扁平忌讳**：`src/components`、`src/lib`、`server/services` 继续无限平铺会再次糊成一团。

### 3.2 目标总目录

```text
shipment-status/
├── docs/                      # 文档总分类 → §4
├── src/
│   ├── app/                   # 壳：App、路由式详情切换、主题
│   ├── board/                 # B 台账：清单、筛选、搜索、分页
│   ├── action/                # A 行动：待办、核实队列卡片
│   ├── detail/                # 详情下钻：运单详情、轨迹面板、字段锁
│   ├── tools/                 # D 工具：录入 / 迁移 / 合箱 / 运维条
│   ├── domain/                # 纯规则（保持：不依赖 DB/HTTP）
│   ├── api/                   # 浏览器侧 HTTP DTO（现 src/lib/*Api.ts）
│   └── styles/                # index.css 等
├── server/
│   ├── http/                  # index 路由拆分入口（渐进）
│   ├── services/
│   │   ├── ledger/            # orders, allocations, consolidations, packageLegs…
│   │   ├── intake/            # mailIngest, reviewItems, importBatches…
│   │   ├── track/             # trackRefresh, webhook normalize…
│   │   └── ops/               # audit, boardHealth, observation, writeFreeze…
│   ├── adapters/              # 现 scripts/providers + notion/mail 客户端
│   ├── jobs/                  # syncRuns / syncJobs / deferredInbounds
│   └── db/                    # schema、migrate、lock、client
├── scripts/                   # 仅 CLI 入口，调用 server 能力
├── tests/                     # 与上镜像：domain / server / board …
└── p0/                        # 样本与场景（验收夹具，不进业务运行时）
```

### 3.3 现状 → 目标对照（搬家优先级）

| 现状 | 目标桶 | 优先级 |
| --- | --- | --- |
| `src/components/SummaryList` `FilterBar` `BoardSearch`… | `src/board/` | P1 UI |
| `TodayTasks` `ReviewQueue` | `src/action/` | P1 UI |
| `ShipmentDetail*` `*TrackPanel` `FieldLockNotes` | `src/detail/` | P1 UI |
| 工具条各 `*Bar` `*Tools` `AddOrderPanel` | `src/tools/{intake,migrate,fulfillment,ops}/` | P2 |
| `src/lib/*Api.ts` | `src/api/` | P2 |
| `src/lib/ticketTitle` `reviewCard`… | 纯展示 → 留 `src/lib` 或随 UI 桶；规则 → `domain` | 随改 |
| `server/services/orders.ts` 等台账 | `services/ledger/` | P2 |
| `mailIngest` `reviewItems` `import*` | `services/intake/` | P2 |
| `trackRefresh*` | `services/track/` | P2 |
| `scripts/providers` | `server/adapters/track/` | P2（架构已建议） |
| `notionClient` `notionSync` | `server/adapters/notion/` + `services` 编排 | P2 |

### 3.4 明确不放进业务树的

| 路径 | 角色 |
| --- | --- |
| `data/` `dist/` `node_modules/` | 运行产物 / 依赖 |
| `p0/samples` | 验收样本 |
| `.env*` | 密钥与环境，不进分类叙事 |

---

## 4. 文档总分类

| 目录/文件 | 读者 | 内容 |
| --- | --- | --- |
| `README.md` | 任何人 | 如何跑、主 API、供应商一览 |
| `AGENTS.md` | 代理/贡献者 | 仓库约定 |
| `docs/ARCHITECTURE*.md` | 设计 | 目标架构与实施方案 |
| `docs/G0`–`G5*.md` | 发布门禁 | 基线 → 导入 → 切源 → 同步 → 发布 |
| `docs/ACCEPTANCE_MATRIX.md` | 验收 | 能力对照 |
| `docs/DEV_LEDGER.md` | 开发 | 台账/字段备忘 |
| **`docs/TAXONOMY_PLAN.md`（本文）** | 产品+开发 | **总分类地图**；UI/代码/文档三套目录 |

建议在 `docs/README.md`（可后续补）做一页「文档目录」链到上表。

---

## 5. 落地节奏（只规划，不一次拆完）

| 阶段 | 做什么 | 完成标准 |
| --- | --- | --- |
| **T0 贴标签** | 首页四大分区用清晰 `section` 标题/锚点；工具内 D1–D4 小标题 | 用户不看代码也能说出四块 |
| **T1 列表单位** | 确认「按订单 / 按包裹」；去重与计数文案一致 | 不再误以为「同单重复」 |
| **T2 UI 分桶** | `components` 按 board/action/detail/tools 建子目录（可先只搬家不改逻辑） | 找组件 ≤2 次跳转 |
| **T3 服务分桶** | `server/services` 按 ledger/intake/track/ops 分子目录 | 新用例进错桶有 PR 检查语 |
| **T4 适配外提** | providers / notion / mail 进 `server/adapters` | scripts 只剩 CLI |

每阶段单独 PR；禁止「大挪移无行为变更」与功能改动混在同一提交。

---

## 6. 验收口令（规划是否够清晰）

1. 新人能否在 1 分钟内指出：改核实队列 → `action`；改清单列宽 → `board`；改关联订单 → `services/intake` 或 `ledger`？  
2. 用户能否用一句话描述首页四块？  
3. 文档是否只有一条「总分类」入口（本文），而不与 G 系列门禁文档抢职责？

---

## 7. 非目标

- 不在本规划内做微服务拆分或换框架。  
- 不把 Notion 升回主台账。  
- 不要求本周完成 T2–T4 物理搬家；**T0 标题分区可优先做**，收益最大、风险最低。
