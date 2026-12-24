# 物流看板 · 整体结构

个人跨境购物 / 转运进度看板。前端 Vite + React，后端 Node HTTP API + PGlite（Postgres 兼容），领域规则集中在 `src/domain`，外部对接邮件 / 物流聚合商。

> **总图先看 [`REQUIREMENTS_ARCHITECTURE_v3.md`](./REQUIREMENTS_ARCHITECTURE_v3.md)**（总架构图、功能总表、转卖进销存需求与口径、14 个模块与关系、数据模型、开发阶段；每次讨论新功能先更新那张图）；本文是逐版累积的实现细节手册。v1 阶段的目标设计见 [`ARCHITECTURE_PLAN_v1.md`](./ARCHITECTURE_PLAN_v1.md)（已大部分落地）；G0 核查见 [`G0_BASELINE.md`](./G0_BASELINE.md)；每次改动见 [`CHANGELOG.md`](./CHANGELOG.md)。

---

> **手机 / 窄屏（v2.24.0）**：`src/index.css` 末尾的「v2.24.0 手机 / 窄屏」段。≤ 640px 时 `.fwd-table`（我的转运、转运仓库）和 `.bill-fee-table` 改成卡片，每个 `<td>` 用 `data-label` 当小标题（没有 `data-label` 的格子占整行）；运输地图图例改为地图下方的静态块。`@media (pointer: coarse)` 放大文字按钮、勾选框的可点范围。窄屏覆盖规则要写在默认规则**后面**（`tests/mobileLayout.test.ts` 会检查供应商页）。

> **全局搜索（v2.25.0）**：`src/lib/globalSearch.ts`（纯函数 `globalSearch`：在页面已有的 `shipments` 和 `calendarIndexFor` 里分组找，带排序、`matchIds`、`markParts` 高亮、`matchNav`）；`components/GlobalSearch.tsx` 放在 `BoardTopBar` 的 `search` 位置（combobox + listbox，Ctrl/⌘K）；`components/SearchReturnBar.tsx` 由 `App.tsx` 的 `searchCtx` 决定显示（`openShipment` / `backFromDetail` 会清掉）。返回搜索结果用 `requestSearchOpen`（window 事件 `board-search-open`）让搜索框重新打开并选中原来那条；日历跳日用 `lib/calendarNav.ts`（`presetCalendarDay` / `takeCalendarDay`）。v2.63.1：运单结果的小方块用商品主图（`fetchMainThumbs`，查询键和主界面一样以 `MAIN_THUMBS_KEY` 开头，上传主图后一起失效），没图显示首字。

> **新增订单草稿（v2.25.1）**：`src/lib/addOrderDraft.ts` 把 `AddOrderPanel` 没提交的内容存进 sessionStorage（键 `wuliu-add-order-draft-v1:<headingId>`，有内容才存），`ToolsPage` / `LedgerPage` 用 `hasDraft` 决定回来时是否直接打开录入面板。

> **邮件接入（v2.27.0 在设置页填，v3.4.0 可接多个）**：授权码经 `secretBox` 加密，钥匙 `secret.key` 在设置文件旁边；设置里存一个邮箱列表，`syncMailInbox` 一个接一个读，各自报错和暂停；旧的单个邮箱自动变成第一个。加密、数据格式、去重规则、接口和邮箱服务商表见 [`MAIL.md`](./MAIL.md)。

> **转运标签（v2.44.0）**：规则在 `src/domain/shippingTags.ts`（`SHIPPING_PRESETS`、`parseKeywords`、`matchKeyword`、`shippingConflicts`），页面和服务端共用。表结构：`tags.preset / icon / keywords / auto_tag`，`order_tags.source`（manual / auto / dismissed，迁移 0019）。`server/services/tags.ts`：`tagIdsByOrder` 和计数都排除 dismissed；手动去掉一律记成 dismissed，手动加用 upsert 改回 manual；`autoTagOrders(db, orderIds | "all", onlyTags?)` 按订单明细（没取消的）商品名匹配，有任何行（含 dismissed）就不动，满 `ORDER_TAG_MAX` 不加；`addShippingPresets` 新建或关联同名标签。调用点：`POST /api/orders`、`POST /api/forwarding/add-package` 建好后、每日同步（汇率之后、镜像之前）、保存开启自动识别的规则时、`POST /api/tags/auto-apply`。预设图标以代码为准（`presetOf(preset).icon`）。冲突提示在 `ForwardingPage` 勾选条和 `ConsolidationPreviewPanel`，不影响能不能合箱。

> **转运仓库包裹明细（v2.65.0）**：`components/WarehousePackageList.tsx`（转运仓库右侧）。分组用 `warehousesApi.bucketsByWarehouse`（已入仓 / 待入仓 / 已出库 = `DEPARTED_STAGES` 国际运输、清关、国内派送；签收、取消不算），合计 `cnyTotal` 按订单去重、读 `Shipment.amountCnyValue`（`serverOrders` 从 `order.amountCny.cny` 转成数）。入仓日读 `["forwarding","inbound", ids]`（`GET /api/forwarding/inbound`），免费期 `freeDaysLeft` 复用 `domain/consolidationPreview.freeDeadline`（北京日期）。商品图 `["main-thumbs", orderIds]`；「展开轨迹」才取 `["order-detail", orderId]`（和订单抽屉共用缓存）的 `packageEvents`。仓库表一格 `WarehouseCounts`。我的转运行里仓库名 `.fwd-wh-link` → `presetWarehouseSelected` + `onOpenWarehouses`；添加包裹抽屉用 ref 记住自动预选的值，只在仓库框空着或还是自动值时换，`onNewWarehouse` → `presetWarehouseNew`。

> **转运与合箱（v2.43.0）**：`src/domain/consolidationPreview.ts` 新增 `consolidateGate`（勾选条用，只报第一条原因：票数 → 未入仓阶段 → 跨转运商 → 没记仓库 → 跨仓库；预览页仍用 `buildPreview`）。仓库 → 我的转运用 `forwardingApi.presetForwardingView({tab, warehouseId, stage, fromWarehouse})`，返回用 `warehousesApi.presetWarehouseSelected(id)`；两者都只取一次。`stageForWarehouseView` 让「查看在仓包裹」的票数和仓库表一致。`ForwardingPage` 的筛选多了 `warehouse`（"" / `__none` / 仓库 id）和 `back`，`reset()` 换筛选时清空勾选；勾选条移到表格框外面，`position: sticky; bottom` 浮在底部。App 给 ForwardingPage 传 `onOpenWarehouses`。

> **清单表格（v2.42.0）**：`src/components/LedgerTable.tsx` 用 `<table>`，表头和「复选框 + 商品」列用 `position: sticky`，外面套 `.ledger-table-wrap`（`overflow: auto`，高度跟窗口）。纯函数在 `src/lib/ledgerTable.ts`：`LEDGER_COLUMNS` / `readLedgerColumns` / `writeLedgerColumns`（本机键 `wuliu-ledger-cols-v1`）、`trackLegs`（按看板列粗分国际段 / 国内段）、`intlNumbersOf`、`toggleAllOnPage`、`pageSelectionState`、`anchorOf`。`LedgerPage` 里的已选状态带一个 key（筛选 + 平台 + 标签 + 搜索 + 页码），key 变了就当没选。行点击先把焦点给本行的 `.summary-link` 再开 `OrderDrawer`，抽屉关掉时焦点还给原行。复制用 `aboutApi.copyText`。

> **侧栏分组（v2.41.0）**：`src/lib/boardNav.ts` 的 `SIDEBAR_GROUPS`（work / logistics / money / admin）管侧栏分组；`groupItemsWithoutPinned` 去掉已置顶的，`isGroupOpen` 决定展开（当前页 > `wuliu-sidebar-sections-v1` 记住的 > 默认）。`BoardSidebar` 收 `collapsed` / `onToggleCollapse`（App 传 `nav.sidebarCollapsed` / `nav.toggleSidebar`）；手机宽度用 `useSyncExternalStore` 监听 `(max-width: 900px)`，那时不进图标栏。收起时的提示用 `createPortal` 放到 `body`（侧栏 `overflow: hidden` 会裁掉）。CSS：`.app-shell[data-sidebar-collapsed]` 在桌面变 60 px 列。

> **运单详情 · 优先跟进（v2.40.0）**：`DetailTimeOverview`在详情头部画 5 格时间概览，最近同步 / 最后轨迹取 `fetchPackageTrackMeta`，首条轨迹由 `ShipmentDetailPage` 从时间线算出最早一条。`DetailStitchBody` 的时间线改用 `groupTimeline`（按北京日期分组、`gapToOlder` 间隔、`--:--` 的「时间不详」组）。纯函数在 `src/lib/detailTimes.ts`：`weekdayOfDay`、`shanghaiParts`、`mdTime`、`gapText`、`etaCountdown`、`groupTimeline`、`STALE_HIGHLIGHT_HOURS = 48`。`ProductImagesCard` 默认渲染缩略图条（`localStorage` 键 `wuliu-detail-images-open-v1`），对话框和大图两种状态共用。

> **主界面 · 聚焦跟进（v2.39.0）**：`HomeFlowBoard` 重写成摘要条（`SummaryPanel`，一次只展开一种）+ 可伸缩五列看板（`HomeColumn`，收起时渲染 `.home-kanban-strip` 竖条）+ 快速抽屉（`HomeQuickDrawer`，复用 `.od-layer` / `.od-drawer` 外壳，Esc 关闭后按 `data-page-id` 把焦点还给卡片）。纯函数在 `src/lib/homeFocus.ts`：`lastTrackParts` / `lastTrackLine`（北京时间）、`etaShort`、`shanghaiWeek`、`weekArrivals`、`staleShipments`、列记忆 `readColumnPrefs` / `writeColumnPrefs`（`localStorage` 键 `wuliu-home-cols-v1`，没点过的空列收起）、`expandAll`。「只看停更」存 `sessionStorage`。缩略图和我的转运共用 `fetchMainThumbs`。`App` 给它 `tasks`、`reviewItems` 和 `onOpenMap`（`presetMapPackage`）。同步条 `DailySyncBar compact` 改成一行，相对时间用 `formatRelativeZh`。

> **邮件自动 / 手动（v2.38.0）**：`app-settings.json` 的 `mailAuto`（`appSettings.ts`，默认 true，只有 `false` 关）；`runDailySync` 在 `mode !== "manual"` 且 `mailAuto` 为 false 时跳过邮件这一步（记「邮件手动模式，跳过」，不写 `mail_sync`）。`settingsPayload().mail.auto`，`PUT /api/settings/mail-auto`（审计 `settings.mail_auto`）。页面：`DataIntake` 卡片 2 的「自动 / 手动」和「立即拉取新邮件」（`pullMail({ window: null })`，结果用 `mailPullSummary`，之后刷新 `mailStateKey` 和看板）。

> **标签与分类（v2.37.0）**：新表 `tags`（`name`、`name_key` = NFKC + 去空白 + 小写，唯一索引防重名；`color` 存色板名，见 `src/domain/tags.ts`；`sort_order`）和 `order_tags`（`order_id`、`tag_id` 复合主键，两边级联删除），迁移 `0018`，并给 `order_tags` 挂上 `order_list_note_child` 触发器（v2.1.0 的增量列表）。`server/services/tags.ts`：`listTags`（带使用单数）、`tagIdsByOrder`（按标签顺序）、`createTag`（不给颜色时 `nextTagColor` 挑还没人用的）、`updateTag`、`reorderTags`、`deleteTag`、`setOrderTags`（整单替换）、`applyTag`（批量打 / 去，一单满 8 个跳过），全部写审计。`buildOrderList` / `getOrder` 多返回 `tagIds`（只给 id，名字和颜色由 `GET /api/tags` 给，改名不用重读订单）。路由 `server/routes/tags.ts`（排序用 `POST /api/tags/reorder`，不和 `PUT /api/tags/:id` 抢路径）。备份（`ledgerBackup` 加 `tags` / `orderTags`）和「最近删除」快照（`TABLES.orderTags`，恢复时丢掉期间已删的标签）。页面：`src/lib/tagsApi.ts`（接口 + `useTags`，react-query 键 `["tags"]`），纯函数 `src/lib/shipmentTags.ts`（`attachTags` 在 `App` 里把名字颜色挂到 `Shipment.tags`，没标签的运单对象不变；`tagText` 进 `boardSearch` / `globalSearch` / 我的转运搜索；`tagOptions`、`matchesTagFilter`）。组件：`TagSettings`（设置卡片 `tags`）、`OrderTagPicker`（订单抽屉、运单详情）、`TagChips`、`TagFilter`（清单「更多筛选」，`useLedgerView` 的 `tag`）；我的转运的标签下拉和「🏷 打标签」在 `ForwardingPage`。颜色在 `index.css` 用 `[data-color] { --tc }` + `color-mix` 随主题。

> **AI 小结、建议、定价（v3.2.0）**：规则在 `shared/domain/stockInsights.ts`（利润排名、压货、定价）和 `aiSummary.ts`（到点判断、规则版正文、核对数字）。`services/ai/stockData.ts` 从 `loadStock` 取数；`summary.ts` 的 `buildFacts` 先算好数字，`factsForModel` 按隐私设置去掉商品名或金额再交给模型，`checkReply` 逐个核对数字，不过就存规则版。`startSummaryScheduler` 每 10 分钟看一次有没有到点的，同一份只写一次（`ai_summaries` 按 `kind + period` 唯一）。`stockTools.ts` 是对话用的只读工具，结果是表格加出处（`AiCite`），发给模型的只有「卖出 1」这样的代号。接口在 `routes/aiStock.ts`，都没有 `helper: true`，帮手一律 403。

> **外网访问（v3.2.0）**：`server/forwarded.ts` 从代理加的请求头认出经代理进来的请求；`auth.ts` 的 `insecureRemote` 拒绝从外网来的 http；代理没带 `X-Forwarded-Proto`、来访地址和 Host（`isInsideHost`）又都不是内网的，当 http 处理（v3.2.1）。`checkGuess` 按来访地址限流并给所有经代理的加一个总上限。请求头只用来让检查更严，伪造没有好处。没设访问密码时，经代理的、或 Host 不是本机名字的都拒绝。设置页的四项检查在 `src/lib/remoteAccess.ts`。

> **待办对接（v3.2.0）**：`services/taskSync/`：`types.ts` 是每家都要做的四件事（列没完成的、看一条、改完成、改截止），`feishu.ts`、`notion.ts`、`googleTasks.ts` 各一份；`sync.ts` 用 `task_externals`（迁移 `0030`）里上次两边一致的样子判断是谁改的，先读外面、一个事务写看板、最后写外面，每写成一条记一条。密钥和授权在数据文件夹的 `task-sync.json`，用 `secret.key` 加密。定时间隔 `TASK_SYNC_MINUTES`（默认 10，0 关闭），看板改动后 10 秒写出去。Notion 的日期是一段时用结束那天当截止，`setDue` 先读一次再写，只挪结束那天（`movedDue`，v3.2.1）；完成栏依次认「状态」、叫「完成」的勾选框、有「完成」选项的单选、别的勾选框。恢复过旧备份时按 `mark`（迁移 `0031`）认出来，第一轮只读不写。

> **数据库占用和备份检查（v3.1.0）**：`server/db/dataDirLock.ts`（和 `scripts/lib/dataDirLock.mjs` 同一套）用硬链接建锁，已有文件就失败；锁过期时先建一个由旧锁内容决定名字的 `.claim` 文件抢到清理资格，核对内容没变才删，再重新抢（v3.1.1）。`snapshotGzip` 先 `CHECKPOINT` 再导出。`runBackup` 写好临时文件后用 `scripts/check-backup.mjs`（单独进程）在内存里打开、逐表读一遍，通过才改成正式名字、清旧备份；失败的原因进 `autoBackupProblem()`，和异地备份的提醒共用主界面那一条。

> **进销存（v3.1.0）**：表在迁移 `0028`，只有 `server/services/stock/` 和 `services/sales/` 写。`stock/reconcile.ts` 的 `ensureStock` 在读写库存前对账（按 `writeEpoch` + 北京日期判断要不要跑，排队执行，不能在事务里调）：生成 / 去掉件，投影位置、包裹和成本，把发货满 N 天的卖出转已实现。`stock/view.ts` 的 `loadStock` 把全部件读进内存并按同样的键缓存，`queryStock`、`boardToday`、`salesSummary`、`orderCostsOf` 都从它算；「分别卖出」（v3.6.0）走 `sales.ts` 的 `createSales`，整批一个事务，规则在 `shared/domain/batchSell.ts`。利润不入库，用 `shared/domain/costing.ts` 的 `saleProfit` 现算。动作在 `stock/actions.ts` 和 `sales/sales.ts`，导入在 `sales/import.ts`（规则 `shared/domain/salesImport.ts`）。改订单的「补填金额」「按邮件改」在 `services/orders/fillAmounts.ts`、`orders/mailCheck.ts`；v3.5.0 一次补一批：`GET /api/stock/unpriced` + `FillPricesDrawer`，粘贴的订单页文字由 `shared/domain/orderPaste.ts` 在浏览器里认。前端 `src/pages/StockPage.tsx`、`SalesPage.tsx`、`components/HomeToday.tsx`，抽屉都由 `components/stock/useTrade.tsx` 打开，接口在 `src/lib/stockApi.ts`（写完让 `TRADE_KEY` 失效）。

> **数据整理（v3.7.0）**：`services/tidy.ts` 的 `PARTS` 按先后列出每一项怎么数，只数不写，按 `writeEpoch` 缓存；前端 `TidyPanel`，窗口仍由 `useTrade` 打开。同一单怎么认在 `shared/domain/sameOrder.ts`，建单、改单号、核实队列都用它。合并在 `services/orders/merge.ts`（一个事务，期间 `withStockPaused` 停对账）：件由 `mergeUnits` 排位置，放不下就不合；同单号的包裹在 `mergePackages`；搬了什么记进最近删除的 `payload.merged`，恢复时 `unmerge.ts` 倒着搬回。改合并要跑 `mergeOrdersFuzz.test.ts`（随机造单、合并、恢复、逐表比；`MERGE_FUZZ_ROUNDS` 加轮数）。写法统一：`shared/domain/names.ts` + `services/tidyNames.ts`，写库前过 `savedNames.ts`。邮件里的钱：`shared/domain/money.ts` 读，`mailIngest/amounts.ts` 填空着的；转运商的信 `forwarderMail.ts` 读，`services/forwarderFees.ts` 对包裹、点了才记。

> **卖出表格导入的规则（v3.1.0）**：一次最多 1000 行，全部成功或全部不写（约 6 秒，期间别的请求要等）。同一渠道同一订单号再导是更新；同一商家编码先进先出；人手改过的金额不覆盖；已退货、已取消的不倒回；发过货又退款的，要勾「货已收到」才记成退货；一单几行金额都相同时当成整单金额，只算一次。渠道费率空着时手续费按 0 记并提醒；渠道只停用不删除，增改限管理员。淘宝、京东的列名还没用真实导出文件核对过，对不上可以在「销售渠道」里改。

> **帮手（v3.1.0）**：路由要写 `helper: true` 帮手才能调，其余 403；`stock/redact.ts` 在转 JSON 前按字段名去掉成本和利润，读缓存的键带角色。`tests/server/helperRedaction.test.ts` 遍历路由表核对。前端登录后按 `src/helper/role.ts` 走 `HelperShell`，页面用 lazy 引入。帮手账号存成 `disabled = true` + `helper_active`，旧版本里登录不了。认不出的角色不能登录。新接口标了 `helper: true`，要在 `helperRedaction.test.ts` 的 `CASES` 里登记怎么请求（固定地址、不带参数的 GET 不用）。卖出备注帮手看得到，别写成本。

> **邮件逐件读（v3.1.0）**：`shared/domain/mailItems.ts` 的 `readMailLines` 逐行读「* 名字 / 数量 / 价格」，合并同名同价的行，按订单合计判断写的是单价还是小计；`findQuantity` 只认「数量:」标签和单独的 `×N`。`applyMailExtractUpdate` 用 `sameItem` 对上已有的行，只补空的单价和总额。

> **品牌（v3.1.0）**：规则在 `shared/domain/brand.ts`（认品牌、名字比较、压货天数取哪个），常见品牌对照在 `brandList.ts`。`services/brands.ts` 的 `assignBrands` 在 `ensureStock` 对账后跑，按「`product_brands` 里手动定过的 → 自动认」填 `stock_units.brand_id`，只写有变化的；认过的商品名记在内存里，品牌没变不重认。`brands`、`product_brands` 和 `stock_units.brand_id / brand_source` 只有它写。

> **容错搜索（v2.36.0）**：`src/lib/fuzzyMatch.ts`（纯函数）：`normText`（NFKC + 小写 + 空白合并，按原文缓存，纯 ASCII 跳过 NFKC）、`normNumber`（再去空格横线斜杠点）、`queryWords` / `allWordsMatch`（几个词都要对上，每个词可直接包含、单号式包含或拼音）、`typoBudget`（容几处错：汉字 3–6 个 1、≥7 个 2；字母 5–7 个 1、≥8 个 2；单号 8–15 位 1、≥16 位 2）、`substringDistance`（近似子串的 OSA 距离，相邻颠倒算一处，超过上限提前停）、`typoMatches` / `typoNumberMatches`（单号两边 O→0、I/L→1，先按缺字数快速排除）。接入：`globalSearch`（rank 6 = 几个词，rank 7 `RANK_TYPO` = 相近，只在前几档不够 `SHOW_SHIPMENTS` 时找；订单一个都没对上时找相近，`typo: true`；`markParts` 每个词都加粗）、`boardSearch.splitByOwnFields`（返回多了 `typo`，没对上时才给相近结果，`useLedgerView` 透出给 `LedgerPage` 提示）、`ForwardingPage`（同样的三档 + 拼音）。`usePinyinVersion` 在几个词中有一个像拼音时也加载字典。

> **我的转运 · 合箱预览（v2.35.0）**：新表 `package_inbound`（迁移 `0017`，`package_id` 主键、随包裹级联删除；`weight_kg numeric(9,3)`、`inbound_at`）。`server/services/packageInbound.ts`：`listPackageInbound` 手填优先，没填入仓时间就取轨迹里最早一条 `mapProviderStatusToStage(summary) === "at_warehouse"` 的事件（`inboundFrom: "manual" | "events"`）；`setPackageInbound` 两项都清空时删行，写审计 `package.inbound_set`。接口：`GET /api/forwarding/inbound?ids=`（最多 200 个）、`PUT /api/forwarding/:id/inbound`。备份（`ledgerBackup`）和「最近删除」（`trash` 快照）都带上这张表。页面：纯函数 `src/domain/consolidationPreview.ts`（合箱条件、重量合计、免费期 = 入仓日（上海日期）+ 仓库 `freeDays`、预览单号、复制文字），`src/components/ConsolidationPreviewPanel.tsx` 由 `ForwardingPage` 的选择条打开；v3.0.0-alpha.6 起确认就是真合箱（`createBox`），不再生成模拟单号。 v2.50.0 运费试算：仓库 `forwarding_warehouses.rate`（jsonb，迁移 `0021`；`{currency, firstKg, firstFee, stepKg, stepFee, serviceFee}`，null = 没设），规则和计算在 `src/domain/shippingRate.ts`（服务端 `readRate` 校验，页面 `estimateConsolidation` 比较合箱和分开寄）；预览用第一票对上的仓库的规则，没设时 `onOpenWarehouse` 跳到那个仓库。

> **强调色上的文字（v2.50.0）**：`index.css` 里实底 `var(--accent)` 背景上的文字一律用 `var(--on-accent)`（浅色主题 `#fff`，石墨夜间 `#0c2620`，因为它的强调色是浅薄荷绿）；`tests/cssBalance.test.ts` 会拦写死的白字。报错红字用 `var(--danger)`。

> **UPS Ground Saver / USPS 条码单号（v2.34.1）**：`src/domain/uspsImpb.ts` 认 92–95 开头的 22 / 26 位 IMpb（可带 `420 + 邮编` 前缀、四位一组），按 USPS mod-10 校验位核对。`src/lib/tracking.ts` 和 `scripts/track-helpers.mjs`（Node 侧，同一份规则手抄）都把它识别为 `UPS（USPS 派送）`（可信度 medium）；v2.48.0 起 12 位纯数字按校验位区分ヤマト運輸（前 11 位 mod 7）和 FedEx（权重 1、3、7 mod 11），只有黑猫对得上才认黑猫（`yamatoCheckOk` / `fedex12CheckOk`，两份规则同步改）；`extract.ts`、`pasteParse.collectTrackingNos`、`reviewProposed` 也认。查询供应商：名字不是代码，TrackingMore / 快递100 / 快递鸟 / Ship24 自行识别，AfterShip 映射到 `usps`。 v3.0.0-alpha.6 起规则合并到 `shared/domain/tracking.ts`，`scripts/track-helpers.mjs` 已删除。
>
> **承运商可能填错（v2.63.0）**：`src/lib/carrierCheck.ts` 的 `carrierMismatch(承运商, 单号)` 把承运商归类（规则顺序同 `scripts/providers/carrierCodes.mjs`），只在单号特征明确时给建议（12 位黑猫 / FedEx 校验位互斥、`1Z`、`SF`、IMpb、国际邮件 S10 只对快递公司）。运单详情 `CarrierMismatchNote`（「改成 X 并同步」= `POST /api/packages/:id/tracking` + `/refresh`；「忽略」按包裹 + 承运商归类 + 单号记在 localStorage）和 `TrackWatchBoard` 承运商栏用它。详情用 `Shipment.carrierName`（包裹原样的承运商；`carrier` 是「承运商 · 单号」显示串）。
>
> **邮件拉取范围 · 日历选择（v2.34.0）**：`src/domain/mailWindow.ts`（纯函数，页面和服务端共用）把拉取范围表示成两个上海时间 `YYYY-MM-DDTHH:mm`（起止都含），负责快捷范围、90 天上限（`checkWindow`）、改为最近 90 天、`splitWindow` 分次拉取和文字。`POST /api/mail/sync` 新增 `range: "window"` + `from / to`（超 90 天、未来日期、起晚于止回 400）；`syncMailInbox` 用放宽一天的 IMAP `SINCE / BEFORE` 搜索，再按每封邮件的时间精确到分钟筛掉范围外的（计入 `outside`），而且**不移动「自上次拉取以来」的检查点**。`POST /api/mail/count` 登录后只做 SEARCH 估算封数（按范围缓存 1 分钟）；`GET /api/mail/days` 按上海日期统计 `source_records` 里非手动、未判为无关的邮件，给日历画圆点。页面：`src/components/MailRangePicker.tsx`，偏好仍存 `wuliu-mail-pull-v1`（旧的 `range: "7d" / "30d"` 自动沿用）。
>
> **粘贴截图识别（v2.33.0，本机识别）**：`src/lib/ocr.ts` 懒加载 tesseract.js（`chi_sim+jpn+eng`，只用 LSTM），`workerPath / corePath / langPath` 全部指向看板自己的 `/ocr/<版本>/`（`server/ocrAssets.ts` 列出文件；`vite.config.ts` 的 `ocrAssetsPlugin` 开发时从 node_modules 提供、构建时拷进 `dist/ocr/`），不连 CDN；截图先放大到长边约 2400 px 再识别，返回每行文字 / 可信度 / 位置。`src/lib/ocrFields.ts`（纯函数）清理识别文字并挑出订单号 / 物品名称 / 金额 / 运单号 / 购物平台，可信度 ≥85 高、≥65 中、其余低；平台可按亚马逊订单号 + 币种推断（标 inferred）。`src/components/ScreenshotOcr.tsx` 显示截图标框和结果，`AddOrderPanel.handleOcrFill` 填入手动填写或直接 `confirmCreate(override)`，截图作为 `order_shot` 走 v2.32.0 的图片上传。
>
> **新增订单 · 插入图片（v2.32.0）**：`src/lib/orderImageDraft.ts`（`admitFiles` 格式 / 10 MB / 重复 / 9 张上限，`guessKind`，`mainKeyOf` 第一张商品图，`moveItem`，模块内按表单存一份，切页面不丢、刷新清空）+ `src/components/OrderImagePicker.tsx`（拖入、选择、`capture` 拍照、整页粘贴；`prepareImage(file, ORDER_EDGE=1600)` 在本机压缩，HEIC 由浏览器解码后重编码）。`AddOrderPanel` 在 `onConfirm` 拿到 `orderId / orderItemId / packageId`（`useOrderActions.createOrder` 返回）后逐张 `uploadImage`，失败的留着「重试上传」。服务端 `IMAGE_KINDS` 加 `label / order_shot / other`（只有 inbound / delivery 必须有包裹）；运单详情 `ProductImagesCard` 第 4 个标签「单据」。
>
> **删除运单 · 最近删除（v2.31.0）**：`server/services/trash.ts`——`deleteShipments` 把一张卡片（订单 O 的包裹 P）牵涉的原行（orders / order_items / notion_mirrors / packages / package_legs / order_packages / order_item_allocations / consolidation_packages / package_forwarding / events / tasks / task_links / media_images，bytea 转 base64）存进 `deleted_shipments.payload` 后真删；O 没有别的包裹时 O 一起删（`orderDeleted`），P 还挂在别的订单上时只解除关联。`restoreTrash` 按原 id 插回（带订单的条目先恢复，包裹条目缺订单时自动带上同单那条；合并键冲突则不恢复并说明）。`purgeTrash`（永久删除 / 清空 / 到期，`startTrashPurger` 启动时和每 6 小时）清掉 payload，`keepBill` 的已删订单留空壳（state=purged）给 `bill.ts` 的 `billKeptOrders`，账单标 `deleted`。所有读法（清单、日历、地图、待办、账单）不用加过滤；`order_list_changes` 触发器照常记删除 / 插回。路由 `server/routes/trash.ts`；前端 `src/lib/trashApi.ts`、`DeleteShipmentsDialog`、`MoreMenu`、`TrashSettings`，`useOrderActions.deleteShipments / restoreDeleted / markDelivered`（提示条 `durationMs` 10 秒撤销）。备份包含 `deletedShipments`。
>
> **拼音 / 首字母搜索（v2.30.0）**：`src/lib/pinyinMatch.ts`——`isPinyinQuery`（纯字母 ≥ 2）、`loadPinyin`（动态 `import("pinyin-pro")`，单独的包，首次输入纯字母时才下载）、`usePinyinVersion`（加载好后版本号变，放进 `GlobalSearch` / `useLedgerView` 的 useMemo 依赖）、`pinyinKeys`（全拼 + 首字母，按文字缓存）、`pinyinMatches`。`globalSearch` 的运单第 5 档、订单、日历，`boardSearch.splitByOwnFields` 的文字搜索（直接包含在前）都用它。

> **清单搜索分「自己的 / 提到的」（v2.29.0）**：`boardSearch.ts` 的 `isNumberQuery`（去空格横线后字母数字、带数字、≥ 4 位）和 `splitByOwnFields`（own = 运单号 / 订单号 / 商品名规范化后包含；mentions = 只在其他字段里）；`useLedgerView` 返回 `visible`（own，没有 own 时是 mentions）、`mentions`、`mentionsOnly`，`LedgerPage` 把 mentions 放进折叠的 `.ledger-mentions`（最多 20 票）。

> **清单搜索完全一致（v2.26.0）**：`src/lib/boardSearch.ts` 的 `exactTrackingMatches` / `exactFirst`；`useLedgerView` 返回 `exact`（不受状态 / 平台筛选影响），`BoardSearch` 显示「打开运单」并接管 Enter。

## 1. 运行时一览

```text
浏览器
  └─ Vite 开发服 :43123  (React UI)
       └─ /api/* 代理 ──► Node API :43125
                            ├─ PGlite (data/pglite)
                            ├─ IMAP 邮件拉取 (可选)
                            ├─ 异地备份：网盘同步文件夹 / NAS，只放加密文件 (可选，最多两处)
                            └─ 物流供应商适配层 (mock / 17TRACK / TrackingMore / Ship24 / 快递100)
```

| 进程 | 端口 | 职责 |
|------|------|------|
| `vite` | 43123 | 静态页 + HMR；把 `/api/*` 原样（保留 Host）转到 API；同样执行请求防护 |
| `tsx server/index.ts` | 43125 | 订单 / 任务 / 核实 / 邮件 / 轨迹；进程内定时：日同步、每日备份（含异地） |

个人日常：双击 `启动看板.bat`（或 `npm run launch`）→ `scripts/launch.mjs`：已在运行就只开浏览器；依赖缺失或是别的系统装的就 `npm install`；`src/` 比 `dist/` 新就 `vite build`；然后单进程托管 `dist/` 并打开浏览器。`创建桌面快捷方式.bat` 在桌面放一个「物流看板」快捷方式。v2.62.0 起快捷方式带 `--background`：窗口里只做上面的检查，然后用一个隐藏、独立的启动器进程（`BOARD_BACKGROUND=1`，输出写 `data/launcher.log`）托管服务端，看板能打开后窗口退出；后台启动器照样处理页面发起的重启（75）和升级（76）。设置 →「关于与诊断」的「关闭看板」调 `POST /api/shutdown`（`lifecycle.scheduleStop`，只在 `BOARD_SUPERVISED` 时有效），服务端以 0 退出，启动器随之退出。

正式运行：`npm run start`（构建后单进程托管 `dist/`），或 `docker compose up -d`（`Dockerfile` 两段构建：构建段跑 `npm run build`，运行段只装生产依赖，用 `node --experimental-transform-types server/index.ts` 启动；`data/`、`backups/` 挂卷）。

常用命令：

```bash
npm run dev          # 同时起 web + api
npm run server       # 仅 API
npm run db:migrate   # 初始化/迁移 PGlite
npm test             # vitest
```

---

## 2. 目录树（逻辑分层）

```text
shipment-status/
├── src/                     # 前端
│   ├── App.tsx              # 看板外壳：侧栏 / 顶栏 / 按当前视图挂页面（约 240 行）
│   ├── main.tsx             # QueryClientProvider + 主题
│   ├── types.ts             # UI 侧 Shipment / Filter 等
│   ├── queries/             # 数据层：TanStack Query（健康 / 订单 / 待办 / 核实）
│   ├── app/                 # 看板级 hooks：导航与历史、清单筛选、订单动作与提示
│   ├── pages/               # 较大的视图：清单、录入与运维、运单详情
│   ├── components/          # 面板与小组件
│   ├── lib/                 # API 客户端、展示策略
│   └── domain/              # 纯领域逻辑（前后端共用）
├── shared/                  # v3 起前后端共用的纯逻辑：domain/amazonSite（亚马逊站点识别）· domain/money（金额解析）
├── server/                  # 后端
│   ├── index.ts             # 进程装配：安全头 → 防护 → 登录 → 鉴权 → 停写 → 路由表 → 静态 → 轮询
│   ├── requestGuard.ts      # Host 白名单（本机名 / IP 地址 / API_ALLOWED_HOSTS）/ 跨站写拦截 / 请求体上限
│   ├── auth.ts              # 访问检查：会话 cookie 或密码请求头（tokensMatch：常数时间比对）
│   ├── session.ts           # 登录 / 退出（/api/session）：限流、慢回、记日志
│   ├── sessionCookie.ts     # 会话 cookie：HMAC 签名、HttpOnly、SameSite=Strict，服务端不存状态；成员会话带成员 ID 和密码版本
│   ├── identity.ts          # 这次请求是谁（本机 / 管理员 / 成员）：AsyncLocalStorage，currentActor() 写进操作记录；前端 `GET /api/me` 取同一身份，侧栏显示名与操作记录一致（管理员显示「管理员」，成员显示服务端名字）
│   ├── memberCache.ts       # 成员表的内存副本，每个请求校验会话用（停用、改密码立即生效）
│   ├── passwordHash.ts      # 成员密码：scrypt 加盐
│   ├── http/                # router（路由表与分发）· respond（send / sendPrepared / sendJsonText / readBody；v2.17.4 起 ≥ 64 KB 的 gzip 在线程池里做，`isResponding` 让路由当它已回应）· jsonSlices（`stringifyInSlices`：分段转 JSON，结果和 JSON.stringify 一样，台账导出用）· activity（v2.17.3 最近一次有人用的请求，自动备份挑安静时用）· readCache（按写入计数缓存 GET /api/orders、v2.17.1 起 GET /api/forwarding，并发合并；`RawJson` 直接回拼好的文本；读查询要以 SELECT 开头才不算写）· orderListWarmer（启动后、写入安静后预热看板列表）
│   ├── routes/              # 按业务的接口：ops mail track orders packages tasks review ledger sync members
│   ├── loadEnv.ts
│   ├── db/                  # schema / client / migrate（编号迁移）/ writeEpoch（写入计数：包住 PGlite 的 query / exec / transaction，供读缓存判断数据变没变）
│   └── services/            # 业务服务（orders/、mailIngest/ 为拆分后的子模块）
├── scripts/                 # CLI：邮件同步、Notion、备份；providers/ 供应商适配
│   └── providers/           # 物流供应商适配
├── tests/                   # vitest（domain / server / UI lib）
├── p0/                      # 邮件样本与期望抽取（评测集）
├── docs/                    # 文档
├── vite.config.ts           # 端口、单条 /api 代理、allowedHosts、请求防护
├── .github/workflows/       # ci.yml（Linux：lint · tsc -b · vite build · vitest）· windows.yml（test:windows + 发布冒烟）；v2.66.4 起都只手动触发
└── package.json
```

---

## 3. 前端结构

### 3.0 数据层与拆分（方案 12）

- `src/queries/boardData.ts`：一个 `QueryClient`（`createBoardQueryClient`：重试 1 次、间隔 0.8 s，不在切回窗口时重拉，`staleTime` 30 s）。`useBoardData()` 提供 `apiOnline`、订单、待办、核实队列和 `loadError`；订单 / 待办 / 核实在 API 在线时才拉。
- 刷新都走 `boardDataActions(queryClient)`：`patchOrders(ids)`（只拉改动的订单并原位换进缓存）、`patchOrdersForPackage`（一个包裹在多单时一起换）、`refreshOrders/Tasks/Review/All`、`refreshAfterReview(hint)`、`recheckHealth()`。它只接收 `QueryClient`，测试里不需要 React（`tests/boardData.test.ts`）。
- 按钮光标（v2.17.5）：灰掉的 `.btn-primary` 用 `not-allowed`，处理中的按钮（`aria-busy="true"`）用 `progress`；不用 `cursor: wait`（`tests/disabledCursor.test.ts` 把关）。
- `src/app/`：`useBoardNav`（在哪一页、侧栏、滚动位置、`/` 搜索快捷键。v3.4.0 起每去一处写一条浏览器历史 `history.state.board`，顶栏箭头、浏览器后退、鼠标侧键、手机返回手势走同一条路；算法在 `lib/boardPlace.ts`）、`KeepPage`（v3.4.0 去过的页面用 React `<Activity>` 藏在后台，规则见下）、`useLedgerView`（清单的状态筛选 / 平台 / 搜索 / 页码；放在页面之上，进详情再返回不丢筛选和页码；页码在 setter 里重置，不靠 effect；v2.17.2 起不在清单页时吃 `useDeferredValue` 延后的运单列表，「最近更新」同理）、`useOrderActions`（完成 / 撤销 / 确认履约 / 新建订单，忙碌键和底部提示）。
  - **页面留在后台的规则（v3.4.0）**：最多 6 页（`KEEP_PAGES`），主界面总留着，隔天的重新打开，详情只留最近一单；回来时订单、待办、核实超过 30 秒没读就重读（`refreshStale`）。藏起来时 effect 会清理、回来再跑一遍，写页面要注意：
    - 按 props 重置状态、自动填值、自动查询的，记住上次是为谁做的，同一个就跳过（参考 `ShipmentEditPanel` 的 `loadedFor`）。
    - 清理时回收的预览地址回来要重做（参考 `AddImagesDialog`）；下载队列要能停（`runQueue` 的 `alive`）。
    - `showModal` 的窗口和全屏藏不掉，离开时要真的关（`lib/pageHidden.ts`）。
    - 抽屉、窗口画在 `.app-main` 里，别挂到 body：侧栏叠在 `.app-main` 上面，开着也能点（v3.4.2）。
    - 查有没有开着的对话框用 `lib/dialogOpen.ts`，「现在几点」用 `lib/useNow.ts`。
  - **带着目标跳过去**：`presetStock`、`presetSettingsSection` 这类函数里要调 `markFreshPage(页面)`，不然留在后台的那一页不会按新的目标显示。
- `src/pages/`：`LedgerPage`（清单）、`ToolsPage`（录入与运维）、`DetailView`（运单详情 + 轨迹 / 加包裹面板）。主界面、待办、核实、检测、最近更新是现成组件，直接在 `App.tsx` 里按视图挂载。
- 运维面板的读取（同步状态、邮箱状态、Notion 导入计数、审计、迁移批次、原文）也走 `useQuery`，key 在 `boardKeys` 里；主界面同步条用 `refetchInterval` 每 2 分钟、切回标签页时再读一次。写操作（同步、导入、合箱等）仍由面板自己调接口，之后通过 `refreshAll` / `refreshOrders` 刷新看板缓存。
- 约定：不在 effect 里同步 setState（oxlint `set-state-in-effect` 为 0）。拉数据用 `useQuery`；随 props 变化的本地状态在渲染时比对上一次的值再校正。

**按需加载（v2.0.1）**：`App.tsx` 里主界面以外的页面都用 `src/app/lazyView.tsx` 包一层：第一次用到才下载，页面出来后浏览器空闲时在后台全部预载；预载过的页面直接渲染，不闪「加载中…」。登录页、恢复页在 `src/app/gatePages.tsx`。`main.tsx` 确认 API 在线后调用 `primeBoardData`，直接开始读订单 / 待办 / 核实。

### 3.1 页面与组件 (`src/components/`)

| 组件 | 作用 |
|------|------|
| `BoardTopBar` / `BoardSidebar` / `ThemePicker` | Stitch 外壳（v2.0.0）：顶栏（侧栏折叠、后退前进、页面标题、搜索、配色）与深藏青侧栏（置顶 / 工作区 / 更多；★ 置顶键在鼠标移到该行时才出现，触屏一直显示）；窄于 560 px 时顶栏分两行 |
| `HomeFlowBoard` | 主界面（v2.0.0）：三个快捷入口（轨迹停更 / 待核实 / 今日待办）+ 按运输阶段分列的看板（`lib/homePipeline.ts`：待入仓 → 已入仓 → 国际运输 → 清关中 → 国内派送）；每列停更的排前面，先显示 10 张，「再显示」每次加 20 张 |
| `OrderImageQuick` | 在列表里直接看一单的大图、给它加图（v3.3.0），复用 `ImageLightbox` 和 `AddImagesDialog`；现在用在物流动态检测 |
| `TrackWatchBoard` | 物流动态检测：每行带商品主图（v3.3.0，只取这一页的）；全部在途 / 轨迹停更 / 清关中 / 单号待回传筛选，每页 50 条；筛选和页码由 `App` 保管，看详情回来不丢。侧栏数字 = 「轨迹停更」 |
| `EtaCard` | v2.21.0 起走转运的在途包裹显示三段进度和剩余时间拆分（`phases`，`lib/etaApi.ts` 的 `phaseWidths` / `phaseFill` / `phaseRemainText`）。v2.19.0 运单详情右边最上面的「预计送达」：`GET /api/packages/:id/eta`（react-query `["eta", packageId, rowVersion, …]`），手动设定走 `PATCH /api/orders/:id {expectedDeliveryDate}`（字段锁），「恢复系统估算」`POST /api/orders/:id/eta/restore`；文字和进度在 `lib/etaApi.ts`（`dayZh`、`estimateText`、`usedText`、`usedRatio`）。`lib/serverOrders.ts` 里订单上锁定的预计送达优先于包裹日期 |
| `DetailStitchBody` / `DetailSyncClocks` | 运单详情的 Stitch 版式：倒序时间线 + 最近系统同步 / 最后物流轨迹 / 轨迹数据来源；运输段带状态标签（✓ 已完结 / ⏱ 进行中 / 待回传）和复制按钮（v2.2.0） |
| `ShipmentEditPanel` | v2.5.0：运单详情「✎ 编辑」。读订单详情取原值；订单字段一次 PATCH（带 rowVersion，改过的字段加锁），运单号 / 承运商走 tracking，状态走 correct-stage |
| `lib/fxCalc.ts`（v2.12.0 认币种） | `detectCurrency`（三位代码 → 带前缀符号 JP¥/US$/HK$… → 单个符号 / 文字；单独的 ¥ 返回 null）、`splitCurrencyInput`（输入框去标记）、`cleanPastedAmount`（粘贴取价）、`evaluateAmount`（算式 → 金额）；`FxPage` 的 `typeExpr` / `pasteAmount` / `adoptCurrency` 负责切换币种和提示 |
| `TableImportDialog` | v2.14.0 批量表格导入预览：`lib/tableImport.ts` 读 CSV / XLSX（自读 zip + `DecompressionStream`）、认表头、整理行；并发 3 张经 `/api/images/fetch-url` 下载图片后 `prepareImage`；确认后 `POST /api/import/table`，再逐张上传（source `import`） |
| `lib/clipboardImages.ts` | v2.15.0 剪贴板 / 拖放取图：`extractImages`（图片文件 → HTML `<img src>`（data: 解码、http 交服务端下载）→ uri-list / 文字链接；Excel 单元格附带截图不要）、`dedupeFiles`（SHA-256 去重）、`isEditableTarget`。`ProductImagesCard` 监听整页 paste 和卡片 drop，把结果作为 `initialFiles` / `initialUrls` 交给 `AddImagesDialog` |
| `AddPackageDrawer` | v2.16.0 我的转运 · 添加包裹抽屉：只要单号；转运商单选（含「暂不确定」）；选填商品图 / 名称 / 来源 / 仓库；「关联已有订单」在 `serverOrders` 里按订单号 / 商品名查找。提交到 `POST /api/forwarding/add-package`，新单有商品图时再 `uploadImage`。v2.28.0 复用商品信息：`GET /api/product-presets`（react-query `["product-presets"]`）给常用商品和历史商品，`src/lib/productReuse.ts` 的 `matchProducts`（开头优先、每个词都要对上）/ `productMeta` / `markName`；填入时记下原值（`reused`）好撤销，复用的图以 `reuseImageId` 交给服务端复制，勾选时带 `savePreset`。我的转运列表用 `GET /api/images/main-thumbs` 一页取一次商品主图 |
| `OrderPointsCard` | v2.17.0 订单详情抽屉 · 金额与积分：`lib/orderPoints.ts`（`pointsView` 推算抵扣前应付 / 差额，1 pt = 1 JPY 只用于日元单；`isPointsPlatform`；`itemsTotal`）。实付金额走 `PATCH /api/orders/:id`（字段锁），积分走 `PUT /api/orders/:id/points` |
| `ProductImagesCard` · `AddImagesDialog` · `ImageLightbox` | v2.13.0 图片：运单详情「商品图片」卡（三个标签）、添加图片对话框（拖放 / 点选 / 粘贴，`lib/imagesApi.ts` 的 `prepareImage` 在浏览器里缩到 2560 px + 320 px 缩略图，XHR 上传带进度）、大图查看（按 id 记住当前张，捕获阶段处理 Esc / ← →，不连带关抽屉）；共用 `useOrderImages`（`["order-images", id]`） |
| `OrderDrawer` | v2.11.0 清单 · 订单详情抽屉：`LedgerPage` 点服务端的单时打开；读订单详情（`["order-detail", id]`）、商品分配（`["order-allocations", id]`）、转运信息（`FORWARDING_KEY`）；商品归属 `lib/orderDrawer.ts` 的 `itemParcels`；状态标签 `stageChipFor`；只读，Esc / 遮罩关闭 |
| `components/CategorySettings` · `OrderCategoryPicker` · `CategoryFilter` | v2.47.0 货物分类两级树：设置里左树右详情（未分类置顶 + 批量分类跳清单、上下移排序、改名 / 换色 / 关键词 / 合并 / 删除前迁移）；订单详情选分类；清单「更多筛选」按一级 / 二级 / 未分类筛选，勾选后「归类到…」。运单上的分类由 App 里 `lib/categoriesApi.ts` 的 `attachCategories` 按 `GET /api/categories` 挂到 `s.category`（订单只带 `categoryId`），`TagChips` 先画分类块再画转运标签。规则在 `src/domain/categories.ts`；服务端 `server/services/categories.ts`（表 `categories` / `order_categories`，迁移 0020；自动归类挂在新建订单、添加包裹、每日同步上，只动还没归过类的单）。v2.49.0：设置里同一层可拖拽排序（`moveId`）；主界面 `HomeFlowBoard` 的「按分类分组」用 `groupByTopCategory` 在每列里按一级分段（开关存 localStorage `wuliu-home-group-cat-v1`），App 把 `categoryList.data.categories` 传给看板。v3.5.0：没有分类时 `CategoryStarter`（清单、库存）先预览（`GET /api/categories/presets`）再加；预设在 `src/domain/categoryPresets.ts`，认的规则在 `categoryMatch.ts` |
| `components/BrandSettings` · `BrandPicker` | v3.1.0 品牌：设置里左列表右详情（改名、别名、压货天数、合并、「这不是品牌」）；`BrandPicker` 用在库存单件详情和批量操作里，改的是商品，同名的一起变。改完让 `["trade"]` 开头的查询全部重读 |
| `components/DetailFocusCard` | v2.46.0 运单详情「当前焦点状态」（Stitch `_74`）：左边现在卡在哪 + 和同口岸近 30 票清关中位数比 + 预计送达 + 下一步（联系承运商 / 等放行）+「核实国内段单号」（`presetForwardingSearch` 后打开我的转运）；右边最新一条的承运商原文，同步时间和轨迹时间分开。判断在 `src/domain/detailFocus.ts`；口岸统计 `GET /api/customs/ports`（`server/services/customsPorts.ts`，写入计数缓存） |
| `pages/TransitMapPage` | v2.22.0 运输地图：`GET /api/transit-map`（react-query `["transit-map"]`，30 秒刷新、可暂停）。底图 `src/domain/worldMap.ts`（手画大陆轮廓、以太平洋为中心的等距圆柱投影、`fitView` / `zoomView` / `arcPath` / `layoutLabels`），SVG 的 viewBox 就是缩放和拖动；标记和标签按屏幕像素大小画（ResizeObserver 量宽度）。总览：起运地 / 当前位置 / 目的地三层、点标记出卡片或挑选列表；单包裹：编号站点 + 右边时间线。数据拼装、筛选、四个数、状态分布、按地方归组、单包裹站点在 `lib/transitMapApi.ts`；运单详情「在地图上看」用 `lib/mapNav.ts` 的 `presetMapPackage`。v2.45.0 加「二维地图 / 3D 地球」切换（`wuliu-map-dim-v1`，默认 3D）：`components/GlobeView.tsx` 用 Canvas 2D 贴 `public/earth-blue-marble-1024.jpg`，地球层按镜头缓存、线和点每帧画；数学在 `src/domain/globe.ts`（`toView` / `fromView` / `greatCircle` / `subsolar` / `frame` / `flyStep`）。页面用 `frame` 算镜头（单包裹框住全程、选中飞到当前位置、否则框住筛出来的）。v2.51.0 补完：程序生成的云层（开关存 `wuliu-globe-clouds-v1`）；总览线用 `overviewPath` 按轨迹地点连；走过的航段上画方向光点（`pointAlong`，上层每帧画）；v2.60.2 总览按线合并画（`lib/globePlan.ts` 的 `buildOverviewPlan`，按包裹列表和选中项缓存，光点最多 `MAX_FLOWS` 条线）；单包裹站点用 `placeCard` 画带引线的浮卡，`crowdedGroup` 找出挤在一起的站点，在右下角画放大镜 |
| `pages/EstimatorPage` | v2.21.0 送达估算：关联订单（在已加载的运单里搜，`GET /api/estimator/packages/:id` 预填）+ 起运仓 / 国际段承运商 / 发货日期 / 国内段承运商（`GET /api/estimator/options`）→ `POST /api/estimator`（react-query 按条件缓存）；左边各段表、右边区间和可信度、下面分布图（纯 CSS 柱子）。「写入该订单」= `PATCH /api/orders/:id {expectedDeliveryDate, expectedVersion}`（手动设定），「加入日历」= `createTask` 提醒。文字和图表数据在 `lib/estimatorApi.ts`；条件存 localStorage `wuliu-estimator-v1` |
| `pages/WarehousesPage` | v2.18.0 转运仓库：统计卡 + 类型 / 状态 / 搜索筛选 + 表格 + 右侧详情（地址电话复制、入仓备注一键复制、在仓包裹及「复制备注」、编辑 / 停用）；新建 / 编辑表单是同一页里的另一个视图（编码只读）。数据 `GET /api/warehouses`（react-query `["warehouses"]`，我的转运和添加包裹抽屉共用）。`lib/warehousesApi.ts`：`warehouseFor`（包裹的仓库文字按编码、再按名称对到仓库）、`packagesByWarehouse`（只算待入仓 / 已入仓）、`renderInboundNote`（`{客户}` `{仓码}` `{运单号}`）、`filterWarehouses`、`storageText` / `overdueText`。「查看全部」用 `presetForwardingSearch` 让我的转运打开时按编码搜。v2.50.0 表单里「合箱计费（选填）」，详情显示 `rateText` |
| `pages/ForwardingPage` | v2.9.0 我的转运：转运商页签 + 阶段 / 需跟进 / 搜索 / 来源筛选 + 表格（每页 20）；阶段用 `homeColumnForShipment`，停更用 `isStaleShipment`；转运信息 `GET /api/forwarding`（react-query `["forwarding"]`，订单数据一变就重读）；筛选存在模块变量里，看详情回来还在 |
| `TaskLinks` | v2.8.0：日历当天列表里待办下面的「关联文档」+ 选择框（最近使用 / 搜云端硬盘 / 粘贴链接，`lib/taskLinksApi.ts`）；日历页一次取回全部关联 |
| `CopyButton` / `ConfirmDialog` | v2.2.0：单号「复制」（点后显示「已复制」1.5 s）；通用确认框（Esc / 点遮罩取消，焦点默认在「取消」），目前用于全量轨迹重刷 |
| `TodayTasks` | 待办事情清单（v2.10.0 Notion 风格，Stitch「待办事情清单」）：视图 全部 / 今天 / 待完成 / 已完成（`lib/taskList.ts`：`rowsForView`、`viewCounts`、`formatTaskDay`、`taskBadge`）；「待完成」「已完成」两组，已完成取消勾选 = `POST /api/tasks/:id/reopen`；关联包裹按 `objectType=package` 的 `objectId` 或核实里的单号找运单；新建事项可填日期（当天 23:59）和关联单号；新建的待办排在第一条并高亮（`taskCard.pinFirst`），来源显示成文字（`taskSourceLabel`）；可点进原邮件 / Notion；「完成」/「忽略」为乐观更新：立即打勾并 0.32 s 淡出滑走（只动 opacity / transform，不触发重排），随后移除，失败则恢复并提示 |
| `ReviewQueue` · `ReviewAutoPanel` | 待核实队列；`known` 写明看板里已有的单；底部列系统自己收好的信 |
| `SummaryList` | 运单台账（票名含物品名、价格列；有备注时品名下显示一行「备注：…」） |
| `OrderRemark` | 详情页「备注」：显示 / 编辑 / 清空 `orders.remark`，Ctrl+Enter 保存、Esc 取消 |
| `FieldLockNotes` | 详情页「商品信息」：修正邮件商品原文（`orders.notes`）并加字段锁 |
| `ShipmentDetailPage` / `ShipmentDetail` | 详情页与时间线 |
| `ServerTrackPanel` | 服务端轨迹刷新 |
| `SourceOriginalPanel` | 原邮件正文 / Notion 外链弹层 |
| `AddOrderPanel` / `ManualImportPanel` | 粘贴识别 / 手动填写新增（清单页「＋ 手动录入」也用它，默认手动填写，可带备注）、手动导入 |
| `MailIntakeCard` | v2.20.0 录入与运维「邮件接入解析」：`GET /api/mail/state`（拉取中每秒刷新，平时 30 秒），状态 拉取中 / 需重新授权 / 连接失败（拉取失败）/ 有邮箱出错（v3.4.0，逐个列出是哪个、怎么了）/ 未连接 / 已设置 / 已连接；拉取范围和仅未读存 localStorage `wuliu-mail-pull-v1`；「连接邮箱 / 重新授权 / 检查设置」用 `lib/settingsNav.ts` 打开设置的「数据接入」 |
| `DailySyncBar` | 同步工具条，读 `GET /api/sync/status`（`lib/syncStatusApi.ts`）；主界面的紧凑版带「按日期拉邮件」（`HomeMailPull`：`HomeMailPullButton` 放按钮，`HomeMailPullStatus` 放进度、哪个邮箱出错、结果） |
| `MailSettingsCard` | 设置 → 数据接入「邮件接入」（v3.4.0 起一行一个邮箱）：修改、停用、删除、添加；见 [`MAIL.md`](./MAIL.md) |
| `NotionSyncBar` `ImportCutoverBar` | v3 起没有入口（撤下 Notion），下个大版本删 |
| `LocalDraftsBar` | v3 录入与运维：早期存在浏览器里的草稿还没入库时才显示，一键补进台账（原「试导入对照」的一半） |
| `MailSampleCard` | v3 设置 → 数据接入「复制脱敏邮件样本」：选一封 → 看脱敏后的全文 → 漏掉的词自己补上 → 复制 |
| `lib/useMailPull.ts` | v3 拉邮件的状态和动作（开始、分次、停止、结果文字），`MailIntakeCard`（`remember: true`，记住范围）和主界面（不记）共用；`MailRangePicker` 的 `direct` = 选好直接拉、没有「自上次拉取以来」、手机上只显示一个月；接了两个以上邮箱时可以只拉一个（v3.4.0，不记到下次） |
| `BoardSearch` / `FilterBar` / `PlatformFilter` / `PaginationBar` | 搜索筛选分页 |
| `RecentUpdates` | 最近动态（v2.67.0 起行首显示商品主图，取图同 `fetchMainThumbs`；没有主图显示类型图标） |
| `pages/ProvidersPage` | 侧栏「物流供应商」：按分类列出供应商卡片，填密钥（密码框，保存后不回显）、测试连接、选用、清除 |
| `pages/SettingsPage` | 侧栏「设置」：数据接入（`DataIntake`：三张卡片「自己粘贴」（按钮直达录入与运维）/「自动读邮箱」（`.env` 有没有配）/「用脚本推送」；接口说明折叠在 `<details>` 里：地址、密码、字段，PowerShell 与 curl 示例切换显示、可复制，示例由 `lib/dataIntake.ts` 生成，测试原样执行）、自动查件（`TrackPollPicker`）、当前物流供应商、数据存放位置（`StorageSettings`）、重开向导、关于与诊断（`AboutCard`：版本、数据量、备份、日志位置、复制诊断信息） |
| `BackupSettings` / `RestoreFlow` | 设置 →「备份与恢复」：自检、备份加密（设置 / 更换 / 取消备份密码）、备份列表（加密的标 🔒）、恢复（确认 → 需要时输入当时的备份密码 → 重启 → 自动刷新）、版本记录 |
| `OffsiteBackup` | v3 设置 → 备份「异地备份」：填文件夹 + 备份密码开启（当场备份并试恢复）、每处的份数和上次失败原因、停用；只有管理员看得到路径；读不出备份密码时标红「已停」 |
| `pages/RecoveryPage` | 恢复模式页（`main.tsx` 先查 `/api/health`，`recovery: true` 时只渲染它） |
| `ErrorBoundary` | 每个页面一层、整个应用一层：渲染出错只这一页显示出错面板（重试 / 重新加载 / 复制错误信息），并报给 `POST /api/client-error` 写进日志 |
| `SetupWizard` | 初始设置向导：首次打开且什么都没设时弹出（邮箱 → 物流供应商 → 自动查件 → 完成，可「现在同步一次邮件」）；每步可跳过，完成或「以后再说」后不再自动弹出 |

### 3.2 客户端库 (`src/lib/`)

| 模块群 | 代表文件 | 作用 |
|--------|----------|------|
| API 封装 | `ordersApi` `tasksApi` `reviewApi` `mailApi` `notionSyncApi` | 调 `/api/*` |
| 展示 | `ticketTitle` `displayName` `reviewCard` `taskCard` `sourceOriginal` | 票名、卡片文案、原文件展示 |
| 策略 | `trackRefreshPolicy` `staleWatch` `dailySync` | 已签收跳过刷新、陈旧标记；`dailySync` 只调 `POST /api/sync/daily`，日同步本身在服务端 |
| 本地态 | `localPackages` `sourceRecords` | `localPackages`：旧本机草稿的只读存档（只能列出、标记已入库）；`sourceRecords`：粘贴来源 |
| 列表 | `boardSearch` `platformFilter` `pagination` `recentUpdates` | 查询与分页 |
| 录入解析 | `src/domain/orderInput.ts` | v2.4.0：录入页和服务端共用。`parseLooseDay` / `parseOrderedAt` 认各种日期写法（范围取第一天），`parseAmountText` 认千分位、货币符号与代码，`checkOrderFields` 给 POST / PATCH 订单逐字段检查，出错返回 400 + 字段名 |
| 日历 / 关联订单 | `calendarItems` `orderPick` | v2.3.0：`buildCalendarIndex` 一次遍历把运单、待办、核实、订单按上海日分桶（v2.6.1 `calendarIndexFor`：同一份数据、同一天、10 分钟内复用，离开再进日历不重算），`monthGrid` 周一开头；v2.61.0 周视图 `weekStart` / `weekDays` / `weekCounts` / `weekLabel` / `shiftDay`；`buildOrderPickIndex` 预拼搜索文本，`searchOrderPick` 多词全中、凑够就停 |

### 3.3 领域层 (`src/domain/`) — 纯函数，无 I/O

```text
邮件 → classify → extract → match → mergeKey / fields
                              ↓
                         events / status
                              ↓
                      notionMirror（落 Notion 属性）
```

| 文件 | 职责 |
|------|------|
| `classify.ts` | 邮件是否物流相关、分类 |
| `extract.ts` | 抽订单号 / 运单号 / 金额 / 品名等；亚马逊四站用 `shared/domain/amazonSite.ts` 判断站点，认不出时平台留空；v3.5.0 到货日由 `mailArrival.ts` 的 `readArrivalDay` 读（四种语言，拿不准不给） |
| `match.ts` | update / create / review 决策；亚马逊订单号全站唯一，记错站的老订单按订单号更新 |
| `mergeKey.ts` | 合并键、运单键、去重键 |
| `fields.ts` | 字段合并补丁 |
| `events.ts` | 轨迹事件是否可写入 / 取最新 |
| `status.ts` | 由包裹阶段回算订单状态 |
| `notionMirror.ts` | 订单 ↔ Notion 扁平属性 |
| `types.ts` | 领域类型 |

---

## 4. 后端结构

### 4.1 请求处理与路由

一次请求依次经过：

0. `http/securityHeaders.applySecurityHeaders`：每个响应先带上防嵌入（`X-Frame-Options: DENY`、`frame-ancestors 'none'`）、`nosniff`、`no-referrer`、`Cross-Origin-Resource-Policy: same-origin`；Vite 开发 / 预览服务器发同一组。v2.36.1 起构建后的页面（`staticServe` 发 `.html` 时）换成完整 CSP（`securityHeaders.pageCsp`：`default-src 'self'`，`script-src 'self' 'wasm-unsafe-eval'` + `index.html` 内联主题脚本的 sha256（`inlineScriptHashes`，按文件修改时间缓存），`connect-src 'self'`，`img-src 'self' data: blob:`，`worker-src 'self' blob:`，`object-src 'none'`，`form-action 'self'`，`frame-ancestors 'none'`）
1. `requestGuard.guardBrowserRequest`：Host 白名单（421；本机名、IP 地址、`API_ALLOWED_HOSTS` 放行）、跨站写（403）、写请求须 JSON（415）
2. `/api/session`（`session.handleSession`）：登录 / 退出 / 查状态，在鉴权之前处理，恢复模式下也能用
3. `auth.authorizeBoardRequest`：配置访问密码（`BOARD_API_TOKEN`）时，要求登录得到的会话 cookie（`sessionCookie.verifySession`）或请求头里的密码（`tokensMatch`，SHA-256 后 `timingSafeEqual`），否则 401 `login_required`；未配置时只允许本机（403 `local_only`）。v2.36.1：带了密码请求头但不对，记一次 `board_token`（每分钟每地址 10 次，`rateLimit.recordRateLimitHit`）；超额时先 `peekRateLimit` 直接回 429 + `Retry-After`（对的也不答）。查件推送 `/api/track/webhook` 同样用 `webhook_token` 额度
4. 停写闸门：`write-freeze` 期间非豁免写请求返回 503
5. `http/router.dispatch(ROUTES)`：按「方法 + 精确路径 / 正则」匹配 `server/routes/*` 中的处理函数
6. `SERVE_DIST` 时托管 `dist/` 静态文件（不需要登录：页面里没有数据，只显示登录页）；都不匹配返回 404

请求体统一经 `readBody`：上限 `API_MAX_BODY_BYTES`（默认 2 MB，超出 413），JSON 错误返回 400。响应统一经 `send`：≥ 1 KB 且客户端接受时 gzip。

**出错时回什么**（`http/errors.ts` 的 `errorResponse`，`server/index.ts` 的兜底和路由里的 `catch` 都用它）：

| 异常 | 回给客户端 | 服务端日志 |
|------|-----------|-----------|
| `HttpError`（防护、请求体） | 原状态码 + `code` + 说明 | 不记 |
| 数据库 22P02 且是 uuid（编号格式不对） | 404 `not_found`「找不到这条记录」 | 不记 |
| 数据库 22P02 其他字段 | 400 `invalid_value` | 不记 |
| 其他数据库错误 | 500 `internal`「服务端内部错误」，**不含 SQL 和参数** | 完整错误 |
| Node 系统错误（`ENOENT` 等，带路径） | 500 `internal` | 完整错误 |
| 服务主动抛出的普通 `Error` | 原文（看板要显示给用户） | 不记 |

所以写服务时：给用户看的错误用普通 `Error("中文说明")` 抛；不要把数据库错误的 `message` 自己拼进响应。

| 路由文件 | 主要路径 |
|------|----------|
| `routes/ops.ts` | `GET /api/health`（匿名，仅 `ok` + `authRequired`）· `GET /api/ops/backups` · `POST /api/ops/backup` · `GET /api/ops/health|observation|deferred` · `POST /api/ops/write-freeze|write-unfreeze|deferred/flush` · `GET /api/audit` |
| `routes/mail.ts` | `GET /api/mail/status|sources|sources/:id` · `GET /api/mail/state`（v2.20.0）· `POST /api/mail/sync|sync/stop|classify|extract`（sync 可带 `range` since_last/7d/30d、`unreadOnly`） · `POST …/sources/:id/process` · `POST /api/source-records`（数据接入：手动导入和外部推送共用；单封可带 `externalId` / `from`，按 `externalId` 或内容去重） · `GET /api/mail/samples?q=`、`POST /api/mail/samples/:id`（v3 脱敏样本，`{ extra }` 补充要遮的词） |
| `routes/track.ts` | `GET|POST /api/track?no=` 即时查件 · `GET /api/track/providers` · `POST /api/track/poll` · `POST /api/track/webhook`（`TRACK_WEBHOOK_TOKEN`；兼容 Ship24）· `POST /api/parse-paste` |
| `routes/providers.ts` | `GET /api/track/providers/catalog` · `PUT /api/track/providers/active` · `PUT|DELETE /api/track/providers/:id/credentials` · `POST /api/track/providers/:id/test`（限流 `provider_test` 10 次/分钟） |
| `routes/members.ts` | 成员（v1.7.0）：`GET/POST /api/members`、`PATCH /api/members/:id`（仅管理员）· `GET/PATCH /api/me`、`PUT /api/me/password`（成员改自己的名字和密码）；没设访问密码时不能加成员 |
| `routes/google.ts` | v2.7.0 `/api/google/*`：status、client（只写）、connect、callback（`auth.ts` 放行，靠一次性 state）、disconnect、calendar 设置、calendar/sync |
| `routes/settings.ts` | `GET /api/settings`（向导是否需要、邮箱状态只读：`.env` 是否配了、掩码后的地址；自动查件、当前供应商）· `PUT /api/settings/track`（改完立即重排查件定时器）· `PUT /api/settings/sync`（v2.4.0 同步时间，改完立即重排日同步）· `PUT /api/settings/setup` |
| `routes/orders.ts` | `GET/POST /api/orders` · `GET|PATCH /api/orders/:id`（v2.5.0 PATCH 可改 platform / orderNo / orderedAt / itemName，撞单 409） · `…/cancel` · `…/confirm-fulfillment(/undo)` · `GET|PUT …/allocations` · `PUT …/fx-rate`（v2.3.0 锁定 / 清除这单汇率）· `POST|DELETE …/packages` · `/api/consolidations(/split|/:id)` |
| `routes/packages.ts` | `POST /api/packages/:id/events|refresh|complete|complete/undo|tracking|correct-stage` · `GET …/track-meta` · `GET|POST …/legs` |
| `routes/tasks.ts` | `GET/POST /api/tasks`（v2.10.0 POST 可带 `trackingNo`，按单号挂到包裹）· `…/complete|ignore|due|reopen` |
| `routes/tableImport.ts` | v2.14.0 `POST /api/import/table`（≤ 1000 行，限流 `table_import`） |
| `routes/images.ts` | v2.13.0 图片：`GET /api/images?orderId=`（不带字节）、`GET /api/images/:id/full` · `/thumb`（长缓存 + sandbox CSP）、`POST /api/images`（JSON base64，单独放宽到约 14 MB 请求体，限流 `image_upload`）、`POST /api/images/:id/main`、`DELETE /api/images/:id` |
| `routes/warehouses.ts` | v2.18.0 `GET /api/warehouses`、`POST /api/warehouses`（201；编码重复 409 `code_taken`）、`PATCH /api/warehouses/:id`（不能改编码） |
| `routes/forwarding.ts` | v2.9.0 `GET /api/forwarding`（v2.17.1 起按写入计数缓存；`listPackageForwarding` 一条查询只传回可能有结果的包裹）、`PUT /api/forwarding/:packageId`；v3 `GET` 多带 `routes`（直邮 / 转运，没列出的是自动判断的直邮）、`PUT /api/forwarding/:packageId/route`（`direct` / `forwarding` / `null` = 改回自动） |
| `routes/taskLinks.ts` | v2.8.0 待办关联文档：`GET /api/task-links`（可带 `taskIds`）、`POST /api/tasks/:id/links`（`{urls}` / `{files}`）、`DELETE /api/task-links/:id` |
| `routes/review.ts` | `GET/POST /api/review-items` · `…/confirm-tracking` · `…/cleanup-non-logistics` · `…/:id/resolve`（关联 / 确认 / 拆分后当场查件，最多等 8 s，结果在 `track` 字段） |
| `routes/ledger.ts` | `GET /api/ledger/export|delta|trial` · `/api/import/preview|batches(/:id/commit|reconcile|release)`。`trial` 没有 Notion 快照时回 200 + `ok: false`（v2.60.1，原 404） |
| `routes/fx.ts` | `GET /api/fx/rates`（旧了后台刷新）· `POST /api/fx/refresh`（限流 `fx_refresh` 6 次 / 分钟）· `GET /api/bill?year=` |
| `routes/sync.ts` | `GET /api/sync/status|runs`（status 含日同步 `daily`：最近一次、上次成功、下次计划）· `POST /api/sync/daily` · `GET|POST /api/sync/notion`（GET 的 `mirrors` 默认只含需处理的，`?all=1` 全量）· `GET|POST …/notion/import` |

新增接口：在对应 `routes/*.ts` 的数组里加一项；`tests/server/router.test.ts` 会检查没有两个接口认领同一路径。

> 访问控制：默认仅本机；配置访问密码（`BOARD_API_TOKEN`）后页面先登录（会话 cookie），Vite 边缘与 API 用同一个 `authorizeBoardRequest` 双检。Webhook 另用 `TRACK_WEBHOOK_TOKEN`（亦接受 `Authorization: Bearer`）。用自定义域名访问时需同时设置 `VITE_ALLOWED_HOSTS` 与 `API_ALLOWED_HOSTS`。

### 4.2 服务 (`server/services/`)

| 服务 | 职责 |
|------|------|
| `orders.ts` → `orders/` | `queries` 查询 · `writes` 建单与字段写入 · `packageOps` 包裹关联/事件/完成 · `lifecycle` 状态回算、取消、履约确认 |
| `tasks.ts` | 待办开闭、恢复（`reopenTask`）、延期；`findPackageByTracking`（主单号或分段单号，不分大小写、忽略空格） |
| `reviewItems.ts` | 核实队列、批量建单；单号已在看板的（`orders/queries` 的 `trackingOwners`）并入不新建；关联时单号优先填进空包裹 |
| `mailIngest.ts` → `mailIngest/` | `config` 邮箱配置 · `sourceStore` 来源记录与积压清扫 · `process` 单封处理（单事务）· `imapSync` 按 UID 增量拉取（每批 10 封，可停止；错误去掉授权码）· `liveState` 正在拉取的进度（第几个邮箱）、停止请求、登录失败后暂停定时拉取（按邮箱记，重启或手动成功即恢复）· `state` 卡片状态 `mailState` · `manualImport` 手动导入 · `arrivals`（v3.5.0）旧邮件补到货日：读过的在 `process_result.arrivalDay` 留记号，只填空的 · `reviewSweep`（v3.6.0）回头对核实队列里的单号，`knownTracking` 并入，`deadEnd` 判断没单号的不进队列。后两项启动、日同步时跑。`sourceStore.upsertSourceRecord` 去掉 NUL 字符 |
| `mailCheckpoint.ts` | IMAP 断点：`UIDVALIDITY` + 最大 UID，规划本次要拉的 UID；按服务器 + 账号 + 文件夹分开记，几个邮箱互不影响 |
| `shared/mailProviders.ts` | v3.4.0 邮箱服务商名单，前后端共用；依据见 [`MAIL.md`](./MAIL.md)。分组、来源名在 `shared/domain/mailSources.ts` |
| `notionSync.ts` / `notionClient.ts` | v3 起不再使用（没有页面入口、没有定时），下个大版本连表一起删 |
| `trackRefresh.ts` | 调供应商、写事件、冷却与审计；查件定时器（间隔取设置页，其次 `TRACK_POLL_MINUTES`，改设置即时生效）；v3 一轮最多 `TRACK_POLL_BATCH`（50）个，按上次查件时间从早到晚取，没查过的最先；v3.4.1 没联网的审计记 `package.track_offline`，不算查过 |
| `upgradeGuard.ts` | 升级前自动备份：`data-version.json` + 迁移前快照到 `safety/pglite-upgrade-<旧>-to-<新>-…`；备份失败且有迁移 → 拒绝迁移 |
| `dbCheck.ts` | 启动自检：schema 里每张表完整 count 一遍 |
| `snapshots.ts` | 备份列表（每日 + `safety/`，标出加密的）、待恢复（`restore-pending.json`，0600，下次启动、开库前执行，先备份当前；加密的备份在选择时就用密码试开，密码不对不做任何事）、上次恢复结果 |
| `../recovery.ts` | 恢复模式：开库 / 自检 / 升级前备份失败时只提供恢复接口，其余 503 |
| `../lifecycle.ts` | 从页面重启：启动器 `BOARD_SUPERVISED=1`，退出码 75 时重启；退出码 76（v2.6.0 `UPGRADE_EXIT_CODE`）时启动器改跑新版本的 `scripts/launch.mjs`（装依赖、构建、启动）；`BOOT_ID` 让页面知道重启完成 |
| `google/googleStore.ts` · `googleApi.ts` · `calendarSync.ts` | v2.7.0 Google 日历同步：`google.json`（凭据、令牌、设置；密钥和令牌加密，0600）+ `google-calendar-state.json`（事项 key → 日程 id / 内容哈希 / 开始时间）；OAuth 桌面客户端 + 本机回调 + PKCE，`calendar.app.created` 只写自建的「物流进度」日历；事项用 `src/lib/calendarItems.ts` 的 `buildCalendarIndex` 在服务端算（和日历页一致），日程 id = `wl` + sha1(key)；双向只回写待办时间；每次 ≤ 250 次写，被限流就停一分钟；`startCalendarSyncScheduler` 15 分钟 + 写入后一分钟；v2.8.0 待办的关联文档：云端硬盘文件作日程 `attachments`（`supportsAttachments=true`），其他链接写进说明 |
| `remoteImage.ts` | v2.14.0 从链接取图：`checkUrl`（http/https、默认端口、无账号）、`isBlockedAddress`（内网 / 本机 / 保留段）、解析后固定连接地址、最多 3 次跳转逐跳检查、10 秒 / 10 MB、`findPageImage`（og:image 等）、只收 JPEG/PNG/WEBP |
| `tableImport.ts` | v2.14.0 表格导入：按「平台 + 订单号」合单，`createOrder` + `linkPackage`（多单号）+ `setPackageForwarding` + `replaceOrderAllocations`；合并键重复进核实队列；返回每行的订单 / 商品行 / 包裹 id 给浏览器挂图片 |
| `productReuse.ts` | v2.28.0 复用商品信息：`productHistory`（最近 3000 个商品行按同名合并，最多 300 条）、`productReuseView`（常用商品 ≤ 8 + 历史）、`savePreset`（最多 8 个）、`deletePreset`、`copyProductImage`。表 `product_presets`（迁移 0015，进备份） |
| `addPackage.ts` | v2.16.0 添加包裹：`findPackageByTracking`（包裹或任一段单号）→ 已在追踪返回 exists；有 orderId 用 `linkPackage`，否则 `createOrder`（平台默认「本地录入」）；选了转运商 `setPackageForwarding`。复用的图和预设走 `productReuse`；`mediaImages.mainThumbsFor` 给列表一批订单各一张商品主图 |
| `orderPoints.ts` | v2.17.0 订单积分：`checkPoints`、`setOrderPoints`（写 `orders.points_used / points_earned / points_status / pre_discount_amount` + 审计 `order.points_set`）。`orders.amount` 始终是实付 |
| `mediaImages.ts` | v2.13.0 图片：`sniffImage`（看文件头，只认 JPEG/PNG/WEBP）、`decodeBase64`、`addImage`（校验订单 / 商品行 / 包裹归属，第一张商品图自动成主图）、`setMainImage`、`removeImage`（删主图时同一行最早的接替）、`readImageBytes` |
| `orders/packageOps.ts` · 物流时间 | v2.22.1 `appendPackageEvent` 用 `src/domain/eventTime.ts` 的 `parseEventTime` 读时间，读不出返回 `{inserted:false, reason:"bad_time"}`，不抛错；指纹仍按原始文字。`trackRefresh.ts` 的批量查件一票出错只记这票失败 |
| `customPlaces.ts` | v2.23.0 自定义地名 + 认不出的地名报告：`placeWordsReport`（认不出地名的用 `src/domain/placeWords.ts` 的 `candidateWords` 挑词，按票数排序）；`addCustomPlace` / `removeCustomPlace`（表 `custom_places`，记操作日志）；`loadCustomPlaces` 把表里的装进 `src/domain/places.ts`（`setCustomPlaces`，自定义优先于自带；新地点 key 为 `custom-<id>`）。`transitMap.ts` 每次算之前装一次，并在结果里带上 `customPlaces` 给前端装。路由 `routes/places.ts`；前端 `components/PlaceWordsCard.tsx`（运输地图右边） |
| `transitMap.ts` | v2.22.0 运输地图：一条查询拿所有在途包裹（订单的预计送达、运输段目的地、物流拼 JSON）；起运地 = 转运仓（仓库的城市 / 名字里认地名）或第一条认得出地名的物流；当前位置 / 经过的地方 = `src/domain/places.ts` 的 `eventPlace`（「发往…」后面的不算）；状态 `mapPhaseOf`（复用 `segments.ts` 的分界和关键词）；预计送达和运单详情一样（手动 > 系统 > 按承运商估）；最新 6 条物流、今天几条、常用收货城市（已签收包裹最后一站）。按写入计数 + 日期缓存。路由 `routes/transitMap.ts` |
| `estimator.ts` | v2.21.0 送达估算：`deliverySamples`（已签收包裹一包一行、物流拼 JSON，`src/domain/segments.ts` 的 `findMilestones` / `segmentDays` 分段；起运仓来自 `listPackageForwarding` + 仓库编码换名字；多段的国际段承运商取第 1 段；按写入计数缓存）、`estimateFromSamples`（近 90 天 → 同条件全部时间 → 依次放宽国内段 / 起运仓 / 承运商，至少 5 票；全程 25/50/75 百分位；各段至少 3 票）、`estimatorOptions`、`estimatorDefaults`、`packagePhases`（运单详情三大段） |
| `eta.ts` | v2.19.0 预计送达：`packageEta`（手动 = 订单 `expectedDeliveryDate` 有字段锁；系统日期 `orders.system_eta`；估算按同承运商已签收包裹首末物流间隔的 25/50/75 百分位，不到 5 票用全部，`transitStats` 按写入计数缓存）、`restoreSystemEta`（去锁、改回 `system_eta`、审计 `order.eta_restore`、Notion 镜像）。`orders/writes.ts`：`createOrder` 同时写 `system_eta`；`applyMailExtractUpdate` 有新日期就更新 `system_eta`（锁着也记）；`patchOrderFields` 第一次手动设定前把原日期存进 `system_eta`。v3.5.0 走转运的（`listPackageRoutes`），系统日期是到仓日：放在 `EtaView.warehouse`，不当到手；哪天到仓由 `inboundDay.ts` 给，前端用 `lib/arrivalKind.ts`，「已过 N 天」用 `shared/domain/arrival.ts` |
| `warehouses.ts` | v2.18.0 转运仓库：`listWarehouses`、`createWarehouse`、`updateWarehouse`。校验必填、编码格式、服务商、天数、费用、币种；没有删除，停用用 `active` |
| `forwarding.ts` | v2.9.0 认转运商：手动（`package_forwarding`）> 合箱 `consolidations.forwarder` > 文字（承运商、各段承运商、最新物流、订单平台 / 说明、来源邮件标题）；仓库 = 手动 > 合箱 > 第一段目的地；国内段 = 第 2 段起第一个有单号的；整表几条查询，不逐个查 |
| `packageRoute.ts` | v3 直邮 / 转运：规则在 `shared/domain/packageRoute.ts`（手动 > 合箱 > 转运商 > 到过仓 > 直邮）；`listPackageRoutes` 现算、只返回和默认不同的，`setPackageRoute` 存手动选择（`packages.route`）并记操作日志 |
| `google/drive.ts` · `taskLinks.ts` | v2.8.0：`drive.metadata.readonly`（连接时 `{scopes:["drive"]}` 增量授权）搜文件名 / 读单个文件；`task_links` 增删查、认 Docs / Sheets / Slides / Drive 链接取文件 id、同一文件不重复、每个待办 ≤ 20 |
| `selfUpdate.ts` | v2.6.0「设置 → 版本更新」（v2.66.3 起「改过的文件」不算 npm 改写的 `package-lock.json`，升级前先还原，见 `scripts/lib/gitDirty.mjs`；启动器装完依赖也会还原它）：`git fetch --tags`（断了再试，最多 3 次；v3.4.2 打开设置页也查）找最新 vX.Y.Z，从该标签的 CHANGELOG 取中间各版标题；与 `scripts/lib/release.mjs` 相同的检查（git 仓库、无改动、main 或正式版本、由启动器打开）；升级 = `git checkout vX.Y.Z` + 退出码 76；每 12 小时后台检查（`UPDATE_CHECK=0` 关） |
| `../logFile.ts` | 日志文件：把 console 输出同时写进 `<数据文件夹>/logs/board-YYYY-MM-DD.log`，打码（`key=value` 类、`Bearer …`、网址里的密码、按形状识别的 Notion / `sk-` / GitHub 令牌）、按天保留、单日上限；写失败不抛错 |
| `about.ts` | 设置 →「关于与诊断」：版本（package.json）、构建号（`BUILD_COMMIT` 或 git）、数据量、备份、日志位置 |
| `../storageLocation.ts` | 数据存放位置：指针文件 `data/storage-location.json` → 启动最早期设置 `PGLITE_DATA_DIR` / `APP_SETTINGS_PATH` / `PROVIDER_SETTINGS_PATH` / `BACKUP_DIR`（`.env` 设了的不动）；待搬的数据文件夹在数据库打开前复制（不删旧文件，失败回退） |
| `appSettings.ts` | 设置页保存的自动查件间隔、向导状态、备份密码、邮箱（v2.27.0，授权码经 `secretBox` 加密；v3.4.0 起是列表）→ `data/app-settings.json`（`APP_SETTINGS_PATH`；0600，不进库、不进备份 / 导出）；页面填的优先，空的回退 `.env` |
| `fxRates.ts` | 汇率：今日价（open.er-api → exchangerate-api）、历史价（frankfurter / 欧洲央行）、存 `fx_rates`、内存索引、按日 / 就近 / 内置取价、订单金额折合人民币（核心算法用 `src/fx/core`）；`FX_REFRESH=0` 关闭联网。v2.3.0：`pickRates` 每个币种建一次有序日期索引（WeakMap 挂在汇率表上）后二分查找，`cachedCnyPerUnit` 缓存单位汇率；`amountToCny` 先用订单的锁定汇率 `orders.fx_rate`（来源 `manual`） |
| `bill.ts` | 账单：某年按月 / 平台 / 币种合计 + 明细；已取消不计，没金额 / 币种不明列为未计入；`backfillOrderRates` 给外币订单补下单日历史汇率（启动、日同步） |
| `autoBackup.ts` | 每日备份：`snapshotGzip`（v2.17.3）让运行中的 PGlite 只导出不压缩的 tar，再流式交给 Node zlib 压成 `.tar.gz`（以前 `dumpDataDir("gzip")` 在 JS 里同步压，卡看板 3–4 s）；到点时 3 分钟内有人用过（`server/http/activity.ts`，页面定时拉的不算）就每分钟再看，最多推迟 3 小时（`backupMayRunNow`，状态 `waitingForIdle`）；有备份密码时加密成 `.tar.gz.enc`（`backupPassword()`：`BACKUP_PASSWORD` 优先，其次设置页保存的），先写临时文件再改名，保留最新 `BACKUP_KEEP` 份；按最新备份文件时间排下一次 |
| `offsiteBackup.ts` | v3 异地备份：每日 / 手动备份成功后（`setAfterBackup`）把最新一份 `.tar.gz.enc` 复制到每处的 `shipment-board-backup/`，先写临时文件、读回逐字节核对再改名，保留份数同本机；子文件夹不在就当对方不在线（不新建），记下原因，每 30 分钟补一次。`addOffsite` = 校验文件夹 → 核对输入的密码 → 备份 → 复制 → 解密后在内存 PGlite 里打开数订单 → 才存进 `app-settings.json` 的 `backup.offsite`。开着时不能取消备份密码；v3.0.2 起异地文件夹只用异步读写（连不上的共享要等约 40 秒），页面显示最近一次看到的情况；读不出备份密码、或超过 3 天没更新时 `offsiteProblem()` 给出提醒，经 `/api/sync/status` 的 `backupProblem` 显示在主界面 |
| `mailSample.ts` | v3 脱敏样本：`shared/domain/mailSample.ts` 的 `buildMailSample` 按规则加库里已知的收件人、单号遮盖，同一个值始终换成同一个编造值 |
| `../../scripts/lib/backupCrypto.mjs` | 备份加密：文件头 `SSBKENC1` + salt + iv + tag + AES-256-GCM 密文，密钥 scrypt（N=2^15）；服务端、`rollback`、`db:restore` 共用 |
| `dailySync.ts` | 日同步：邮件 → 查件轮询 → 汇率（尽力而为，不影响结果）→ 自动标签 / 归类，一次一条 `daily_sync` 记录；未配置的步骤跳过；`DAILY_SYNC_MINUTES` 定时（默认 6 小时，按上次运行时间排下一次，手动同步会顺延）；v3.4.1 网络没通的那次结果前面带 `[network]`，`offlineRetryAt` 按最近几次记录排 5 / 15 / 30 分钟后的补查。v2.4.0：排程以「设置 → 同步时间」为准（`syncSchedule.ts` 纯函数：每天定时 / 间隔 / 不定时 + 指定日期时间，北京时间，6 小时内错过的补一次），存 `app-settings.json` 的 `dailySync`；定时器最长 1 小时一醒、未到点只重排 |
| `ai/chat.ts` | v2.55.0 AI 对话抽屉。`runChat`：按「对话助手」路由（必须支持工具调用），查预算，循环调 `callModel`（`AiRequest.tools` = `CHAT_TOOLS`，最多 `MAX_TOOL_STEPS` 6 轮）：模型给 `toolCalls` 就执行 `runTool`、把 assistant（带服务商原样 `raw`）和 `role: "tool"` 结果追加进消息再调；第一步遇到 `FALLBACK_KINDS` 换备用模型。只读工具直接查库（`PKG_SELECT` 一条 SQL 带最后轨迹、预计送达、首个商品），`get_shipment` 复用 `explainContext` / `explainPrompt`，`bill_summary` 用 `cachedBill`；结果都过 `redactText` 和隐私开关。写工具 `propose_create_task` 只把提议放进内存 `pending`（1 小时过期），`confirmAction` 时才 `createTaskWithAiLog`。一次提问在 `ai_calls` 记一行（source `drawer`，summary「对话 · 工具标签」）。v2.56.0：`ChatInput.model`（抽屉里换的模型，必须在 `modelOptions(…, "chat")` 能用的里面）；每次工具调用记 `ToolTrace`（参数摘要 `argsText`、条数 `rowsOf`、耗时），回包带 `calls` / `durationMs` / `sources`（`TOOL_SOURCE`）/ `breakdown`（看过的包裹按阶段计数，≥3 票才给）；`refs` 带 `eta`、`staleHours`；`list_shipments` 停更支持 `hours` |
| `ai/analysis.ts` | v2.60.0 AI 分析页的统计工具 `purchaseSummary`（只读）：最近 N 天（按下单日，上海时间）的订单按转运商（`listPackageForwarding`）/ 平台 / 承运商分组的单数、包裹数、金额（`amountToCny` 按下单日汇率，不现查；没汇率 / 没金额算未计入），按周（≤56 天）或按月的趋势，和超过 72 小时没新轨迹的包裹。`chat.ts` 的 `mode: "analysis"` 用 `ANALYSIS_TOOLS`（去掉 `propose_create_task`、加 `purchase_summary`）和 `analysisSystem`，回答带 `analysis`。 |
| `ai/explain.ts` | v2.54.0 运单 AI 解读。`explainContext` 取包裹、轨迹（`numberEvents` 编号，和时间线同一去重键）、运输段、商品、转运商、`packageEta`；`explainPrompt` 按隐私设置组资料；`generateExplanation` 经 `runAi`（feature explain，要 JSON：`AiRequest.jsonSchema` → Claude 结构化输出 / DeepSeek JSON 模式 / Ollama `format: json`），`parseExplain` 校验后 upsert 到 `ai_explanations`（每包裹一行，记生成时的轨迹条数和最后时间，用来提示「轨迹有变化」）。`createSuggestedTask` 建待办（source `ai`）并在 `ai_calls` 记写操作（`undo: { kind: "task.create", taskId }`），`undoAiWrite` 7 天内删掉那条待办并标 `undone` |
| `ai/aiSettings.ts` · `ai/providers.ts` · `ai/run.ts` | v2.53.0 AI 地基。`aiSettings`：`ai-settings.json`（和 `app-settings.json` 同一文件夹，`AI_SETTINGS_PATH` 可改），Key 用 `secretBox` 加密、只写不读，`.env` 的 `ANTHROPIC_API_KEY` 兜底；`availability` / `routeFor` 算可用模型和各功能的模型。`providers`：Claude 用 `@anthropic-ai/sdk`，DeepSeek 和 OpenAI 兼容接口按 `/chat/completions`、Ollama 按 `/api/chat` 调，错误统一成 `AiCallError`（kind：auth / rate_limit / overloaded / timeout / network / refusal / server …）；测试用 `setAiTransportForTests` 换掉真实调用。`run.runAi`：所有 AI 功能的唯一入口——查服务商、查本月预算（到上限只停云端）、调主模型、可换备用时换备用、在 `ai_calls` 记一行摘要（不存原文，90 天） v2.59.0：预设加通义千问 / Kimi / 智谱（`PRESET_IDS`，不预填模型），自己加的提供方存在 `custom`（`custom-xxxxxx`，最多 5 个，`compatRow` / `withCompatRow` 统一读写兼容接口），`ProviderAvailability.compat` 是所有兼容接口的列表；`providers.fetchModelList` 拉取模型列表（v2.64.0 页面填好 Key 和地址后自动调 `POST /api/ai/providers/:id/models`）；`run.monthUsage` 多回按服务商分的用量；`aiCatalog` 的 `AI_REGION_LABEL`（数据发往）和 `groupModelOptions`（下拉分组、只列配好的）。 |
| `observationCleanup.ts` | G5 §10.6 观察期清理门槛（只读评估 / 归档提示） |
| `snapshotPath.ts` | Notion 快照路径解析（默认 `data/`，兼容旧版本留在本机的 `server/data/notion-snapshot.json`；两处都不进 git，仓库里不放任何快照或真实订单） |
| `consolidations.ts` | v3 合箱：`createBox`（校验 → 可选填单号和转运费）/ `updateBox`（填、改单号）/ `undoBox`（拆开）/ `listBoxes`；填单号 = 给每个包裹 `openPackageLeg({consolidationId})`，不另建包裹。`createSplit` 是 T09 拆箱 |
| `costs.ts` | v3 费用 `cost_entries`：记在箱（转运费）或包裹（进口税 / 转运费 / 其他）；`yearFees` 给账单页一行合计，按付款日汇率折算 |

### 4.3 数据模型 (`server/db/schema.ts`)

```text
orders ──┬── order_items
         └── order_packages ── packages ── events
                                    │
                              consolidations（集运）

tasks · review_items · source_records · audit_logs
media_images（商品图 / 入库实拍 / 签收照片，挂订单 · 商品行 · 包裹，v2.13.0）
notion_mirrors · sync_runs · notion_import_rows
order_list_changes（触发器记下哪些订单变了，看板列表只重查这些；NULL = 汇率变了，整张重算）· mail_checkpoints（IMAP 增量断点）· fx_rates（每天一份 USD 基准汇率）· board_members（成员：名字、scrypt 密码、角色、停用；只停用不删除）· schema_migrations（迁移记录）
```

默认存储：PGlite 目录 `data/`（已 gitignore）。可选 Docker Postgres（`docker compose -f docker-compose.yml up -d`，只给 drizzle-kit 等工具用；端口只绑 127.0.0.1，密码取 `.env` 的 `POSTGRES_PASSWORD`）。

**`orders.notes` 与 `orders.remark`**：`notes` 是商品全名 / 邮件原文，邮件重解析会更新，人工修正后靠字段锁保护；`remark` 是用户自己的备注，只有手动录入和 `POST /api/orders/:id/remark` 会写，自动流程一律不碰，所以不需要锁、也不涨 `rowVersion`。

**看板列表增量更新（v2.1.0）**：`server/services/orders/listSnapshot.ts` 在内存里存着每一单的 JSON。写入后先读 `order_list_changes` 里比上次新的记录，只用 `listOrdersByIds` 重查这几单，再按「updatedAt 新的在前、同一毫秒按 id」拼回去；有 NULL（汇率）或一次超过 500 单就整张重查。已用过的记录累计 5000 条删一次。只用于不带筛选的 `?view=board`；带筛选和 `view=full` 照旧直接查。包裹顺序固定为「挂上的先后、再按 id」，列表、增量和订单详情一致。快照不落盘，重启（包括恢复备份）后从头整张查。

**账单缓存与同步状态（v2.2.1）**：`orderDataVersion` 取 `order_list_changes` 序列的当前值当作订单数据版本（只增不减）；`server/services/bill.ts` 的 `cachedBill` 按「版本 + 年份 + 当天」缓存账单（每库最多 6 个年份），同时来的相同请求共用一次计算，算失败不留缓存。`GET /api/sync/notion` 用 `notionMirrorAttention` 在库里按状态计数，只取失败 / 重试 / 待确认的镜像行。

**迁移**：`server/db/migrate.ts` 的 `MIGRATIONS` 按编号执行一次并写入 `schema_migrations`。`0001_baseline` 是冻结的历史幂等 DDL，`0002` 断点表，`0003` 列表索引，`0004` 订单备注列 `orders.remark`，`0005` 汇率表 `fx_rates`，`0006` 成员表 `board_members`，`0007` 订单列表变动记录 `order_list_changes` 及 orders / order_items / order_packages / packages / events / fx_rates 上的触发器，`0008` 待办关联文档 `task_links`（跟着待办级联删除，进 JSON 备份），`0009` 手动指定的转运商 `package_forwarding`（跟着包裹级联删除，进 JSON 备份）；`0010` 图片 `media_images`（字节存 bytea，跟订单 / 商品行 / 包裹级联删除，JSON 备份里写 base64）；`0011` 订单积分 4 列 `orders.points_used / points_earned / points_status / pre_discount_amount`（v2.17.0，只加列）；`0012` 转运仓库 `forwarding_warehouses`（v2.18.0，编码唯一索引，进 JSON 备份）；`0013` `orders.system_eta`（v2.19.0，系统给的预计送达，只加列并回填没锁定的）；`0025` 发件人 / 链接域名（`source_records`）和站点判断来源 `orders.site_source`（v3，只加列；0014–0024 见 `migrate.ts` 里的说明）；之后每次改表在末尾追加新编号（如 `0004_xxx`），不得修改已执行条目。`tests/server/schemaDrift.test.ts` 校验 `schema.ts` 的表与列在迁移后都存在。

---

## 5. 数据流（主路径）

### 5.1 邮件进板

```text
IMAP / 手动粘贴
  → source_records
  → classify + extract
  → match
       ├─ 键齐 → 建/更新 order + package
       ├─ 缺键但有运单 → review_items（可一键确认）
       ├─ 亚马逊站点认不出且是新单 → review_items（unknown_site，选站后建单）
       └─ 非物流 / 模糊 → review 或忽略
  → 必要时生成 tasks（今日待办）
```

### 5.2 看板展示

```text
server orders
  → apiOrderToShipments / localToShipment
  → 筛选 / 搜索 / 分页
  → SummaryList；详情页看时间线与轨迹面板
```

### 5.3 物流刷新

```text
详情打开 / 手动刷新 / poll
  → trackRefreshPolicy（已签收跳过；在途有冷却）
  → providers (mock | 17track | trackingmore | ship24 | kuaidi100)
  → events 指纹去重写入
  → audit_logs 记录
```

### 5.4 Notion（v3 已撤下）

日同步和页面都不再调用；`notionMirror`、`notion_mirrors` 表和导入代码保留到下一个大版本。

---

## 6. 外部依赖与配置

环境变量模板见 `.env.example`（密钥只放服务端）：

| 类别 | 典型变量 |
|------|----------|
| 库 | 看板只用 PGlite（`PGLITE_DATA_DIR`）。`DATABASE_URL` / `POSTGRES_PASSWORD` 只给 drizzle-kit 和可选的 `docker-compose.yml` Postgres（v2.36.2：端口只绑 127.0.0.1，密码必须在 `.env` 设，不再写死） |
| 邮件 | 可选：设置页「邮件接入」（v2.27.0，授权码加密、只写不读，优先；v3.4.0 起可以接多个）或 `.env` 的 `MAIL_*`（IMAP，只能一个；页面上加了邮箱就不再读它）。v1.x 明文保存的旧 `mail` 块启动时删除（`appSettings.dropPageMailSettings`）；不配时数据靠手动导入或 `POST /api/source-records` |
| Notion | `NOTION_*` |
| 轨迹 | 推荐在「物流供应商」页设置（`PROVIDER_SETTINGS_PATH`，默认 `data/provider-settings.json`）；`.env` 仍可用：`TRACK_PROVIDER` · `TRACKINGMORE_API_KEY` · `SHIP24_API_KEY` · `AFTERSHIP_API_KEY` · `KUAIDI100_*` · `KDNIAO_*` · `SF_*` · `TRACK_WEBHOOK_TOKEN` 等 |
| 监听 | `API_HOST` · `API_PORT`（默认 `127.0.0.1:43125`）· `VITE_DEV_HOST` |
| 防护 | `API_ALLOWED_HOSTS` · `VITE_ALLOWED_HOSTS`（Host 白名单）· `API_MAX_BODY_BYTES`（默认 2 MB） |
| 存放位置 | 推荐在「设置 → 数据存放位置」选（指针 `data/storage-location.json`，`STORAGE_LOCATION_PATH` 可改）；`.env` 的 `PGLITE_DATA_DIR` / `APP_SETTINGS_PATH` / `PROVIDER_SETTINGS_PATH` / `BACKUP_DIR` 优先 |
| 升级 / 恢复 | 页面「设置 → 版本更新」（v2.6.0，`GET|POST /api/settings/update`）或 `npm run upgrade` / `npm run rollback`（`scripts/upgrade.mjs`、`rollback.mjs`，共用 `scripts/lib/release.mjs`、`restoreSnapshot.mjs`）；回退先列出升级后录了什么（`enteredSince`），再让人选只退代码还是连数据一起退（v3.1.0）；启动顺序：数据存放位置 → 日志 → 待恢复 → 开库 → 升级前备份 → 迁移 → 自检（失败 → 恢复模式） |
| 日志 | `LOG_KEEP_DAYS`（默认 14）· `LOG_MAX_MB`（默认 20）· `LOG_DIR`（默认数据文件夹下 `logs/`）· `LOG_FILE=0` 关闭 |
| 备份 | `BACKUP_INTERVAL_HOURS`（默认 24，0 关闭）· `BACKUP_DIR`（默认 `backups/auto`）· `BACKUP_KEEP`（默认 14）· `BACKUP_PASSWORD`（可选，备份加密；优先于设置页） |
| 容器 | `API_TRUST_CONTAINER_NETWORK`（仅 `compose.yaml` 设置：私网来源按本机处理，前提是端口只绑 127.0.0.1） |
| 汇率 | 无需 key；`FX_REFRESH=0` 关闭自动联网（测试默认关） |
| AI 模型 | 推荐在「设置 · AI 模型」填（v2.53.0，`AI_SETTINGS_PATH`，默认数据文件夹的 `ai-settings.json`，Key 加密）；`.env` 可选 `ANTHROPIC_API_KEY`（页面没填 Claude Key 时用） |
| 定时 | `DAILY_SYNC_MINUTES`（日同步，默认 360，0 关闭）· `TRACK_POLL_MINUTES`（设置页「自动查件」优先）|
| 邮件增量 | `MAIL_SYNC_LIMIT`（首次回扫封数）· `MAIL_SYNC_BATCH_MAX`（增量单次上限，默认 500） |

### 物流供应商层（`scripts/providers/`）

```text
catalog.mjs   供应商目录：分类、字段（哪个是密钥、对应 .env 变量）、获取方法、测试方法、适配器
settings.mjs  设置页保存的选择和凭证 → data/provider-settings.json（0600，不进库、不进备份/导出；v2.66.5 起每个值加密，旧明文第一次读到时改写）
index.mjs     统一入口：resolveProvider / queryWithActiveProvider / providerCatalog / testProvider
errors.mjs    错误归类 auth / quota / not_found / invalid / network / upstream / empty / carrier_mismatch
carrierCodes.mjs  v2.61.1 看板承运商名称 → TrackingMore courier_code（认不出返回 undefined）
<适配器>.mjs   trackingmore · seventeentrack · ship24 · aftership · kuaidi100 · kdniao · sfexpress · mock
```

- 适配器统一接口：`query(运单号, 承运商提示, apiKey, creds) → { ok, events[{time, description, location}], carrier, status, message, provider }`，失败抛 `"<名称> <HTTP码>: 说明"` 交给 `errors.mjs` 归类。
- **选哪家**：设置页手动选择优先，且严格：选中的那家缺密钥时查件直接返回「未配置密钥」（auth），不回退别家或 mock。没选过时按 `.env`：`TRACK_PROVIDER=<编号>`（缺密钥回退 mock 并带警告）或 `auto`（TrackingMore → 17TRACK → Ship24 → AfterShip → 快递100 → 快递鸟 → mock；顺丰直连只查顺丰单，不参与 auto）。
- **凭证来源**：每个字段先看设置页，空的再看 `.env`。目录接口只返回「是否已配置 / 来源」，密钥字段永远不返回值；非密钥字段（如快递100 customer、快递鸟用户ID）会显示当前值。
- **测试连接**：有「只验密钥」接口的用它（TrackingMore / AfterShip 列承运商，17TRACK 查额度，Ship24 列承运商，快递鸟单号识别 2002，顺丰用一次签名请求），不扣查询次数；快递100 没有，用示例单号查一次，查不到也算密钥有效。填了单号则真查一次。
- **签名**：快递鸟 `DataSign = Base64(md5十六进制小写(RequestData + AppKey))`；顺丰 `msgDigest = Base64(MD5原始字节(URLEncoder(msgData + timestamp + checkWord)))`；快递100 `sign = MD5大写(param + key + customer)`。快递鸟和顺丰的签名细节各方资料不一，按最常见写法实现，**尚未用真实密钥验证**，以「测试连接」结果为准。
- **TrackingMore 按承运商查**（v2.61.1）：包裹承运商认得出时只取该 `courier_code` 的记录，没有就按它登记（被认成别家也是）；查询成功但 `data` 为空也登记；登记被拒 / 「已存在」却取不到时返回 `carrier_mismatch`。界面上的常用承运商标签在 `src/components/CarrierChips.tsx`。
- 设置变更写审计（`provider.select` / `provider.credentials`），只记字段名不记值。

---

## 7. 测试与样本

| 区域 | 位置 |
|------|------|
| 领域单测 | `tests/domain/*` |
| 启动器装依赖 | `scripts/launch.mjs` 的 `dependenciesWork`：缺依赖、或 v2.66.5 起已装版本和 `package-lock.json` 不一致（`scripts/lib/staleDeps.mjs`，测试 `tests/staleDeps.test.ts`）就 `npm install`，装完还原 npm 改写的 lockfile（v2.66.3） |
| 仓库不放真实资料 | `tests/repoHygiene.test.ts`：（v2.66.6 加：邮政格式运单号只许编造写法）数据目录 / 快照 / 数据库 / 设置文件不进 git，大文件拦截，邮件样本必须标 `desensitized`；v2.66.1 起再查文字：数字开头的 QQ / 网易邮箱（真账号）和带真实 ID 的 Notion 链接都不许出现（占位 `0000…`、`0123456789abcdef…` 除外）。只认格式，认不出名字和真单号，新增样本仍要用编造的值 |
| API / 服务 | `tests/server/*` |
| 前端 lib | `tests/*.test.ts` |
| 供应商 | `tests/providers.*` |
| P0 邮件样本 | `p0/samples/emails` + `expected` + `coverage-matrix.md` |
| 数据接入 / 设置 | `tests/server/settingsHttp`（旧版保存的授权码启动时删除、页面邮箱接口已去掉、脚本推送邮件 → 去重 → 识别、直接建单加运单、跨站推送被拒） · `dataIntakeExamples`（设置页的示例原样执行：Windows CI 用 PowerShell 5，其他用 curl；有无访问密码、中文不乱码） · `appSettings`（`.env` 邮箱）· `mailSettings`（v2.27.0 页面填邮箱：加密、只写不读、登录成功才存、页面优先于 `.env`） · `mailboxes`（v3.4.0 多个邮箱：逐个读、各自暂停、去重、停用、旧设置兼容、不外露） · `tests/mailProviders`（服务商目录） |
| 真起服务的测试 | `tests/server/helpers/testServer.ts`：用当前 node 直接起 tsx（不经 `npx`），单独的进程组，结束时整组关掉（Windows 用 `taskkill /T`）；数据库、设置、日志、备份都放临时文件夹，后台任务默认关闭。v2.51.1 起拆出 `testServerEnv` / `spawnTestServer` / `stopProcessTree`，给需要自己管进程的测试用（同端口第二个看板、模拟启动器按退出码 75 重启）；`tests/server/testServerUsage.test.ts` 保证没有测试绕开它 |
| AI 助手页 | v2.66.0 `pages/AiAssistantPage.tsx`（侧栏 `aiAssistant`，默认置顶在 trackWatch 后面；`boardNav.withAiAssistantPin` 给存过置顶的补一次，标记 `wuliu.pins.aiAssistant`）。三栏沿用 `.aia` 布局，页面专用 `.aiw-*`。会话存储 `lib/aiSessions.ts`：localStorage `wuliu-ai-chat-sessions`（≤30 个 × 60 条）+ 当前会话 `wuliu-ai-chat-current`，改动发 `wuliu:ai-chat-sessions` 事件（别的标签页走 `storage` 事件）；第一次读时从旧的 sessionStorage `wuliu-ai-chat` / `wuliu-ai-chat-history` 搬。逻辑 `lib/useAiConversation.ts`（`useSyncExternalStore` 订阅；`send` / `retry` / `regenerate` 记住会话 id，回答写回原会话；`pending` 只对等回答的会话为真），显示 `components/AiChatParts.tsx`（`AiMessageList`、`ToolFold`、`RefTable`、`StageBars`、`ActionCard`、`PickPanel`）。`.ai-chat-tools` / `.ai-chat-ref` 的样式用 `:is(.ai-chat, .aiw)` 两处共用。「在抽屉中打开」= 回主界面 + `openAiChat()`（抽屉读的就是当前会话）。测试 `tests/aiSessions.test.ts` |
| AI 对话抽屉 | v2.55.0 `components/AiChatDrawer.tsx`（App 里常驻，Ctrl+J / ⌘J 或顶栏 `BoardTopBar.extra` 按钮开关，非模态、无遮罩）；`lib/aiChat.ts`：`askAi` 等接口、`openAiChat()` / `onOpenAiChat()` 全局事件（AI 解读卡「追问 AI」用）、对话记录（v2.66.0 起见「AI 助手页」一行）、`parseBlocks` 安全排版。回答里的包裹按 `serverPackageId` 找 `pageId` 打开详情。测试：`tests/aiChat.test.ts`、`tests/server/aiChat.test.ts`。v2.56.0 按 Stitch v1.7.1：480px + `.ai-chat-backdrop` 遮罩、`aria-modal`、Tab 循环；顶部换模型（存在 `ChatStore.model`）、历史（`archiveChat` / `loadHistory`，sessionStorage `wuliu-ai-chat-history`，10 段）；`ToolFold`、`RefTable`、`StageBars`、出处角标、复制 / 重新生成 / 有用没用（`POST /api/ai/logs/:id/feedback` → `ai_calls.feedback`，迁移 0024）；底部 `QUICK_PROMPTS`、`PickPanel`（App 传 `pickList`）、本月用量 |
| AI 分析页 | v2.60.0 `pages/AiAnalysisPage.tsx`（侧栏「工作台 › AI 分析」，懒加载）：三栏（会话 / 对话分析 / 引用）；会话、固定都在 `lib/aiAnalysis.ts`（localStorage `wuliu-ai-analysis`、`wuliu-ai-analysis-pins`，出处角标 `citeSegments`、导出 `sessionMarkdown`）；表格和趋势图 `components/AnalysisView.tsx`（分析页和主界面 `PinnedAnalyses` 共用）。只在提问时运行。 |
| 世界时间 | v2.57.0 `components/WorldClock.tsx`（App 通过 `BoardTopBar.extra` 放在「AI 助手」左边，传订单平台列表；面板打开时读 `/api/warehouses`）；`lib/worldClock.ts` 纯函数：`zoned`（Intl 算当地时间和偏移）、`isDst`、`cityRow`（时间、前一天、时差、`cityStatus`、仓库 `minutesToOpen`）、`associations`（仓库城市 / 国家、平台国家 → 城市）、设置 `normalizePrefs` / `visibleCities` / `addCity` / `removeCity` / `moveCity`（localStorage `wuliu-world-clock`）。测试：`tests/worldClock.test.ts` |
| 运单 AI 解读 | v2.54.0 `components/AiExplainCard.tsx`（详情主栏最上面；react-query 键 `["ai-explain", packageId]`），`DetailStitchBody` 给时间线行加 `data-ev-key`、被引用的行带「✦ AI 引用 · 事件 N」、点依据时框出（`data-ai-focus`）；共用纯函数 `lib/aiExplain.ts`（编号、JSON Schema、解析、引用校验）。日志页 `AiLogSettings` 的「撤销这次操作」。测试：`tests/aiExplain.test.ts`、`tests/server/aiExplain.test.ts` |
| AI 模型 / AI 操作日志 | v2.53.0 `components/AiModelSettings.tsx`、`AiLogSettings.tsx`（设置目录 11、12）、`AiStatusNotice.tsx`（四种状态，后续抽屉和运单解读共用）；`lib/aiApi.ts` 调 `/api/ai/*`，react-query 键 `["ai-settings"]`、`["ai-logs", …]`；模型目录、默认模型、费用、预算、脱敏是 `lib/aiCatalog.ts` 的纯函数（服务端也用）。测试：`tests/aiCatalog.test.ts`、`tests/server/aiFoundation.test.ts`（本机假服务真走 HTTP） |
| 运单详情 · 选择仓库 | v2.52.0 `components/DetailWarehousePicker.tsx`（在 `DetailStitchBody` 的收发路线里）：读 `["forwarding"]` 和 `["warehouses"]` 两个 react-query 缓存，在仓票数用 `packagesByWarehouse`（需要 App 一路传下来的全部包裹）；分组、搜索、标记、显示文字在 `lib/warehousePick.ts`；保存走 `PUT /api/forwarding/:id`（沿用本单转运商，只改仓库），成功后让 `["forwarding"]` 失效。「＋ 新建自定义仓库」用 `presetWarehouseNew`，转运仓库页打开时直接进新建表单 |
| 安全头 / 令牌 / 登录 | `tests/server/boardAuthHttp`（真起服务：每个响应带安全头；错误令牌不论长短都拒；查件推送令牌；登录：输错 401、输对得 HttpOnly cookie、篡改的 cookie 401、保持登录 30 天、退出、跨站登录被拒、试错限流 429） · `sessionCookie`（签名、过期、篡改、换密码失效、签名只认唯一写法） · `auth`（`tokensMatch`、会话 cookie） · `requestGuard`（IP 地址放行） · `lanUrls` · `bundleSecrets`（构建出的页面不含访问密码） · `logFile`（打码） |
| 防护 / 路由 / 迁移 | `tests/server/requestGuard` · `router` · `schemaDrift` · `mailCheckpoint` · `mailIngestTx` · `httpErrors` · `errorLeakHttp`（真起服务：非法编号 404、响应不含 SQL、备注只收文字） |
| 性能相关 | `tests/server/listOrdersBatch` · `respondGzip` · `syncNotionStatus` · `readCache`（写入计数、读缓存不回旧数据） · `forwardingEquivalence`（新旧转运识别一致、只读） · `tasksCache` · `tests/intlCache` · `globePlan`（地球按线合并、光点上限、取点一致） · `shanghaiDayFast`（固定 +8 和格式器写法一致） |
| 升级 / 恢复 / 自检 | `tests/server/safeData` · `recoveryHttp`（真服务端 + 模拟启动器：损坏数据库 → 恢复模式 → 选备份 → 自动重启；设备份密码 → 加密备份 → 换密码 → 用旧密码恢复） · `backupEncryption`（加解密、篡改、密码来源、换密码后的恢复、离线脚本） · `storageLocation` · `logFile` · `aboutHttp` |
| 发布冒烟（CI） | `scripts/ci/release-smoke.mjs`：双击启动 → 构建页面 → 从页面重启 → 升级前备份 → 升级检查 → 回到上个版本（Windows 上走 `.bat`）→ 上个版本在回退后的数据上启动。会切换代码版本，只在 CI 或临时克隆（`--force`）里跑 |
| 强度测试（手动） | `scripts/perf/`：`npm run perf:seed / perf:api / perf:ui / perf:burst / perf:click / perf:page`，方法与基线见 [`PERF.md`](./PERF.md) |

`npm test` 默认最多 2 个并发（`VITEST_MAX_WORKERS` 可调）。CI：v2.66.4 起两个工作流**只能手动触发**（私有仓库免费分钟数快用完）：`.github/workflows/ci.yml` 的 `check`（Linux：lint、类型检查、构建、全量测试）、`.github/workflows/windows.yml` 的 `windows`（`npm run test:windows`：路径 / 文件 / 进程相关测试 + 发布冒烟）。平时合并前在本地跑同样的检查：Linux 全量在开发机，`npm run test:windows -- --force` 在用户 Windows 电脑的临时克隆里（`--force`：冒烟会切换版本，不在 CI 里时只肯在临时克隆跑；`%TEMP%\board-local-ci`，冒烟用 43190 端口和临时数据），步骤见 `AGENTS.md`「版本管理」。

---

## 8. UI 信息架构（用户视角）

v2.0.0 起各页按 Stitch 设计稿（_1–_17）排版，v2.2.0 按设计稿第二版（_1–_20）补了细节（复制按钮、详情顶部操作、核实队列提示条与「最近已处理」、清单页码、账单状态列、重刷确认框、停更卡片左侧琥珀竖条）。「去承运商官网查询」由 `src/lib/carrierSite.ts` 按承运商名字找官网查件页，认不出的用 17TRACK，只在用户点击时打开新标签页；清单页码由 `src/lib/pageWindow.ts` 算。设计稿：深藏青侧栏、浅灰画布、白卡片、深青绿主按钮 `#0F766E`；标题 Mulish、正文 Lato、单号 Source Code Pro，三种字体用 `@fontsource` 打包进页面（只含拉丁字符，中文用系统字体，不连 Google）。

1. **今日待办** — 待跟进事项；可看邮件主题 / 排队时间；点进原文件  
2. **待核实** — 抽取不完整或需人工确认；支持批量确认有运单项  
3. **运单台账** — 票名（优先物品名）、价格、状态筛选与搜索（含备注）；右上「＋ 手动录入」  
4. **详情** — 备注、商品信息、时间线、轨迹刷新（终态有缓存策略）、完成包裹  
5. **工具区** — 邮件同步、手动导入、供应商状态  
6. **账单** — 每单按下单日汇率折合人民币；年 / 月 / 平台 / 币种合计，未计入的列原因，导出 CSV  
7. **日历**（v2.3.0）— 月视图 / 列表视图；预计到达 / 签收、需跟进、待办（逾期放今天）、核实、费用五类按日期放；点某天看全部并可新建待办。只读，不新增表  
8. **汇率换算** — v2.3.0「关联订单」：搜订单自动填金额币种；「写入该订单账单」把采用的汇率锁到 `orders.fx_rate`，账单状态「手动汇率」，「清除锁定」恢复。上面是设计稿的「物流费用快速换算」和常用币种汇率（v2.0.0），下面是完整计算器。随身汇率核心（`src/fx/core`，`scripts/sync-fx-core.mjs` 重新复制）；计算器样式界面（显示屏 + 4×5 键盘、电脑键盘输入，v1.8.0）；折扣 / 税 / 退税 / 刷卡手续费；「记成订单」；计算历史（`src/lib/fxHistory.ts`，存浏览器 localStorage，最多 50 条，v1.9.0）  

---

## 9. 架构约束（评审后）

- **正式台账（方案 13）**：看板只读写服务端 DB，没有第二个数据源。录入失败或 API 离线时直接报错、保留表单内容，不再存本机草稿；旧本机草稿是只读存档，经「试导入对照」一次性入库后标记 `importedAt`；Notion 快照只在服务端读取（`server/data/` 或 `data/`），前端目录里没有快照文件。  
- **运输段**：独立表 `package_legs`（`packages.stage` 为当前/最新段镜像）；到仓关闭该段（T07）并可 `POST /api/packages/:id/legs` 开启下一段；旧轨迹不回退；`POST …/correct-stage` 可审计更正；详情展示段列表。   v2.58.0：`addFollowupLeg`（运单详情手动加入后续单号：查重、去空格转大写，走 `openPackageLeg`，审计里记上一段原来的 `prevClosedAt`）、`removeLastPackageLeg`（只删最后一段，按审计恢复上一段开 / 关和包裹单号）；页面 `components/FollowupLegForm.tsx`、`lib/legsApi.ts`。   v2.62.1：运输段跟着包裹走（`mirrorPackageOntoOpenLeg`）时一律用包裹**当前**的行：`refreshPackageTrack` 在查件服务回话后重读包裹，查询期间单号被改就丢弃结果；签收 / 撤销 / 更正用 `update … returning()` 的行。
- **履约覆盖（G1）**：整单「已签收」需商品数量覆盖已知包裹（或人工 `POST /api/orders/:id/confirm-fulfillment`）；仅包裹齐而件数不足 →「部分签收」/「待核实」。  
- **整单取消（T17）**：`order_items.cancelled` + `POST /api/orders/:id/cancel`；明细全取消或包裹全取消 →「已取消」，不得借零剩余件数判「已签收」。  
- **合箱（v3）**：`GET|POST /api/consolidations` · `PUT|DELETE /api/consolidations/:id`（填改单号 / 拆开）· `POST /api/consolidations/:id/costs` · `GET|POST /api/packages/:id/costs` · `DELETE /api/costs/:id`。同单号的包裹查件只查一次（`trackRefresh.ts` 的 `siblingIds`）。
- **拆箱和旧合箱（T09）**：旧的 N→1 写法已撤下，数据保留 · `POST /api/consolidations/split`（1→M）；最终履约只计 outbound；合箱 outbound 继承 inbound 槽位，拆箱各 outbound 槽位为 1；母件/入库件不再挡「已签收」。验收对照见 `docs/ACCEPTANCE_MATRIX.md`。  
- **商品分配（§5.2）**：`order_item_allocations` · `PUT|GET /api/orders/:id/allocations`；有分配时履约槽位按分配数量计，未分配关联包裹不挡关单。  
- **人工完成撤销（§5.4）**：`POST /api/packages/:id/complete/undo`（仅 `user_complete`）；`POST /api/orders/:id/confirm-fulfillment/undo`；清单「撤销」与详情「撤销履约确认」。  
- **列表单位**：主列表仍为运单卡；分页文案分列「运单卡 · 单」（见 `boardUnits`）。  
- **字段锁（T11）**：`orders.field_locks` + `row_version`；人工 `PATCH /api/orders/:id` 锁定备注等字段；邮件重解析跳过锁定值并审计候选冲突；核实 resolve 可带 `expectedVersion`（409）。  
- **持久同步作业（T02–T04）**：`notion_mirrors` 保存 `target_version` / `synced_version` / 租约 / `uncertain`；建单与人工修正入队镜像意图；过期租约可回收；远端已建页但本地回执丢失时先对账再写；来源处理中标记 `processing`，崩溃后可续跑。  
- **PGlite 互斥 / 停写（T15）**：数据目录旁路 `*.lock.json` 区分 runtime/maintenance；backup/restore/migrate/export 与 API 互斥；`POST /api/ops/write-freeze|unfreeze` 系统停写；`npm run db:restore-drill` + vitest 独立目录恢复并核对人工锁/履约/镜像作业。  
- **导入闭环（G2 / T12）**：`import_batches` + items；`POST /api/import/preview` 绑定 `ledger_digest`；`…/commit` 校验 digest、支持 `idempotencyKey` 与 `limit` 部分提交续跑；提交租约防并发（`lease_held` / 同键 `inProgress`）；过期租约回收 + `processing→planned`；试导入面板可生成预演并提交。  
- **邮件处理认领（T01）**：`processSourceRecord` 对 `pending/failed` 原子 claim；新鲜 `processing` 租约内并发返回 `in_progress`；租约过期可崩溃续跑（T02）。
- **邮件单事务（B1）**：认领之后的全部业务写入与来源最终状态在一个事务内提交；出错整体回滚并把来源标为 `failed` 等待重试。
- **邮件增量（B2）**：按 `mail_checkpoints` 的 UID 断点拉新邮件；首次或 `UIDVALIDITY` 变化时回扫最近 `MAIL_SYNC_LIMIT` 封；按 Message-ID 去重兜底。
- **轮询不重叠（B4）**：查件上一轮未完成时跳过本轮。
- **列表查询不逐行查库**：整表接口（如 `listOrders`）用批量查询 + 内存分组，禁止在循环里逐单查询（2000 单时会从 0.3 s 退化到 5 s）。
- **操作后只刷新相关订单**：单个订单 / 包裹的写操作成功后用 `patchServerOrders` / `patchOrdersForPackage`（`src/lib/orderPatch.ts`）刷新受影响的订单；只有批量操作才整表 `refreshServerOrders`。结果统一用 `notify()` 弹底部提示（`Toast`）。
- **前端格式化器复用**：数字 / 日期格式化一律用 `src/lib/intlCache.ts` 的 `numberFormat` / `dateTimeFormat`，不要在渲染或循环里 `new Intl.*`。上海时间「YYYY-MM-DD HH:mm」用 `src/lib/shanghaiTime.ts` 的 `shanghaiMinute`（固定 +8，v2.6.1），卡片列表里不要逐张 `Intl.format`。
- **大量可选项不要整列画出来**：几千个包裹 / 订单让人挑时用 `src/components/SearchPick.tsx`（搜索 + 只显示前 30 个，v2.6.1），不要 `<select>` 或勾选框列表全量渲染。  
- **正式切换（G3）**：停写窗口内豁免 import preview/commit/reconcile/release；`GET|POST …/reconcile` 对账与确认；`POST …/release` 放行并可解冻；**T18** webhook/mail 停写期入队 `deferred_inbounds`，解冻自动冲刷；**T16** `GET /api/ledger/delta?since=`；本机草稿 `source=local_packages` 走同一批次；详见 `docs/G3_CUTOVER.md`。  
- **迁移 provenance（T13）**：`GET /api/import/batches` 返回 `releasedAt`/`reconciledAt` 与 `latestReleased`；工具区 `ImportCutoverBar` 展示最近放行批次。  
- **同步可靠性（G4）**：T05/T06；镜像 `retry_wait` + `mode=due` + `Retry-After` + `NOTION_MIRROR_MINUTES`；邮件积压 `sweepUnprocessedSources`；`createOrder` 事务绑定镜像意图（T03）；日同步含到期镜像冲刷；详见 `docs/G4_SYNC.md`。  
- **发布收尾（G5）**：`npm run start` 单进程托管 `dist/` + `/api`（`SERVE_DIST`）；`npm run restart-drill` 进程重启演练；静态资源不经看板令牌；运行清单见 `docs/G5_RELEASE.md`。  
- **观察期清理门槛（§10.6）**：`GET /api/ops/observation` + `npm run observation:cleanup` 默认 dry-run；归档遗留仓库内快照须 `readyToArchiveSnapshot` 且 `--apply --i-have-backup`；本机 `localStorage` 草稿键仅提示手动清理。  
- **快照路径（§9.2）**：默认 `data/orders-snapshot.json`；`npm run sync:notion` 写入该路径；读取也兼容旧版本留在本机的 `server/data/notion-snapshot.json`（v1.6.0 起不进 git，仓库里不放任何真实资料）；`snapshotPath.ts` 统一解析。  

- **访问**：
  - 默认 `API_HOST` / `VITE_DEV_HOST` 回环。
  - 团队访问：`API_HOST=0.0.0.0` 加访问密码 `BOARD_API_TOKEN`。页面先登录（`LoginPage`，`/api/session`），服务端签发会话 cookie（HMAC 签名，`HttpOnly`、`SameSite=Strict`，https 时 `Secure`；30 天或 12 小时）；改密码即全部失效。
  - 密码不进前端包：前端不再读 `VITE_BOARD_API_TOKEN`，`tests/server/bundleSecrets` 用设了该变量的环境构建页面并检查产物。
  - 登录每分钟每地址 10 次、输错慢回 400 ms、记日志（不记密码）。
  - 任一接口回 401 时，页面切回登录页（`LOGIN_REQUIRED_EVENT`）。
  - 禁止匿名远程读写。
- **依赖**：`npm audit` 0 个漏洞。drizzle-kit（只作可选工具，迁移是 `server/db/migrate.ts` 手写的）经 `@esbuild-kit/core-utils` 带着 esbuild 0.18（GHSA-67mh-4wv8-2f99，开发服务器可被别的网站读取）；`package.json` 的 `overrides` 把它换成 0.25.12，`drizzle-kit generate` 实测仍可用。
- **安全头**：每个响应带防嵌入（防点击劫持）、`nosniff`、`no-referrer`、`Cross-Origin-Resource-Policy`（`server/http/securityHeaders.ts`）；看板页面另带完整 CSP（v2.36.1）。
- **猜密码限流**：页面登录 `login`、密码请求头 `board_token`、查件推送令牌 `webhook_token`，各自每分钟每地址 10 次（v2.36.1 补后两个）。
- **浏览器防护（A1/A2）**：Host 白名单防 DNS 重绑定；跨站 / 跨源写请求拒绝；带体写请求必须 `application/json`；webhook 例外（自有令牌）。  
- **防重**：`source_records.dedupe_key` 唯一；已 `processed`/`ignored` 的来源处理幂等；事件 `(object, fingerprint)` 唯一。  
- **同步可见**：`DailySyncBar` 展示最近 `sync_runs`。  
- **备份**：API 运行时每日自动快照到 `backups/auto`（`autoBackup.ts`，保留 14 份）；`npm run db:restore -- --from <快照.tar.gz 或目录>` 恢复；`npm run db:backup`（目录拷贝，须先停 API）；`npm run db:export` / `GET /api/ledger/export`（一致性 JSON）；恢复演练见 `tests/server/ledgerBackup.test.ts`。  
- **双时钟**：详情面板区分「运输段 / 最近物流事件 / 上次拉轨迹」（`track-meta` + `packages.lastEventAt`）；列表 `eventAt` 与「需关注」只用物流事件 `occurredAt`，不用订单 `updatedAt`（轮询写时钟）冒充。  
- **限流**：`mail/sync`、`track/poll|refresh`、`notion` 镜像、`ledger/export` 滑动窗口限流（`API_RATE_*`）。供应商状态只报密钥是否配置，不回片段。  
- **自动同步**：邮件 / 查件轮询 / 日同步共用 `sync_runs`（`mail_sync` · `track_poll` · `daily_sync`）；同 kind 互斥锁；日同步由服务端按 `DAILY_SYNC_MINUTES` 定时跑，页面不再在打开时触发；今日同步条显示上次成功、下次计划和各步结果，页面打开时每 2 分钟看一次状态，服务端跑完新一轮就刷新数据；`TRACK_POLL_MINUTES` 定时任务同样落库。  
- **供应商错误分类**：`scripts/providers/errors.mjs` 归一为 auth/quota/not_found/invalid/network/upstream/empty；详情刷新与 `sync_runs.error` 带可读标签，不把失败误判为包裹丢失。  
- **Ship24**：`TRACK_PROVIDER=ship24` 或 auto 在仅有 `SHIP24_API_KEY` 时启用；`POST /trackers/track` 幂等建单并同步回事件；无密钥时回退 mock。  
- **运维可观测**：`GET /api/audit` 列出最近操作；`GET /api/health` 仅 `ok` + `authRequired`；`GET /api/ops/health` 含 sync / 供应商配置态（不回密钥）；工具区展示最近审计；webhook 归一 generic / Ship24 载荷。  
- **T14 访问边界**：配置令牌后无凭证不可读订单/原邮件、不可触发 mail/track/notion 同步；登录后用会话 cookie 访问；`.env` 里残留 `VITE_BOARD_API_TOKEN` 时启动器提示可删（不再打进页面）；Vite `VITE_ALLOWED_HOSTS`（默认 `all`，可收紧为名单）。  
- **快递100**：`TRACK_PROVIDER=kuaidi100` 或 auto 在仅有 `KUAIDI100_CUSTOMER`+`KUAIDI100_KEY` 时启用；`poll/query.do` + MD5 签名；顺丰等可配 `KUAIDI100_PHONE`。  
- **台账导出 UI**：工具区「下载台账 JSON」调用 `GET /api/ledger/export`，浏览器保存一致性备份（与 `npm run db:export` 同源）。
