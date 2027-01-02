# 物流看板 · 后端结构

> 从 [`ARCHITECTURE.md`](./ARCHITECTURE.md) 的 §4 拆出来的（单个文档最多 12 万字节），编号不变。前端、数据流、测试、架构约束还在那边。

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
| `routes/mailInbox.ts` | v3.15.0，全部只给管理员：`GET /api/mail/inbox`（`state` `mark` `run=last` `mailbox` `q` `after` `limit`）· `GET /api/mail/coverage` · `POST /api/mail/marks` · `POST /api/mail/marks/undo` · `POST /api/mail/sources/:id/useful`（和「预计几封」共用限次）· `POST /api/mail/sources/:id/move` · `GET / POST / DELETE /api/mail/senders`；收发格式在 `shared/contracts/mailInbox.ts` |
| `routes/track.ts` | `GET|POST /api/track?no=` 即时查件 · `GET /api/track/providers` · `POST /api/track/poll` · `POST /api/track/webhook`（`TRACK_WEBHOOK_TOKEN`；兼容 Ship24）· `POST /api/parse-paste` |
| `routes/providers.ts` | `GET /api/track/providers/catalog` · `PUT /api/track/providers/active` · `PUT|DELETE /api/track/providers/:id/credentials` · `POST /api/track/providers/:id/test`（限流 `provider_test` 10 次/分钟） |
| `routes/members.ts` | 成员（v1.7.0）：`GET/POST /api/members`、`PATCH /api/members/:id`（仅管理员）· `GET/PATCH /api/me`、`PUT /api/me/password`（成员改自己的名字和密码）；没设访问密码时不能加成员 |
| `routes/google.ts` | v2.7.0 `/api/google/*`：status、client（只写）、connect、callback（`auth.ts` 放行，靠一次性 state）、disconnect、calendar 设置、calendar/sync |
| `routes/settings.ts` | `GET /api/settings`（向导是否需要、邮箱状态只读：`.env` 是否配了、掩码后的地址；自动查件、当前供应商）· `PUT /api/settings/track`（改完立即重排查件定时器）· `PUT /api/settings/sync`（v2.4.0 同步时间，改完立即重排日同步）· `PUT /api/settings/setup` |
| `routes/orders.ts` | `GET/POST /api/orders` · `GET|PATCH /api/orders/:id`（v2.5.0 PATCH 可改 platform / orderNo / orderedAt / itemName，撞单 409） · `…/cancel` · `…/confirm-fulfillment(/undo)` · `GET|PUT …/parcels`（v3.11.0 一单几个包裹） · `GET|PUT …/allocations` · `PUT …/fx-rate`（v2.3.0 锁定 / 清除这单汇率）· `POST|DELETE …/packages` · `/api/consolidations(/split|/:id)` |
| `routes/packages.ts` | `POST /api/packages/:id/events|refresh|complete|complete/undo|tracking|correct-stage` · `GET …/track-meta` · `GET|POST …/legs` |
| `routes/tasks.ts` | `GET/POST /api/tasks`（v2.10.0 POST 可带 `trackingNo`，按单号挂到包裹）· `…/complete|ignore|due|reopen` |
| `routes/tableImport.ts` | v2.14.0 `POST /api/import/table`（≤ 1000 行，限流 `table_import`） |
| `routes/images.ts` | v2.13.0 图片：`GET /api/images?orderId=`（不带字节）、`GET /api/images/:id/full` · `/thumb`（长缓存 + sandbox CSP；PDF 按 `inline` 给、带转码的文件名，没有 `/thumb`）、`POST /api/images`（JSON base64，单独放宽到约 14 MB 请求体，限流 `image_upload`）、`POST /api/images/:id/main`、`POST /api/images/:id/kind`（v3.11.0 改类别）、`DELETE /api/images/:id` |
| `routes/warehouses.ts` | v2.18.0 `GET /api/warehouses`、`POST /api/warehouses`（201；编码重复 409 `code_taken`）、`PATCH /api/warehouses/:id`（不能改编码） |
| `routes/forwarding.ts` | v2.9.0 `GET /api/forwarding`（v2.17.1 起按写入计数缓存；`listPackageForwarding` 一条查询只传回可能有结果的包裹）、`PUT /api/forwarding/:packageId`；v3 `GET` 多带 `routes`（直邮 / 转运，没列出的是自动判断的直邮）、`PUT /api/forwarding/:packageId/route`（`direct` / `forwarding` / `null` = 改回自动） |
| `routes/taskLinks.ts` | v2.8.0 待办关联文档：`GET /api/task-links`（可带 `taskIds`）、`POST /api/tasks/:id/links`（`{urls}` / `{files}`）、`DELETE /api/task-links/:id` |
| `routes/review.ts` | `GET/POST /api/review-items` · `…/confirm-tracking` · `…/cleanup-non-logistics` · `…/needs-done`（v3.9.0 首页「办好了」，`{ids}` 只收列出来的） · `…/:id/resolve`（关联 / 确认 / 拆分后当场查件，最多等 8 s，结果在 `track` 字段） |
| `routes/ledger.ts` | `GET /api/ledger/export|delta|trial` · `/api/import/preview|batches(/:id/commit|reconcile|release)`。`trial` 没有 Notion 快照时回 200 + `ok: false`（v2.60.1，原 404） |
| `routes/fx.ts` | `GET /api/fx/rates`（旧了后台刷新）· `POST /api/fx/refresh`（限流 `fx_refresh` 6 次 / 分钟）· `GET /api/bill?year=` |
| `routes/sync.ts` | `GET /api/sync/status|runs`（status 含日同步 `daily`：最近一次、上次成功、下次计划）· `POST /api/sync/daily` · `GET|POST /api/sync/notion`（GET 的 `mirrors` 默认只含需处理的，`?all=1` 全量）· `GET|POST …/notion/import` |

新增接口：在对应 `routes/*.ts` 的数组里加一项；`tests/server/router.test.ts` 会检查没有两个接口认领同一路径。

> 访问控制：默认仅本机；配置访问密码（`BOARD_API_TOKEN`）后页面先登录（会话 cookie），Vite 边缘与 API 用同一个 `authorizeBoardRequest` 双检。Webhook 另用 `TRACK_WEBHOOK_TOKEN`（亦接受 `Authorization: Bearer`）。用自定义域名访问时需同时设置 `VITE_ALLOWED_HOSTS` 与 `API_ALLOWED_HOSTS`。

### 4.2 服务 (`server/services/`)

| 服务 | 职责 |
|------|------|
| `orders.ts` → `orders/` | `queries` 查询（最后轨迹、换单号的时间取自 `lastTrack.ts`）· `writes` 建单与字段写入 · `packageOps` 包裹关联/事件/完成 · `lifecycle` 状态回算、取消、履约确认 |
| `tasks.ts` | 待办开闭、恢复（`reopenTask`）、延期；`findPackageByTracking`（主单号或分段单号，不分大小写、忽略空格） |
| `reviewItems.ts` | 核实队列、批量建单；单号已在看板的（`orders/queries` 的 `trackingOwners`）并入不新建；关联时单号优先填进空包裹。v3.9.0：读列表时给要办事的信加 `needs`，批量收起和批量建单都跳过它们 |
| `mailIngest.ts` → `mailIngest/` | `config` 邮箱配置 · `sourceStore` 来源记录与积压清扫 · `process` 单封处理（单事务）· `imapSync` 按 UID 增量拉取（每批 10 封，可停止；错误去掉授权码）· `liveState` 正在拉取的进度（第几个邮箱）、停止请求、登录失败后暂停定时拉取（按邮箱记，重启或手动成功即恢复）· `state` 卡片状态 `mailState` · `manualImport` 手动导入 · `arrivals`（v3.5.0）旧邮件补到货日：读过的在 `process_result.arrivalDay` 留记号，只填空的 · `reviewSweep`（v3.6.0）回头对核实队列里的单号，`knownTracking` 并入，`deadEnd` 判断没单号的不进队列 · `needsRead` / `needsAction`（v3.9.0）从队列里的信现认「要你办的」，加上轨迹写着在等证件的包裹，并成首页的行、收掉；同一封只读一遍；`settleNeeds` 按轨迹收办好了的（核实项 `auto_done`，审计 `review.needs_done`），启动、日同步、查到新轨迹以后跑；`reopenNeeds` 撤销「办好了」· `senders` 发件人白名单，取地址用 `shared/domain/mailCompanies.ts` 的 `senderAddresses`。`arrivals`、`reviewSweep` 启动、日同步时跑。超过 10 万字的信先去排版代码再存。`sourceStore.upsertSourceRecord` 去掉 NUL 字符 |
| `mailCheckpoint.ts` | IMAP 断点：`UIDVALIDITY` + 最大 UID，规划本次要拉的 UID；按服务器 + 账号 + 文件夹分开记，几个邮箱互不影响 |
| `shared/mailProviders.ts` | v3.4.0 邮箱服务商名单，前后端共用；依据见 [`MAIL.md`](./MAIL.md)。分组、来源名在 `shared/domain/mailSources.ts` |
| `notionSync.ts` / `notionClient.ts` | v3 起不再使用（没有页面入口、没有定时），下个大版本连表一起删 |
| `trackRefresh.ts` | 调供应商、写事件、冷却与审计；查件定时器（间隔取设置页，其次 `TRACK_POLL_MINUTES`，改设置即时生效）；v3 一轮最多 `TRACK_POLL_BATCH`（50）个，按上次查件时间从早到晚取，没查过的最先；v3.4.1 没联网的审计记 `package.track_offline`，不算查过；v3.8.0 最新动态取 `newestTrackEvent`，不照查回来的最后一条写；v3.9.0 写进了新轨迹就调 `settleNeeds`，出错只记日志，不算查件失败；v3.14.0 查件补上承运商的，审计 `diff.carrier` 记补之前、之后写的什么 |
| `packageLegs.ts` | 运输段：第一段 `ensurePackageLeg`（补建的从建包裹时算起）、开新段 `openPackageLeg`、改当前单号 `setPackageTracking`、删最后一段。v3.8.0：改成另一个单号时，段的 `created_at` 改成现在，`received_at` 比它早的轨迹算错单号的；`newestTrackEvent` 取现在这个单号最新的一条（时间写在将来的、看板自己记的不算）；`claimTrackEvents` 把这次查回来、以前已经收过的轨迹认回现在这一段（同一个单号重新填的） |
| `upgradeGuard.ts` | 升级前自动备份：`data-version.json` + 迁移前快照到 `safety/pglite-upgrade-<旧>-to-<新>-…`；备份失败且有迁移 → 拒绝迁移 |
| `dbCheck.ts` | 启动自检：schema 里每张表完整 count 一遍（`checkDatabase`）。v3.9.1 起平时启动先 `quickCheck`（每张表都在、订单和包裹这 4 张读得出来）就打开页面，3 秒后在后台做完整的；刚恢复过备份、刚换过版本时照旧做完才打开。后台查出坏的：停下后台活、关库、换到恢复模式，开着的页面收到 503 `recovery` 自己换成恢复页。自动备份、异地备份、回收站清理等查完没问题才开始 |
| `snapshots.ts` | 备份列表（每日 + `safety/`，标出加密的）、待恢复（`restore-pending.json`，0600，下次启动、开库前执行，先备份当前；加密的备份在选择时就用密码试开，密码不对不做任何事）、上次恢复结果 |
| `../recovery.ts` | 恢复模式：开库 / 自检 / 升级前备份失败时只提供恢复接口，其余 503 |
| `../lifecycle.ts` | 从页面重启：启动器 `BOARD_SUPERVISED=1`，退出码 75 时重启；退出码 76（v2.6.0 `UPGRADE_EXIT_CODE`）时启动器改跑新版本的 `scripts/launch.mjs`（装依赖、构建、启动）；`BOOT_ID` 让页面知道重启完成 |
| `google/googleStore.ts` · `googleApi.ts` · `calendarSync.ts` | v2.7.0 Google 日历同步：`google.json`（凭据、令牌、设置；密钥和令牌加密，0600）+ `google-calendar-state.json`（事项 key → 日程 id / 内容哈希 / 开始时间）；OAuth 桌面客户端 + 本机回调 + PKCE，`calendar.app.created` 只写自建的「物流进度」日历；事项用 `src/lib/calendarItems.ts` 的 `buildCalendarIndex` 在服务端算（和日历页一致），日程 id = `wl` + sha1(key)；双向只回写待办时间；每次 ≤ 250 次写，被限流就停一分钟；`startCalendarSyncScheduler` 15 分钟 + 写入后一分钟；v2.8.0 待办的关联文档：云端硬盘文件作日程 `attachments`（`supportsAttachments=true`），其他链接写进说明 |
| `remoteImage.ts` | v2.14.0 从链接取图：`checkUrl`（http/https、默认端口、无账号）、`isBlockedAddress`（内网 / 本机 / 保留段）、解析后固定连接地址、最多 3 次跳转逐跳检查、10 秒 / 10 MB、`findPageImage`（og:image 等）、只收 JPEG/PNG/WEBP |
| `tableImport.ts` | v2.14.0 表格导入：按「平台 + 订单号」合单，`createOrder` + `linkPackage`（多单号）+ `setPackageForwarding` + `replaceOrderAllocations`；合并键重复进核实队列；返回每行的订单 / 商品行 / 包裹 id 给浏览器挂图片 |
| `productReuse.ts` | v2.28.0 复用商品信息：`productHistory`（最近 3000 个商品行按同名合并，最多 300 条）、`productReuseView`（常用商品 ≤ 8 + 历史）、`savePreset`（最多 8 个）、`deletePreset`、`copyProductImage`。表 `product_presets`（迁移 0015，进备份） |
| `addPackage.ts` | v2.16.0 添加包裹：`findPackageByTracking`（包裹或任一段单号）→ 已在追踪返回 exists；有 orderId 用 `linkPackage`，否则 `createOrder`（平台默认「本地录入」）；选了转运商 `setPackageForwarding`。复用的图和预设走 `productReuse`；`mediaImages.mainThumbsFor` 给列表一批订单各一张商品主图。v3.13.0 收 `items`（几样商品，旧的 `productName` 照样能用），回 `orderItemIds`，和填的先后一致 |
| `orderPoints.ts` | v2.17.0 订单积分：`checkPoints`、`setOrderPoints`（写 `orders.points_used / points_earned / points_status / pre_discount_amount` + 审计 `order.points_set`）。`orders.amount` 始终是实付 |
| `mediaImages.ts` | v2.13.0 图片：`sniffImage`（看文件头，只认 JPEG/PNG/WEBP）、`isPdf`（v3.10.0：只有 `DOC_KINDS` 面单 / 订单截图 / 其他 / 发票收 PDF，原样存，没有缩略图和宽高）、`decodeBase64`、`setImageKind`（v3.11.0：商品图、单据、发票之间改类别，主图让出来时换下一张顶上）、`addImage`（校验订单 / 商品行 / 包裹归属，第一张商品图自动成主图）、`setMainImage`、`removeImage`（删主图时同一行最早的接替）、`readImageBytes` |
| `orders/parcels.ts` | v3.11.0 一单几个包裹：`readParcels` 给「包裹和商品」卡片要的全部，`saveParcels` 在 `withOrder` 里一次存单号（`setPackageTracking` / `linkPackage`）、分配、每件价格、实付（`patchOrderFields`），半路不对抛 `Stop` 整个退回；操作记录 `order.parcels`，`diff.assigned` 是 true 的才算人分过。存完由路由在后台各查一次新单号。v3.14.0 编辑时后台补了承运商的（`filledSince` 看审计），退回去再比，一样就照存 |
| `orders/boxMarks.ts`、`whichBox.ts` | v3.18.5 几个包裹都在等单号时：`marksApart` 算各自哪几样能分清（比的是 `emptyParcel.ts` 认单号用的那几样），费用放在 `costLines`，看不到钱的角色按名字去掉；`askWhich` 写请人自己填的那句话。只有一个在等的不算，不多读 |
| `orders/carrierSwap.ts` | v3.18.6 前一个单号填反了包裹：`noteMailFill` 在信里没写快递、旁边还空着写了快递的包裹时记一笔 `package.mail_fill`；`swapsFor` 算哪几个能对调（`emptyBoxes` 用）；`swapCarrier` 换快递、`carrierTrackingKey` 和那一段物流，记 `package.carrier_swap`；`fixSwapped` 照后来的信改一次。真换在 `packageOps.ts` 的 `linkPackage`（`swap`），和填单号同一个事务 |
| `orders/parcelMarks.ts` | v3.18.6 从 `emptyParcel.ts`、`mailParcels.ts` 搬出来的：人在包裹上另外记的（`marksOn`、`marksKey`）、哪件在哪个包裹是谁分的（`whoPacked`） |
| `names.ts` 的 `trackedCarrierKey` | v3.18.6 查件时比是不是同一家：两种顺丰算一家，别的同 `carrierKey`。`trackRefresh.ts` 的 `sameNumberPackages` 和推送找包裹用它；只用来比，不改写着的名字 |
| `orders/mergeFees.ts` 的 `hostOf` | v3.18.6 已取消的包裹不带过来时，它的费用挂在哪个包裹：保留的单自己的、还在走的 → 别的还在走的 → 剩下的，每一档里独用的在前，再是先建的。合并和拆开后重新挂（`hostAgain`）共用 |
| `stock/reconcile.ts` 的 `paidOn` | v3.18.6 记在包裹上的费用分给谁：包裹取消了，按它所在的几张单剩下的货分；没取消的照旧（`inPackage`）。提示用的 `shared/domain/parcels.ts` 的 `feeGoesTo`、详情用的 `stock/view.ts` 的 `stockUnitDetail` 是同一条规则，`tests/server/goneParcelFee.test.ts` 把三处放在一起比 |
| `orders/parcels.ts` 的 `othersOf` | v3.18.7 共用这个包裹的别的单分不分得到它的费用（`in` 有货在里面，`share` 没在里面也有份），放在包裹视图的 `others`；`feeGoesTo` 照它写提示。清单抽屉（`src/lib/orderDrawer.ts` 的 `itemParcels`）和运单详情读同一个 `GET /api/orders/:id/parcels` |
| `orders/mailParcels.ts` | v3.11.0 发货、派送、签收信里写的商品分到各自的包裹：`packFromMails` 每次把这一单收到过的信合起来重算，重读、先后颠倒结果一样；怎么分在 `shared/domain/mailParcels.ts`，只在说得清时分。人分过的、还并着别的单的不动。v3.13.0 起亚马逊的信照它自己的包裹编号认（`shared/domain/shopParcel.ts` 从链接里读），信里的包裹是看板里哪一个由 `shared/domain/pairParcels.ts` 对：对上的、新的、说不准的、人删掉过的分开；新的先建一个没有单号的（`addBare`），每封信对上了哪个包裹记在它的 `process_result.packageId`。说不准的由 `mailedBoxes` 交给页面列出来 |
| `orders/addByHand.ts` | v3.13.0 人填一个单号（运单详情、录入、粘贴、我的转运）：这一单只有一个包裹在等单号的，填进它；有几个的回 409 说到哪里填；没有的照旧新建 |
| `orders/itemIds.ts` | v3.13.0 商品行的编号：各处按编号列，编号从小到大就是填的先后。一次填几样用 `idsInOrder`，往已有的单里加用 `idsAfter`（比现有的都大）。加商品行的地方都从这里取编号，不用数据库自带的随机编号 |
| `orders/wholeParcel.ts` | v3.13.0 一单只有一个包裹时，看不看得出整单都在里面（`allInOne`），`lifecycle.ts` 算订单状态时用 |
| `stock/arrivals.ts` | v3.13.0 件的到手日期 = 所在的包裹哪天到的，按先后找：挪走时记下的 → 签收轨迹 → 人标的已签收 → 同一包裹里别的件 → 最后一条动态。挪走、跟着整单算到手，各在操作记录里记一笔（`stock.left_parcel`、`stock.whole_order`），撤销时照着退回 |
| `mailIngest/mailRefs.ts` · `receivedBy` | v3.13.0 哪些信算一单收到过的：处理时算给它的，加上核实队列里归给它的（关联、新建、系统自己收掉的）。分包裹、看整单到齐没有都用这一个条件 |
| `mailInbox/` | v3.15.0「收到的邮件」：`list` 用一条 SQL 从来信、核实项、标记、待办现算每封是什么状态（不另存状态），翻页按时间 + 编号；`marks` 标记和待办、核实队列一起改，撤销照原样放回；`senders` 记住的发件人；`hints`（v3.17.2）把没归上的信再分一遍：写着的亚马逊订单号看板里有没有，没单号的是不是广告、收据（`shared/domain/mailNoise.ts`），看过的信记在内存里。标记只有这里写 |
| `mailIngest/changed.ts` | v3.15.0 一封信把单子改成了什么样：`watchOrders` 包住一次处理，要改单之前叫 `noteBefore`，处理完 `saveChanges` 把前后不同写进 `process_result.changed`，「认错了」时列给人看 |
| `mailIngest/move.ts` · `useful.ts` · `fetchOne.ts` | v3.15.0 认错了：锁住信和单，改归属，再走核实队列「关联已有」那条路往新单上补，原来那张只列不改（`movedFrom` 里的单以后不再列这封信）；这封有用：没存正文的用 `fetchMailAgain` 只读打开邮箱、按编号找那一封，带 `wanted` 重新处理，读不出单号也进核实队列 |
| `mailIngest/coverage.ts` · `oldTitles.ts` · `senderRules.ts` | v3.15.0 每个邮箱哪段日子完整读过（`mailBoxId` 跟着地址走）；满 90 天清掉无关旧信的标题、发件人、旧版存的正文，留 `subjectPrint` 防重；按发件地址查规则 |
| `orders/mergeFees.ts` | v3.14.0 合并时几张单各记过的同一笔费用只算一笔：没算的那笔存在恢复资料的 `undo.fees`（`twin` = 替它算数的那笔），拆开时放回，永久删除一张时由 `settleFees` 改归保留的单；说不准的只提醒；放不下时算出先删哪笔退款（`refundTip`） |
| `stock/goneUnits.ts` | v3.14.0 随件数改少去掉、改回来还要认得的件：去掉时写操作记录（哪一行第几件，连它一共几件），`reconcile.ts` 照它把费用、「退回商家」放回原来那件 |
| `orders/emptyParcel.ts` | v3.14.0 选哪个包裹改用 `shared/domain/mailParcels.ts` 的 `seatFor`，核实队列也用它。v3.11.0 信里带来新单号时：`emptySeatFor` 找这一单里「还没有单号」的包裹填进去，不再多建；`parcelOnceNumbered` 认出换过后续单号的那个包裹 |
| `orders/boxes.ts` · 分过没有 | v3.11.0 `order_items.raw.split`（里面是订单编号）记「这一单分过包裹」：分配跟着包裹删光以后，没选在哪的货不算进剩下的那个（`shared/domain/parcels.ts` 的 `looseParcel`，库存对账和卡片共用）。`packedOf` 给每个包裹写自己装的那几样（`shared/domain/packed.ts`），清单、首页、合箱、AI、最近删除都用它 |
| `refunds.ts` | v3.13.0 商家退款：`GET|POST /api/stock/refunds/:orderId`。分到选中的几件上，存成件上的 `deposit_refund`（减成本），同一个事务写的合成一笔读出来；货退回去的同时出库。锁住订单再查有没有超过实付，两边一起点也不会多退 |
| `refundMails.ts` | v3.14.0 退款信里写着、还没记的钱：`GET /api/tidy/refund-mails`（全部）、`GET /api/stock/refunds/:orderId` 的 `mails`（这一单），`POST /api/tidy/refund-mails {mailIds, skip}` 不用记 / 撤销。读信在 `shared/domain/refundMail.ts`，只给提示，记的那一步仍是 `refunds.ts`。记号在 `source_records.process_result.refundMail`：不用记是 `{did:"skip"}`，照信记的是 `{did:"booked", ids}`（费用的编号，`refunds.ts` 收到 `mailIds` 时写；那几条删掉了就又提示） |
| `deletePreview.ts` | v3.11.0 删运单之前先看一眼：`POST /api/shipments/delete/preview`，只读，返回会整单删掉几单、里面一共几件货（`pieces`，v3.13.0）、包裹上记着多少费用；算法和 `trash.ts` 的 `deleteShipments` 一样。带金额，不对帮手开放。单独删、解绑包裹时，里面有上架、卖出、出库的件就回 409（`orders/usedUnits.ts`） |
| `orders/packageOps.ts` · 物流时间 | v2.22.1 `appendPackageEvent` 用 `src/domain/eventTime.ts` 的 `parseEventTime` 读时间，读不出返回 `{inserted:false, reason:"bad_time"}`，不抛错；指纹仍按原始文字。v3.18.8 没写时区的当北京时间，没写年份的取离现在最近的一次（将来最多 30 天）；`orders/writes.ts` 存下单时间也用它，但没写年份的不猜、空着。`trackRefresh.ts` 的批量查件一票出错只记这票失败 |
| `customPlaces.ts` | v2.23.0 自定义地名 + 认不出的地名报告：`placeWordsReport`（认不出地名的用 `src/domain/placeWords.ts` 的 `candidateWords` 挑词，按票数排序）；`addCustomPlace` / `removeCustomPlace`（表 `custom_places`）；`loadCustomPlaces` 把表里的装进 `src/domain/places.ts`（`setCustomPlaces`，自定义优先于自带；新地点 key 为 `custom-<id>`）。`transitMap.ts` 每次算之前装一次，并在结果里带上 `customPlaces` 给前端装。路由 `routes/places.ts`；前端 `components/PlaceWordsCard.tsx`（运输地图右边） |
| `lastTrack.ts` | v3.8.1 包裹的「最后轨迹」只认现在这个单号的：`trackTimes`（接在 `FROM packages p` 后面的一段 SQL，给最后轨迹时间和换单号的时间）、`lastTrack`（那一条的 id 或文字）、`trackTimesByPackageIds`、`newestOwnTrack`、`ownTracks`（v3.9.0 现在这个单号的每一条，认证件用）。清单、详情、库存、地图、AI 都从这里取，别处不要再写 `max(occurred_at)` 当最后轨迹 |
| `pickupSigned.ts` | v3.16.0 到了国内自提点的按已签收算：`arrivedAtPickup`（人说过没签收的返回 null）、`notePickupSigned`（时间线 `pickup_signed`、操作记录、「去取件」待办），由 `trackRefresh.ts` 查件、收推送时调；`collected` / `notCollected` 勾掉、放回待办。没有新表 |
| `transitMap.ts` | v2.22.0 运输地图：一条查询拿所有在途包裹（订单的预计送达、运输段目的地、物流拼 JSON）；起运地 = 转运仓（仓库的城市 / 名字里认地名）或第一条认得出地名的物流；当前位置 / 经过的地方 = `src/domain/places.ts` 的 `eventPlace`（「发往…」后面的不算）；状态 `mapPhaseOf`（用 `segments.ts` 的分界；有运单卡的，页面改用状态灯的阶段）；预计送达和运单详情一样（手动 > 系统 > 按承运商估）；最新 6 条物流、今天几条、常用收货城市（已签收包裹最后一站）。按写入计数 + 日期缓存。路由 `routes/transitMap.ts` |
| `estimator.ts` | v2.21.0 送达估算：`deliverySamples`（已签收包裹一包一行、物流拼 JSON，`src/domain/segments.ts` 的 `findMilestones` / `segmentDays` 分段，清关起止照 `packageLight.ts` 的 `customsState`；起运仓来自 `listPackageForwarding` + 仓库编码换名字；多段的国际段承运商取第 1 段；按写入计数缓存）、`estimateFromSamples`（近 90 天 → 全部时间 → 依次放宽条件，至少 5 票；全程 25/50/75 百分位）、`packagePhases`（运单详情三大段） |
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
| `bill.ts` | 账单：某年按月 / 平台 / 币种合计 + 明细；已取消不计，没金额 / 币种不明列为未计入；`backfillOrderRates` 在后台补下单日汇率，账单不等它 |
| `autoBackup.ts` | 每日备份：`snapshotGzip`（v2.17.3）让运行中的 PGlite 只导出不压缩的 tar，再流式交给 Node zlib 压成 `.tar.gz`（以前 `dumpDataDir("gzip")` 在 JS 里同步压，卡看板 3–4 s）；到点时 3 分钟内有人用过（`server/http/activity.ts`，页面定时拉的不算）就每分钟再看，最多推迟 3 小时（`backupMayRunNow`，状态 `waitingForIdle`）；有备份密码时加密成 `.tar.gz.enc`（`backupPassword()`：`BACKUP_PASSWORD` 优先，其次设置页保存的），先写临时文件再改名，保留最新 `BACKUP_KEEP` 份；按最新备份文件时间排下一次 |
| `offsiteBackup.ts` | v3 异地备份：每日 / 手动备份成功后（`setAfterBackup`）把最新一份 `.tar.gz.enc` 复制到每处的 `shipment-board-backup/`，先写临时文件、读回逐字节核对再改名，保留份数同本机；子文件夹不在就当对方不在线（不新建），记下原因，每 30 分钟补一次。`addOffsite` = 校验文件夹 → 核对输入的密码 → 备份 → 复制 → 解密后在内存 PGlite 里打开数订单 → 才存进 `app-settings.json` 的 `backup.offsite`。开着时不能取消备份密码；v3.0.2 起异地文件夹只用异步读写（连不上的共享要等约 40 秒），页面显示最近一次看到的情况；读不出备份密码、或超过 3 天没更新时 `offsiteProblem()` 给出提醒，经 `/api/sync/status` 的 `backupProblem` 显示在主界面 |
| `mailSample.ts` | v3 脱敏样本：`shared/domain/mailSample.ts` 的 `buildMailSample` 按规则加库里已知的收件人、单号遮盖，同一个值始终换成同一个编造值 |
| `../../scripts/lib/backupCrypto.mjs` | 备份加密：文件头 `SSBKENC1` + salt + iv + tag + AES-256-GCM 密文，密钥 scrypt（N=2^15）；服务端、`rollback`、`db:restore` 共用 |
| `dailySync.ts` | 日同步：邮件 → 查件轮询 → 汇率（尽力而为，不影响结果）→ 自动标签 / 归类，一次一条 `daily_sync` 记录；未配置的步骤跳过；`DAILY_SYNC_MINUTES` 定时（默认 6 小时，按上次运行时间排下一次，手动同步会顺延）；v3.4.1 网络没通的那次结果前面带 `[network]`，`offlineRetryAt` 按最近几次记录排 5 / 15 / 30 分钟后的补查。v2.4.0：排程以「设置 → 同步时间」为准（`syncSchedule.ts` 纯函数：每天定时 / 间隔 / 不定时 + 指定日期时间，北京时间，6 小时内错过的补一次），存 `app-settings.json` 的 `dailySync`；定时器最长 1 小时一醒、未到点只重排 |
| `ai/chat.ts` | v2.55.0 AI 对话抽屉。`runChat`：按「对话助手」路由（必须支持工具调用），查预算，循环调 `callModel`（`AiRequest.tools` = `CHAT_TOOLS`，最多 `MAX_TOOL_STEPS` 6 轮）：模型给 `toolCalls` 就执行 `runTool`、把 assistant（带服务商原样 `raw`）和 `role: "tool"` 结果追加进消息再调；第一步遇到 `FALLBACK_KINDS` 换备用模型。只读工具直接查库（`PKG_SELECT` 一条 SQL 带最后轨迹、预计送达、首个商品），`get_shipment` 复用 `explainContext` / `explainPrompt`，`bill_summary` 用 `cachedBill`；结果都过 `redactText` 和隐私开关。写工具 `propose_create_task` 只把提议放进内存 `pending`（1 小时过期），`confirmAction` 时才 `createTaskWithAiLog`。一次提问在 `ai_calls` 记一行（source `drawer`，summary「对话 · 工具标签」）。v2.56.0：`ChatInput.model`（抽屉里换的模型，必须在 `modelOptions(…, "chat")` 能用的里面）；每次工具调用记 `ToolTrace`（参数摘要 `argsText`、条数 `rowsOf`、耗时），回包带 `calls` / `durationMs` / `sources`（`TOOL_SOURCE`）/ `breakdown`（看过的包裹按阶段计数，≥3 票才给）；`refs` 带 `eta`、`staleHours`；`list_shipments` 停更支持 `hours` |
| `ai/analysis.ts` | v2.60.0 AI 分析页的统计工具 `purchaseSummary`（只读）：最近 N 天（按下单日，上海时间）的订单按转运商（`listPackageForwarding`）/ 平台 / 承运商分组的单数、包裹数、金额（`amountToCny` 按下单日汇率，不现查；没汇率 / 没金额算未计入），按周（≤56 天）或按月的趋势，和停更的包裹（v3.8.0 起用 `staleHours`，和状态灯同一个判断）。`chat.ts` 的 `mode: "analysis"` 用 `ANALYSIS_TOOLS`（去掉 `propose_create_task`、加 `purchase_summary`）和 `analysisSystem`，回答带 `analysis`。 |
| `ai/explain.ts` | v2.54.0 运单 AI 解读。`explainContext` 取包裹、轨迹（`numberEvents` 编号，和时间线同一去重键）、运输段、商品、转运商、`packageEta`；`explainPrompt` 按隐私设置组资料；`generateExplanation` 经 `runAi`（feature explain，要 JSON：`AiRequest.jsonSchema` → Claude 结构化输出 / DeepSeek JSON 模式 / Ollama `format: json`），`parseExplain` 校验后 upsert 到 `ai_explanations`（每包裹一行，记生成时的轨迹条数和最后时间，用来提示「轨迹有变化」）。`createSuggestedTask` 建待办（source `ai`）并在 `ai_calls` 记写操作（`undo: { kind: "task.create", taskId }`），`undoAiWrite` 7 天内删掉那条待办并标 `undone` |
| `ai/aiSettings.ts` · `ai/providers.ts` · `ai/run.ts` | v2.53.0 AI 地基。`aiSettings`：`ai-settings.json`（和 `app-settings.json` 同一文件夹，`AI_SETTINGS_PATH` 可改），Key 用 `secretBox` 加密、只写不读，`.env` 的 `ANTHROPIC_API_KEY` 兜底；`availability` / `routeFor` 算可用模型和各功能的模型。`providers`：Claude 用 `@anthropic-ai/sdk`，DeepSeek 和 OpenAI 兼容接口按 `/chat/completions`、Ollama 按 `/api/chat` 调，错误统一成 `AiCallError`（kind：auth / rate_limit / overloaded / timeout / network / refusal / server …）；测试用 `setAiTransportForTests` 换掉真实调用。`run.runAi`：所有 AI 功能的唯一入口——查服务商、查本月预算（到上限只停云端）、调主模型、可换备用时换备用、在 `ai_calls` 记一行摘要（不存原文，90 天） v2.59.0：预设加通义千问 / Kimi / 智谱（`PRESET_IDS`，不预填模型），自己加的提供方存在 `custom`（`custom-xxxxxx`，最多 5 个，`compatRow` / `withCompatRow` 统一读写兼容接口），`ProviderAvailability.compat` 是所有兼容接口的列表；`providers.fetchModelList` 拉取模型列表（v2.64.0 页面填好 Key 和地址后自动调 `POST /api/ai/providers/:id/models`）；`run.monthUsage` 多回按服务商分的用量；`aiCatalog` 的 `AI_REGION_LABEL`（数据发往）和 `groupModelOptions`（下拉分组、只列配好的）。 |
| `observationCleanup.ts` | G5 §10.6 观察期清理门槛（只读评估 / 归档提示） |
| `snapshotPath.ts` | Notion 快照路径解析（默认 `data/`，兼容旧版本留在本机的 `server/data/notion-snapshot.json`；两处都不进 git，仓库里不放任何快照或真实订单） |
| `consolidations.ts` | v3 合箱：`createBox`（校验 → 可选填单号和转运费）/ `updateBox`（填、改单号）/ `undoBox`（拆开）/ `listBoxes`；填单号 = 给每个包裹 `openPackageLeg({consolidationId})`，不另建包裹。`createSplit` 是 T09 拆箱 |
| `costs.ts` | v3 费用 `cost_entries`：记在箱（转运费）或包裹（进口税 / 转运费 / 其他）；`moneyYears`（v3.18.7）给 `/api/bill` 补上付过费用、卖出过东西的年份；`yearFees` 给账单页一行合计，按付款日汇率折算；`restoreCost` 照操作记录里那一行原样放回删掉的费用（v3.10.1）；`insertFreight` 记新增订单时填的运费（v3.13.0，付款日 = 下单日）。撞上已有的单、从核实队列合并的，由 `reviewItems.ts` 的 `carryFees` 带过去，已有转运费的不再加 |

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
