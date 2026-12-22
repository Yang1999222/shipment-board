# 安全审计与加固报告（2026-12-19）

> 审计基准：`v2.66.5`（提交 `e5a4035`）· 加固版本：`v2.66.6` · 分支：`fix/security-audit-hardening`（CHANGELOG #137）  
> 本文档仅记录风险成因、影响范围、修复位置与后续建议，不包含任何真实订单、邮箱、凭据、运单号或可复用的攻击载荷。

> **2026-12-22 更新**：本报告的修复经复核后随 **v3.0.1** 发布（文中的 `v2.66.6` 是原计划版本号）。邮件正文保留、fake-ip、XLSX 上限、图片抓取确认这几处做了调整，以 `docs/CHANGELOG.md` #147 为准。

## 1. 审计背景、范围与威胁模型

### 1.1 背景与范围

在 `v2.66.5`（完成 `vite` 升级及物流 Key / Google 授权加密）之后，对 `shipment-board` 全仓执行了系统性代码安全审计，覆盖四个维度：

- 认证、会话、RBAC 权限边界、静态文件服务、请求防护与限流
- 密码学封装、备份与恢复、自更新、存储路径迁移、锁与文件权限、日志脱敏、仓库卫生
- 第三方集成与服务端出网（AI 服务商、IMAP 邮箱、远程图片抓取、物流 Webhook、Google OAuth / 日历、Notion）
- 前端解析、剪贴板与导入、本地存储、外链跳转、API URL 编码与前端/领域正则性能

本次审计发现经独立只读复核、去重和风险定级校准后，形成 `v2.66.6` 防御性加固批次。

### 1.2 威胁模型

结合 `AGENTS.md` 锁定的产品边界（自用 + 团队内部买入货物流看板，本机 / 局域网 / Docker 自托管，默认绑定 `127.0.0.1`），重点考虑以下威胁源：

- 已登录的普通成员（`role: "member"`）越权访问管理接口或触及只写不读的已存凭据
- 未认证的局域网 / 同宿主机容器访问者（开启 `API_TRUST_CONTAINER_NETWORK=1` 或暴露端口时）
- 外部不可信邮件发件人（构造畸形邮件、超长空白文本、伪造物流关键词或注入提示词）
- 恶意或受污染的 `.xlsx` / CSV 导入文件、粘贴文本及外部图片链接
- 本机多用户环境或共享工作站浏览器对磁盘备份、日志和 `localStorage` 的读取
- 上游仓库标签、远程服务异常响应或环境变量误配

## 2. 风险统计与复核校准

### 2.1 统计总览

| 等级 | 数量 | 说明 |
| --- | ---: | --- |
| Critical（严重） | 0 | 审计未发现默认配置下无需前提即可远程代码执行的严重漏洞 |
| High（高危） | 6 | 系统性缺少管理员校验、AI Key 与 IMAP 授权码外泄/SSRF、`GET /api/session` 限流绕过、邮件入口 `detectAmount` O(n³) ReDoS、自更新未验签与引用歧义 |
| Medium（中危） | 14 | IPv6 映射地址 SSRF 绕过、容器私网整段信任、备份密码明文、邮件无发件人校验与原文留存、静态文件符号链接逃逸与流异常崩溃、存储目录校验与权限竞态、Webhook 边界缺失、高成本接口无限流、内存/磁盘耗尽、导出/备份/日志权限过宽、前端 XLSX 解析无界、自动拉取外链无确认、前端 `localStorage` 明文跨账号残留、AI 提示词边界与脱敏/pending 映射 |
| Low / Info（低危/信息） | 若干 | 已同步修复主要纵深防御项；依赖离线审计说明及长期架构演进项见第 4 节 |

### 2.2 复核排除与定级校准

| 原始发现 | 复核结论 | 原因 |
| --- | --- | --- |
| `vite.config.ts` `preview` 缺少鉴权中间件 | **排除** | `boardAuthGatePlugin` 调用的 `authorizeBoardRequest` 本就放行非 `/api` 路径，且 `vite preview` 未配置 `/api` 代理，挂载亦无效 |
| `remoteImage` IPv6 过滤绕过 | High → **Medium** | 仅允许 `GET`、限定 80/443 端口，且仅在内容嗅探为图片时回传字节；非图片响应体（如元数据文本）不会回显，主要风险是端口/状态探测与一跳 `og:image` |
| 前端 XLSX 解析无界 | High → **Medium** | 仅在用户主动选中畸形文件时触发浏览器标签页本地资源耗尽，不影响服务端且无代码执行 |
| `detectAmount` 正则回溯 | **提升至 High** | `fromHeuristic` 绕过 `blob()` 的 20 KB 截断，且 `process.ts` 在判断 `actionable` 之前对最多 100 KB 的 `rawText` 调用 `extractMail`，任意外部垃圾邮件都可能阻塞服务端事件循环 |
| `resolveIdentity()` 默认回退管理员 | Medium → **Low** | 当前免鉴权路由未依赖 `currentIdentity().role`（Google 回调受一次性 192 位 `state` 保护，Webhook 固定写 `actor: "webhook"`），属于审计归因错误和未来纵深隐患 |
| `secretBox.open()` 缺标签/IV 长度校验 | Medium → **Low** | 篡改磁盘密文通常意味着已能读取同目录 `secret.key`，但仍存在加密卫生缺陷，已一并加固 |
| Windows `observation-cleanup.mjs` `shell: true` 与 `.bat` 参数/`%TEMP%` | Medium → **Low** | 仅限本地手工 CLI，无网络/API 入口；`observation-cleanup.mjs` 已去除 `shell: true` |
| 前端外链 `window.open` / API URL 编码 | Medium → **Low** | 现有外链经后端校验或硬编码 `https://`，且生产 CSP 已阻断 `javascript:`；已补齐 `win.opener = null`、`safeExternalUrl()` 与 URL 编码 |
| `POST /api/ai/chat` `history` 无上限 | **修正事实** | 代码中 `history` 已有 20 条 × 4000 字符上限 |

## 3. 已修复项明细（`v2.66.6`）

### 3.1 高危（#1–#6）

| # | 问题 | 成因与影响 | `v2.66.6` 修复与代码位置 |
| --- | --- | --- | --- |
| 1 | 系统性缺少 `adminOnly` 角色校验 | 此前仅 `members.ts` 校验管理员，普通成员（`role: "member"`）可访问设置、凭据、备份、运维冻结、全库导出、强制导入、清空回收站、原始邮件列表等管理接口，形成垂直越权 | `server/identity.ts` 导出 `requireAdmin(res)`（返回 `403 { ok: false, code: "admin_only" }`）；`server/http/router.ts` 为 `Route` 增加 `role?: "admin"` 并在 `dispatch()` 统一拦截；覆盖 `server/routes/settings.ts`、`providers.ts`、`backups.ts`、`ops.ts`、`ledger.ts`（导出及 `force: true`）、`trash.ts`（`all: true`）、`mailSettings.ts`、`mail.ts`（批量 `GET /api/mail/sources`）、`ai.ts`（配置/服务商/模型/测试/日志导出）、`google.ts`（凭据/连接/断开/日历配置）。`GET /api/settings/update?check=1` 亦补加 `requireAdmin` 与限流 |
| 2 | 已存 AI API Key 外泄与 `baseUrl` SSRF | 编辑服务商或拉取模型列表时，允许变更 `baseUrl` 却沿用已保存的密文 Key，可将只写 Key 发往第三方地址；URL 校验未阻止查询/片段、元数据主机和异常响应回显，且缺少重定向与响应体上限控制 | `server/routes/ai.ts`：`cleanUrl` 拒绝 `search`/`hash` 并通过 `isMetadataOrLinkLocalAddress()` 及尾点归一化（`.replace(/\.+$/, "")`，见复核补修）阻止云元数据/链路本地/未指定/组播地址（保留本机回环以兼容 Ollama）；改源未重填 Key 返回 `400 key_required_on_url_change`。`server/services/ai/providers.ts`：导出 `sameOrigin()`，`fetchModelList` 跨源时不回退使用已存 Key；增加 `isBlockedAiHost()`（同样做尾点归一化）、`redirect: "error"`、4 MB 流式响应上限 `readCappedText`，并在 `statusError`/`shortMessage`/`claudeError` 脱敏明文与 base64 凭据 |
| 3 | 已存 IMAP 授权码外泄与自定义主机 SSRF | `codeToUse` 仅比较 `saved.user` 而未核对 `host` 和 `port`；自定义主机可指向本机、内网或云元数据地址与任意端口，导致授权码发往错误服务端或探测内网 TLS；报错文本仅剥离明文未脱敏 base64 SASL | `server/routes/mailSettings.ts`：全部 5 个路由设为管理员专属；`codeToUse` 仅在 `user`、`host`、`port` 全一致时复用已存授权码。`server/services/mailIngest/imapSync.ts`：新增 `checkMailHostAllowed()` 复用 `isBlockedAddress` 拒绝本机/内网/元数据主机（内网自建邮箱需显式设置 `MAIL_ALLOW_PRIVATE_HOST=1`），覆盖同步、测试连接与计数；`explainMailError` 同步脱敏 base64 与 SASL PLAIN 形式凭据 |
| 4 | `GET /api/session` 绕过限流与暴破防护 | `/api/session` 跳过 `authorizeBoardRequest`，`GET` 路径直接将请求头令牌与 `BOARD_API_TOKEN` 比较，没有 `board_token` 限流、延时和告警日志 | `server/session.ts`：`isLoggedIn` 改为仅认会话 Cookie（或未设密码）；`GET /api/session` 优先核验有效 Cookie，对请求头令牌执行 `peekRateLimit`/`recordRateLimitHit`（`board_token`，超限返回 `429` 与 `Retry-After`）并记录告警；`POST` 登录体防 `null`/非对象 JSON，且对超长密码（`> 256` 字符）直接跳过 `verifyMemberLogin`（保留 400 ms 延时与 `401`） |
| 5 | `detectAmount` O(n³) ReDoS 可由外部邮件直达 | `src/lib/pasteParse.ts` 重叠空白量词引发三次方回溯，且 `fromHeuristic` 与 `mailIngest/process.ts` 未提前截断或跳过非物流邮件，任意外部邮件可卡死 Node.js 事件循环 | `src/lib/pasteParse.ts`：`parsePasteHeuristic` 入口截断至 `20_000` 字符，将 `detectAmount` 重写为线性标签扫描 + 64 字符局部解析；`src/domain/extract.ts`：`fromHeuristic` 调用前同样截断至 `20_000` 字符；`src/lib/ocrFields.ts`：线性化 `MONEY` 并限定 `pick`/`findAmount` 切片为 80 字符；`server/services/mailIngest/process.ts`：将 `if (!actionable)` 提前至 `extractMail` 之前，非物流邮件直接跳过解析 |
| 6 | 自更新未验签标签与引用歧义 | `git checkout v${target}` 缺少 `refs/tags/` 前缀，同名本地分支可能遮蔽标签；升级前缺少并发互斥锁且在 `fetch` 失败时仍可能误判可升级；缺少可选标签签名校验 | `server/services/selfUpdate.ts`、`scripts/upgrade.mjs`、`scripts/rollback.mjs`：统一改为 `refs/tags/v...`；默认 Git 运行器加 `GIT_TERMINAL_PROMPT: "0"`；仅在 `fetched.ok` 为真时允许 `canUpgrade`；`startUpgrade()` 在首个 `await` 前同步置位 `upgrading = target`；支持 `UPDATE_VERIFY_TAG=1` 启用 `git verify-tag` 失败即停 |

### 3.2 中危（#7–#20）

| # | 问题 | `v2.66.6` 修复与代码位置 |
| --- | --- | --- |
| 7 | `remoteImage` IPv6 映射与替代格式 SSRF 绕过 | `server/services/remoteImage.ts`：实现完整 128 位 IPv6 解析 `parseIpv6Hextets`（支持压缩、末尾点分四段，拒绝 `::` 前点分四段、`%` zone ID 与畸形格式），对 `::/96`、`::ffff:0:0/96`、`::ffff:0:0:0/96`、NAT64 `64:ff9b::/96` 与 `64:ff9b:1::/48`、`2002::/16` 提取内嵌 IPv4 复查，并阻断 `0100::/64`、`2001:0000::/32`、`2001:0002::/48`、`2001:0db8::/32`、`fc00::/7`、`fe80::/10`、`fec0::/10`、`ff00::/8`（保留公网 IPv6 与公网映射地址）；导出 `isMetadataOrLinkLocalAddress` 供 AI 路由复用；`new URL` / `decodeURIComponent` 增加异常处理；请求超时改为绝对墙钟计时器且仅在 `end` 事件 resolve |
| 8 | `API_TRUST_CONTAINER_NETWORK=1` 过度信任私网 | `server/auth.ts`：新增 `API_TRUSTED_CIDRS`（逗号分隔 IPv4 CIDR 或精确 IPv4/IPv6，含 `::ffff:` 剥离，非法条目按失败封闭处理）收窄受信任来源；`server/index.ts`：在开启容器私网信任但既未设 `BOARD_API_TOKEN` 也未设 `API_TRUSTED_CIDRS` 时输出醒目启动告警 |
| 9 | 备份密码明文落盘 | `server/services/appSettings.ts`：内存中保留解密值，落盘 `writeAppSettings()` 一律用 `secretBox` 密封，读取时经 `openField` 兼容旧明文并自动回写为密文；`scripts/lib/backupCrypto.mjs`：`backupPasswordFrom(env, settingsPath)` 同步经 `openField` + `secretKeyPath(settingsPath, env)` 解密（避免外部传入 `env` 时泄漏当前进程 `SECRET_KEY_PATH`）；`server/services/snapshots.ts`：`restore-pending.json` 密码密封保存（`0o600`），且不出现在接口返回中 |
| 10 | 邮件无发件人校验且留存/暴露非物流原文 | `server/services/mailIngest/imapSync.ts`：截断 `messageId` 至 256 字符并保留 `from`（最多 300 字符）；`sourceStore.ts`：`upsertSourceRecord` 向分类器传入 `from`，非物流邮件将 `rawText` 设为 `null`，`listSourceRecords` 与 `getSourceRecord`（复核补修）对 `ignored` 记录一律屏蔽 `rawText`；`process.ts`：支持 `MAIL_TRUSTED_SENDERS` 白名单，不匹配发件人转入 `review`（`untrusted_sender`），且重试失败写入 `processResult` 时保留 `priorFrom`（复核补修）；`server/routes/mail.ts`：批量列表 `GET /api/mail/sources` 设为管理员专属 |
| 11 | 静态文件符号链接逃逸、畸形编码与流异常崩溃 | `server/staticServe.ts`：新增单次 `safeDecodePath`（捕获 `URIError`、拒绝 `\0`）并先于 `/api` 判断执行；基于 `realpathSync` 校验实际路径落在 `distDir` 内（含 `index.html` 回退）；读取流挂 `.on("error")` 返回 404 避免触发进程崩溃；为 `.svg` 添加 `Content-Security-Policy: default-src 'none'; style-src 'unsafe-inline'; sandbox` |
| 12 | `storageLocation.checkFolder()` 符号链接、目录与权限问题 | `server/storageLocation.ts`：新增 `resolveReal()`（解析已有及悬空/相对符号链接，深度上限 40 防循环），对真实路径校验盘符根、`SYSTEM`、`realRoot`（不误拦 `os.tmpdir()`）和网盘特征；写探针使用随机后缀与 `{ flag: "wx", mode: 0o600 }`；收紧 `isInside()` 边界与 Windows 大小写比较；对称拒绝 `dataDir` 在 `backupDir` 内及 `backupDir` 在 `pglite/` 内；迁入后 `pglite/` 设为 `0o700`、`data-version.json` 设为 `0o600` |
| 13 | 物流 Webhook 缺少签名/限流/边界与空体崩溃 | `server/services/trackWebhookNormalize.ts`：`normalizeTrackWebhookBody` 改用 `asRecord` 防 `null`/非对象 500 崩溃，限制 `trackings <= 50`、`events <= 100` 及单字段长度上限；`server/routes/track.ts`：新增 `webhook_ingest` 限流，并支持可选 `TRACK_WEBHOOK_SECRET` 原始请求体 HMAC-SHA256 验签（`x-track-signature` / `x-webhook-signature`，`timingSafeEqual` 常量时间比较） |
| 14 | 高成本查件、邮件计数与 AI 接口缺失限流 | `server/rateLimit.ts`：新增默认桶 `ai_call: 30`、`mail_count: 15`、`track_query: 30`、`webhook_ingest: 120`；接入 `server/routes/track.ts`（`/api/track` 并校验参数长度）、`server/routes/mail.ts`（`POST /api/mail/count`）、`server/routes/ai.ts`（`/models`、`/test`、`/chat`、`POST /api/ai/explain/:id`） |
| 15 | IMAP、图片与外部响应内存/磁盘无界 | `server/services/mailIngest/imapSync.ts`：增加 10 MB 邮件体积上限检查；`server/services/ai/providers.ts`：流式限制 4 MB 响应体；`server/services/remoteImage.ts`：绝对墙钟超时与 `end` 事件收尾（并发与全局图片配额/事务内计数见第 4 节持续关注项） |
| 16 | 备份、导出、锁文件与日志权限过宽 | 显式设置目录 `0o700`、文件 `0o600`：`server/services/autoBackup.ts`、`scripts/lib/restoreSnapshot.mjs`、`scripts/backup-pglite.mjs`、`scripts/export-ledger.ts`、`server/services/writeFreeze.ts`、`scripts/lib/dataDirLock.mjs`、`server/db/dataDirLock.ts`、`server/logFile.ts`；同时 `autoBackup.ts` 与 `snapshots.ts` 补齐 `lstatSync` / 符号链接过滤，`restore-pglite.mjs` 改为暂存目录原子切换与失败回滚 |
| 17 | 前端 XLSX 解析无界与正则注入 | `src/lib/tableImport.ts`：导出并强制执行文件 `10 MiB`、条目 `200`、单条解压 `20 MiB`、总解压 `40 MiB`、`10_000` 行、`256` 列上限；边界检查全部 `DataView` / `subarray` 偏移；`DecompressionStream("deflate-raw")` 改为流式 `getReader()` 实时限字节并立即 `cancel()`；移除动态 `new RegExp(rid)` 改为字面属性扫描并拒绝 `..`/`.`/`\`/`\0`；校验 Unicode 码点范围；用线性 `forEachXmlElement` 替换 `<si>`/`<row>`/`<c>`/`<t>`/`<v>` 正则 |
| 18 | 导入表格/粘贴后自动调用后端抓图无确认 | `src/components/TableImportDialog.tsx`：移除载入文件后自动抓取 `imageUrl`，改为展示数量、目标域名（经 `safeExternalUrl` 校验）与 `MAX_AUTO_FETCH = 100` 上限的确认条（支持跳过或逐行触发）；`src/components/ProductImagesCard.tsx`：粘贴/拖入纯外链前弹窗确认目标域名；`src/components/AddImagesDialog.tsx`：先 `checkFile(file)` 再 `URL.createObjectURL(file)`；`src/lib/clipboardImages.ts`：拒绝 `image/svg+xml` 仅放行位图 MIME（`png`/`jpeg`/`jpg`/`webp`/`gif`）并线性化 `imgSources` |
| 19 | `localStorage` 明文跨账号残留 | `src/lib/aiSessions.ts`：导出 `clearSensitiveClientStorage()`，清空内存缓存以及 AI 会话、分析、固定项、邮件原文缓存和 `sessionStorage` 新增订单草稿；`src/components/AccessSettings.tsx`：`signOut()` 在 `logout()` 后刷新前调用该函数（按成员 ID 分域与默认关闭「记住登录」见第 4 节建议） |
| 20 | AI 间接提示词注入、脱敏漏项与未绑定 `pending` | `server/services/ai/chat.ts` 与 `explain.ts`：将不可信运单/商品/轨迹/待办文本用 `<untrusted_data>...</untrusted_data>` 界定并转义嵌套标签；`PendingAction` 绑定 `actor: currentActor()`、限制上限 200 条、确认/取消核验本人或管理员（越权返回 `403`）。`src/lib/aiCatalog.ts`：扩展日本与国际分隔电话匹配，并在复核后为 `EMAIL_RE` 补充 `(?<![A-Za-z0-9._%+-])` 消除二次方回溯 |

### 3.3 已同步修复的低危与纵深防御项

- **失败封闭身份解析**：`server/identity.ts` 新增 `ANONYMOUS_IDENTITY`（`role: "none"`），`resolveIdentity` 默认返回匿名而非管理员，并校验 `subject?.kind === "admin"` 及成员未禁用状态。
- **密码学细节**：`scripts/lib/secretBox.mjs`（及 `scripts/lib/secretBox.d.mts`）增加可选 `env` 参数、严格 canonical base64 校验、`iv.length === 12` 与 `tag.length === 16` 检查以及 `{ authTagLength: 16 }`；`scripts/lib/backupCrypto.mjs` 同样显式传入 `{ authTagLength: 16 }`。
- **请求头与限流容器**：`server/index.ts` 对畸形 `Host`/`req.url` 安全降级处理，避免异常绕过 `guardBrowserRequest`；`server/rateLimit.ts` 增加定期过期清理（每 256 次操作）与 `MAX_BUCKETS = 4096` 上限；`server/routes/ledger.ts` 限制 `local_packages` 预览最多 5000 条。
- **日志脱敏与仓库卫生**：`server/logFile.ts` 增加 `cookie:`/`set-cookie:` 与 `board_session` 脱敏、`SHORT_SECRET`/`BEARER` 大小写不敏感、按 `Buffer.byteLength` 计长及 `NODE_ENV=production` 时控制台脱敏；`.dockerignore`、`.gitignore` 与 `tests/repoHygiene.test.ts` 补齐 `server/data`、`secret.key`、`*.key`、`*.pem`、`*.enc`、`ai-settings.json`、`google.json`、`google-calendar-state.json`、`restore-pending.json`。
- **Windows 路径与子进程**：`scripts/observation-cleanup.mjs` 移除 `shell: true`，改为直接调用 `process.execPath` 与 `node_modules/tsx/dist/cli.mjs`；`writeFreeze.ts` 与两处 `dataDirLock` 修复末尾反斜杠剥离。
- **外部 API 与前端纵深**：`googleApi.ts` 限制跨账号复用 `refreshToken`，`googleApi.ts` 与 `notionClient.ts` 增加 `AbortSignal.timeout(15_000)`，Google 回调反射错误截断至 120 字符，日历同步加 `Object.hasOwn` 与 `Date.parse` 校验，Notion ID 经 `encodeURIComponent`；新增 `src/lib/safeUrl.ts`（`safeExternalUrl`、`openBlankPopup` 立即置空 `win.opener`），应用至 `TaskLinks.tsx` 与 `GoogleCalendarSync.tsx`；`sourceOriginal.ts` 线性化 `<script>`/`<style>` 剥离并避免仅含脚本时回退原文；`aiAnalysis.ts` 转义 Markdown 表格/标题特殊字符；`AiAnalysisPage.tsx` 清洗 `a.download` 文件名；`boardFetch.ts` 将 `credentials: "same-origin"` 置后防止被覆盖；7 个前端 API 客户端补齐 `encodeURIComponent` / `URLSearchParams`。
- **同步调整的已有测试**：`tests/clipboardImages.test.ts:83`（断言 SVG `data:` URL 返回 `null`）、`tests/server/mailState.test.ts:320-325`（改用可处理的 `"已发货：Acme\u0000 Weekly"` 以继续验证 `rawText` 的 NUL 清洗）、`tests/server/selfUpdate.test.ts`（校验 `refs/tags/v...` 并新增验签与并发用例）。

### 3.4 独立复核期间捕获并当场闭环的 4 处细节

1. `src/lib/aiCatalog.ts:321`：`EMAIL_RE` 在超长无效前缀（如重复数字片段）上存在二次方回溯（实测约 1053–1137 ms）；补加负向后行断言 `(?<![A-Za-z0-9._%+-])` 后，全组 ReDoS 用例合计降至 `0.69 ms`。
2. `server/routes/ai.ts:155` 与 `server/services/ai/providers.ts:30`：FQDN 尾点形式（如 `http://metadata.google.internal./v1`）可绕过集合匹配；补加 `.replace(/\.+$/, "")` 归一化。
3. `server/services/mailIngest/process.ts:136-146`：邮件处理异常重试覆盖 `processResult` 时丢失原始 `from`；补加 `priorFrom` 保留逻辑，确保 `MAIL_TRUSTED_SENDERS` 在重试后仍有效。
4. `server/services/mailIngest/sourceStore.ts:131-132`：`getSourceRecord` 对历史 `ignored` 行仍可能返回非空 `rawText`；补齐与 `listSourceRecords` 一致的屏蔽逻辑（返回 `rawText: null`）。

## 4. 新增环境变量与后续待办

### 4.1 新增环境变量（均可选，按需在 `.env` 配置）

| 变量名 | 默认行为 | 作用与建议 |
| --- | --- | --- |
| `API_TRUSTED_CIDRS` | 未设置时保持 `API_TRUST_CONTAINER_NETWORK=1` 原行为（但启动告警） | 逗号分隔的 IPv4 CIDR 或精确 IPv4/IPv6，收窄容器私网免令牌信任范围；配置了非法项则失败封闭 |
| `MAIL_ALLOW_PRIVATE_HOST` | 拒绝本机、RFC1918 与元数据地址 | 设为 `1` 时允许连接本机或局域网自建 IMAP 邮箱 |
| `MAIL_TRUSTED_SENDERS` | 不启用发件人白名单 | 逗号分隔的受信任发件人/域名；启用后非白名单邮件自动转入人工复核（`reason: "untrusted_sender"`） |
| `TRACK_WEBHOOK_SECRET` | 仅校验原有 `TRACK_WEBHOOK_TOKEN` | 启用后额外要求 `x-track-signature` 或 `x-webhook-signature` 原始请求体 HMAC-SHA256 验签 |
| `UPDATE_VERIFY_TAG` | 不强制调用 `git verify-tag` | 设为 `1` 时要求目标版本标签通过本机 Git 公钥验签后方可升级 |

### 4.2 后续待办与演进建议

1. **联网环境执行 `npm audit`**：本沙箱离线无网络与 `node_modules`，需在联网开发机定期执行 `npm audit`；历史静态核对中建议重点关注 `node-fetch@2.7.0`、`zlibjs@0.3.1`、`bmp-js@0.1.0` 及 `drizzle-kit` 传递依赖 `esbuild@0.25.12`。
2. **自更新签名标签体系**：当前已支持 `UPDATE_VERIFY_TAG=1`；建议后续在发版流程固定维护者 GPG/SSH 公钥及签名标签，并评估对更新依赖安装启用更严格的脚本策略与镜像/Action 固定 digest。
3. **前端 `localStorage` 按成员 ID 分域与团队默认设置**：本次已在退出登录时清空敏感本地缓存；若同一浏览器长期供多名成员交替使用，建议后续为 `localStorage` key 增加成员 ID 前缀，并在多成员模式下考虑将「记住登录」默认设为 `false`。
4. **未在本批次改动、留待后续排期的低优先级项**：
   - 图片上传/抓取全局并发上限与 `MAX_IMAGES_PER_ORDER` 迁入数据库事务（消除并发 TOCTOU）
   - `secretBox.open()` 绑定版本号 `v` 为 AAD，并对 `openField()` 命中旧明文增加一次性告警
   - `.bat` 脚本临时文件名随机化与避免透传未加引号的 `%*`
   - `backupCrypto.mjs` 异步 `scrypt` 与提高 `MIN_PASSWORD` 建议值
   - `server/services/mailIngest/imapSync.ts` 完全关闭附件缓冲（当前已限制 10 MB）、`server/services/orders/packageOps.ts` 去除硬编码 `actor: "user"`、`server/services/productFromMail.ts` 转义 LIKE 通配符、`server/services/mediaImages.ts` 校验完整 8 字节 PNG 文件头、`scripts/sync-notion.mjs` 增加超时与 `mailUrl` 协议校验
   - `src/lib/aiCatalog.ts` 中 `PHONE_RE` 属尽力脱敏，UI 层可提示无法覆盖全部街道地址与非标准号码格式

## 5. 已有良好安全实践汇总

- **认证、会话与 CSRF**：`tokensMatch` 采用 SHA-256 + `timingSafeEqual` 常量时间比较；会话 Cookie 含 96 位随机 nonce、HMAC-SHA256、`HttpOnly`、`SameSite=Strict`、HTTPS 下 `Secure` 及 `passwordVersion` 即时吊销；`requestGuard.ts` 校验 `Host`、`Sec-Fetch-Site`、精确 `Origin` 与 `application/json`；无通配符 CORS。
- **响应头与 CSP**：`server/http/securityHeaders.ts` 设置 `X-Frame-Options: DENY`、`X-Content-Type-Options: nosniff`、`Referrer-Policy: no-referrer`、`CORP: same-origin` 与哈希固定 `pageCsp`（`connect-src 'self'`、`object-src 'none'`、`frame-ancestors 'none'`）。
- **加密与上传隔离**：共享 `secretBox.mjs` 使用 AES-256-GCM、随机 12 字节 IV、`flag: "wx"` 与 `0o600` 密钥；`backupCrypto.mjs` 使用 AES-256-GCM、`scrypt N=2^15` 与头魔数 AAD；图片服务通过魔数嗅探拦截 SVG/HTML 并返回 `CSP: default-src 'none'; sandbox`；CSV 导出执行公式字符中和。
- **OAuth 与容器默认**：Google OAuth 使用 192 位一次性 `state`、PKCE、固定回环 `redirect_uri` 与 HTML 转义回调页；`Dockerfile` 以非 root `USER node` 运行；`docker-compose.yml` 默认绑定 `127.0.0.1` 并要求设置 `POSTGRES_PASSWORD`；工作流仅留手动触发且 `permissions: contents: read`。

## 6. 验证证据与合入前本地检查清单

### 6.1 本沙箱已完成（离线环境，无 `node_modules`，Node `v22.23.5`）

- **静态检查**：对全部改动文件及新增文件执行 `module.stripTypeScriptTypes(..., { mode: "strip" })` + `node --input-type=module --check`、相对导入扩展名与导出符号核验、`verbatimModuleSyntax` / `erasableSyntaxOnly` 检查及 `.tsx` 变更核对，0 错误。
- **运行时回归脚本（离线 stub hook）**：`13/13` 组全部通过，覆盖 `remoteImage`、`auth`、`rateLimit`、`staticServe`、`secretBox`、`backupCrypto`、`appSettings`、`dataDirLock`/`writeFreeze`、`storageLocation`、`logFile`、`trackWebhookNormalize`、`clipboardImages`、`safeUrl`/`openBlankPopup`、`aiCatalog`、`sourceOriginal`、`tableImport`、`boardFetch`、`ocrFields`、`aiSessions`、`aiAnalysis`、`pasteParse`、`extract`、`identity`、`router`、`session`、`selfUpdate`、`snapshots`。
- **仓库卫生检查（`tests/repoHygiene.test.ts` 四条规则）**：在全部跟踪与新增文件上复核通过，并针对本轮新编辑的 `tests/clipboardImages.test.ts`、`tests/server/mailState.test.ts`、`scripts/lib/secretBox.d.mts` 与新文档重新核验。
- **关键性能数据**：`pasteParse`（25k 空白）`2.42 ms`、`extractMail`（30k 空白，含 28/28 P0 样本）`1.34 ms`、`ocrFields`（30k 空白）`1.16–2.53 ms`、`tableImport`（15k 未闭合标签）`0.72 ms`、`aiCatalog` `redactText`（复核补修后全组）`0.69 ms`、`sourceOriginal`（10k 未闭合标签）`1.18–2.33 ms`。

### 6.2 合入前需在本地开发机 / Windows 补跑（按 `AGENTS.md`）

因本沙箱离线且不含 `node_modules`，以下检查尚未在此执行，**必须在合并 PR 前完成**：

- **Linux（开发机）**：
  - `npm ci`
  - `npx vitest run`（含新增 4 个测试文件：`tests/securityFrontendDomain.test.ts`、`tests/server/securityAuthRbac.test.ts`、`tests/server/securityCryptoOps.test.ts`、`tests/server/securityIntegrations.test.ts`）
  - `npx tsc -b`
  - `npx tsc -p tsconfig.server.json --noEmit`
  - `npm run lint`（oxlint）
  - `npm run build`（`vite build`）
  - `npm audit`（联网复查依赖漏洞）
- **Windows（临时目录 `%TEMP%\board-local-ci`，不碰正在使用的看板与 `data/`）**：
  - 重新 `git clone`，`git checkout --detach origin/fix/security-audit-hardening`，`npm ci`
  - `npm run test:windows -- --force`（本 PR 改动服务端启动、升级、备份、路径与文件权限逻辑，必须执行）
- **确认基准**：合并前确认 `gh pr view <N> --json baseRefOid` 与 `git ls-remote origin refs/heads/main` 一致。
