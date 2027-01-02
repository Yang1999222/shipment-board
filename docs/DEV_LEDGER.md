# 物流订单看板｜开发台账（仓库存档）

> 开发台账就是本文件（2026-12-07 起不再维护 Notion 台账，用户决定）。每批改动后随 PR 一起更新。  
> 规格（只读参考）：MVP 开发规格（在 Notion 里，链接不放仓库）

**最后同步**：2026-12-15（Asia/Shanghai）· 分支 `feature/shipping-tags`（v2.44.0；各版本的发布记录见 CHANGELOG）

## 维护规则

| 时机 | 本文件 |
| --- | --- |
| 开工 | 把任务挪到「进行中」并注明分支 |
| 收工 | 挪到「已完成」并写版本、PR、合并提交 |
| 阻塞 | 记在「阻塞」并写下一步 |
| 合并 | 2026-12-10 起：每个新功能只推到自己的分支（PR + CI），用户说合并才合并、打标签、发 Release |

## 决策（已锁定）

| # | 项 | 结论 |
| --- | --- | --- |
| 1 | 订单范围 | 跨境采购 + 转卖：买入、物流、库存、卖出、利润（2026-12-21 改，v3.1.0 起；之前只管买入） |
| 2 | 使用者 | 自己 + 团队内部 |
| 3 | 主库 | PostgreSQL 为主；Notion 单向镜像从 v3.0.0 起撤下 |
| 4 | 部署 | 暂不确定（P0–P1 本地 / Docker） |
| 5 | 通知 | MVP 不做推送 |
| 6 | 邮件来源 | 手动导入、接口推送（`POST /api/source-records`）、自动读邮箱都可以。自动读邮箱的授权码在设置页填（加密保存在本机、只写不读），v3.4.0 起可以接多个；`.env` 的 `MAIL_*` 仍可用（2026-12-07 曾决定只认 `.env`；2026-12-12 用户改为「邮箱连接的授权做一个可以直接在页面填写的功能」，v2.27.0） |
| 7 | 仓库和可见性 | 用户 2026-12-22 决定：项目搬到 `shipment-board`（公开）；旧仓库 `shipment-status` 改成私有存档。只放代码、说明和编造数据 |

## 进行中

| 任务 | 阶段 | 分支 / 备注 |
| --- | --- | --- |
| 维护开发台账（持续） | 决策 | 只维护本文件（Notion 台账 2026-12-07 起停用） |
| 需求重新对齐：转卖进销存需求与架构 + 总架构图（v3.0.0-alpha.1，文档） | 设计 | 分支 `docs/architecture-v3` → `v3` · CHANGELOG #139 · 需求已收口（28 题）；P1 已随 v3.0.0 发布，P2–P4 发 v3.1.0，P5、P6 发 v3.2.0 |

## 已完成

| 任务 | 阶段 | 完成日 | 证据 |
| --- | --- | --- | --- |
| 主界面看板上的「已签收」按键不再盖住卡片上的字（v3.18.8） | 小弟1 走查 | 2027-01-02 | CHANGELOG #283 · 分支 `fix/kanban-received` → `fix/v3.18.8` |
| 信和轨迹里没写年份、没写时区的日期不再算错（v3.18.8） | 小弟1 查跨年前后的日期 | 2027-01-02 | CHANGELOG #282 · 分支 `fix/v3.18.8` |
| 日历翻回以前的月份，列表不再是空的；「最近删除」的勾选框在手机上好点了（v3.18.8） | v3.18.8 这一批 | 2027-01-02 | CHANGELOG #281 · 分支 `fix/v3.18.8` |
| 不是今年的日期写上年份；今天是哪天按北京时间算（v3.18.8） | v3.18.8 这一批 | 2027-01-02 | CHANGELOG #280 · 分支 `fix/v3.18.8` |
| 跨年以后，账单里选得到新的一年（v3.18.7） | 元旦当天跑全套时发现 | 2027-01-01 | CHANGELOG #279 · 分支 `fix/v3.18.7` → `main` |
| 17TRACK 登记单号时带上看板写着的快递公司；登记过的不再重复扣额度（v3.18.7） | 上次接 17TRACK 时记下的缺口 | 2027-01-01 | CHANGELOG #278 · 分支 `fix/17track-carrier` → `fix/v3.18.7` → `main` |
| 共用包裹的费用提示、抽屉里「在哪个包裹」，和实际分法一致（v3.18.7） | 小弟1 看代码时发现 | 2027-01-01 | CHANGELOG #277 · 分支 `fix/v3187-texts` → `fix/v3.18.7` → `main` |
| 很长的名字不再把页面撑宽；平时少见的小按键能点的范围够 40px（v3.18.6） | 小弟3 走查 | 2026-12-31 | CHANGELOG #276 · 分支 `fix/phone-width-4` → `fix/v3.18.6` → `main` |
| 包裹取消以后，记过的运费一直算在成本里；一件货的费用来源加起来等于成本（v3.18.6） | 小弟1 随机测试时发现 | 2026-12-31 | CHANGELOG #275 · 分支 `fix/gone-parcel-fee` → `fix/v3.18.6` → `main` |
| 顺丰两种写法同单号一起更新；退回商家的货保住验货记号；合并时已取消包裹的运费先挂在独用的包裹上（v3.18.6） | 小弟1 随机测试时发现 | 2026-12-31 | CHANGELOG #274 · 分支 `fix/leftovers-3186` → `fix/v3.18.6` → `main` |
| 前一封信没写快递、单号填反了包裹：后一封写明了，对调写着的快递（v3.18.6） | 小弟1 随机测试时发现 | 2026-12-31 | CHANGELOG #273 · 分支 `fix/swap-carrier` → `fix/v3.18.6` → `main` |
| 几个包裹都在等单号时，看得出哪个是哪个（v3.18.5） | 小弟1 随机测试时发现 | 2026-12-31 | CHANGELOG #271 · 分支 `fix/review-which-box` → `fix/v3.18.5` → `main` |
| 手机上剩下的小文字按键也好点了；电脑上账单「全年汇总」的卡片隔开（v3.18.5） | 小弟3 走查 | 2026-12-31 | CHANGELOG #272 · 分支 `fix/phone-width-3` → `fix/v3.18.5` → `main` |
| 手机走查剩下的几处（v3.18.4） | 小弟3 走查 | 2026-12-31 | CHANGELOG #270 · 分支 `fix/phone-width-2` → `fix/v3.18.4` → `main` |
| 信上来的待办不把标题发给 AI（v3.18.4） | 小弟4 看代码 | 2026-12-31 | CHANGELOG #269 · 分支 `fix/v3.18.4` → `main` |
| 轨迹【】里的地方写法怪，整句也翻（v3.18.4） | 小弟4 | 2026-12-31 | CHANGELOG #268 · 分支 `fix/track-boxed` → `fix/v3.18.4` → `main` |
| 合并过的订单再拆开，退款和运费各归各的（v3.18.3） | 小弟1 随机测试 | 2026-12-31 | CHANGELOG #266 · 分支 `fix/unmerge-money` → `fix/v3.18.3` → `main` |
| 17TRACK 查不了时说清楚是密钥、账号还是要再等等（v3.18.3） | 用户报的 | 2026-12-31 | CHANGELOG #267 · 分支 `fix/17track-messages` → `fix/v3.18.3` → `main` |
| 手机宽度走查：点不到、被挡住、伸到屏幕外的地方修好（v3.18.2） | 小弟3 走查 | 2026-12-31 | CHANGELOG #265 · 分支 `fix/phone-width` → `fix/v3.18.2` → `main` |
| DPD 中国、顺丰国际的单号查得到了；国内顺丰能填手机号后四位；单改承运商后详情页跟着变（v3.18.1） | 用户 2026-12-31 报的；后一项测试时发现 | 2026-12-31 | CHANGELOG #263、#264 · 分支 `fix/dpd-sf-track` → `main`。测试见 CHANGELOG |
| 主界面加「录入与运维」快捷入口；新增订单的币种和金额不再被切；看板升级后，还开着的旧页面提示刷新（v3.18.0） | 用户 2026-12-30 要的和截图报的 | 2026-12-31 | CHANGELOG #260–#262 · 分支 `feature/home-quick-entry` → `main`。测试见 CHANGELOG |
| 看板被强行关掉、马上再开，不再偶尔以为自己还开着；启动检查写清是哪一项没过；撤销「已签收」后马上再点，到手日期用新点的那次（v3.18.0） | v3.17.2 的 Windows 启动检查里碰到的 | 2026-12-31 | CHANGELOG #258–#259 · 同一分支。测试见 CHANGELOG |
| 「收到的邮件」里「没认出来」不再混广告、软件收据；信里说的是看板里已有的单，写到那一单上（v3.17.2） | 看板升级后在真实数据上量出来的 | 2026-12-30 | CHANGELOG #257 · 分支 `fix/missed-noise` → `main`。测试见 CHANGELOG |
| 轨迹只写「等待缴税」「税费未付」、没说谁去缴的，也列进首页「要你办的」；写着「逾期将退回寄件人」的催税也认（v3.17.1） | 用户 2026-12-30 定的 | 2026-12-30 | CHANGELOG #256 · 分支 `fix/tax-waiting` → `main`。测试见 CHANGELOG |
| 轨迹写着要收件人申报、缴税的，亮「清关中」，明说了的列进首页「要你办的」；清关口岸不再写成国外的机场（v3.17.0） | 做「已签收」时看到的 | 2026-12-30 | CHANGELOG #254 起 · 分支 `fix/customs-errands`、`fix/customs-place` → `main`。测试见 CHANGELOG |
| 每个包裹都有「已签收」按键（主界面、清单、物流动态检测、我的转运、运单详情），点错能撤销；轨迹写着到了国内自提点的自动算已签收，留一条「去取件」（v3.16.0） | 用户 2026-12-29 要的 | 2026-12-30 | CHANGELOG #252–#253 · 分支 `feature/received-button` → `main`。测试见 CHANGELOG |
| 「收到的邮件」补验：设成管理员的成员也看得到，看不了的人不给走不通的按键，改了邮箱「没拉过的日子」马上变，点太快的提示说人话（v3.15.1） | v3.15.0 发布后拿成员账号在浏览器里点出来的 | 2026-12-30 | CHANGELOG #251 · 分支 `fix/mail-list-role` → `main`。测试见 CHANGELOG |
| 「收到的邮件」：每封信认没认出来、归到哪一单，三种标记加备注，「要处理」进待办；认错了改归属，漏认了回邮箱重读一封；记住发件人；哪几天没拉过、点一下补拉；无关的信只留 90 天；合并后再恢复的几处毛病；长地名的外文轨迹翻得出（v3.15.0） | 用户 2026-12-29 问「拉取完的邮件放在那里了」，两轮 8 题对齐后说「开始做」 | 2026-12-30 | CHANGELOG #247–#250 · 决定见 DECISIONS_v3.md · 分支 `feature/mail-list` → `main`。测试见 CHANGELOG |
| 外文物流轨迹下面自动写一行中文（本机翻，不联网）；退款信里写了退多少的「照信记」；后台查到承运商不再拦保存；挪不走的货先说；合箱没存上的原因写在那一格；确认信标题顺口提到退货的也读实付；不再露出「核实确认创建」；核实队列现查有没有这一单；又发一箱的先建好；「已放行」的英文不再亮清关中；退款跟着原来那件；合并时同一笔运费只算一次；合不了时说先删哪笔退款；几个空包裹填先建的（v3.14.0） | 用户 2026-12-29 看着时间线提的翻译，加上 v3.13.0 发布后留下的 | 2026-12-29 | CHANGELOG #233–#246 · 决定见 DECISIONS_v3.md · 分支 `feature/refund-mail` → `main`。测试见 CHANGELOG |
| 亚马逊的信照它自己的包裹编号认包裹，发货信来了先建好、等填单号；首页「等填单号」；一个包裹装着整单的到了就是「已签收」；「照信分好」；合箱一起标完；到手日期跟着包裹走；首页同一单一样的并成一行；后来补的商品排最后；德国亚马逊的德文信；核实队列归到单上的信也分包裹；添加包裹直接选转运仓库、能放几样商品；新增订单能填运费；库存总表每行能删；运单详情能记商家退款；填实付能选币种；退款信不建新单（v3.13.0） | v3.11.0 发布后留下的 6 件事、真实数据核对时发现的，加上用户 2026-12-28 看着界面提的 6 件 | 2026-12-29 | CHANGELOG #215–#232 · 决定见 DECISIONS_v3.md · 分支 `feature/mail-parcel-id` → `main`。测试见 CHANGELOG |
| 汇率计算器：粘贴的价格自动认是哪国的钱；换成手机计算器的样子（v3.12.0） | 用户要求 | 2026-12-28 | CHANGELOG #213–#214 · 决定见 DECISIONS_v3.md · 分支 `feature/fx-calc` → `main`。测试见 CHANGELOG |
| 一单几个包裹：各记单号、商品分到包裹、价格和实付一起改；新增订单一次填几个包裹；列表和发货邮件按包裹分；关机留下的旧占用标记不再挡住启动；中文文件夹里删除、复制正常；新建运单直接到填写处；一单几样物品能加能减；新增时放的图在详情里看得到（v3.11.0） | 用户要求：亚马逊一单两个包裹、两个物流，金额要能改；看板打不开、图片对不上是用户报的 | 2026-12-28 | CHANGELOG #203–#212 · 决定见 DECISIONS_v3.md · 分支 `feature/order-parcels` → `main`。测试见 CHANGELOG |
| 首页待办没存上会说话、删费用能撤销、清密钥先确认、新增完能直接看这一单、设置页的失败原因写在看得见的地方（v3.10.1） | 接着 v3.10.0 查「点保存之后」 | 2026-12-27 | CHANGELOG #200–#202 · 决定见 DECISIONS_v3.md · 分支 `feature/save-polish` → `main`。测试见 CHANGELOG |
| 发票附件、承运商不再显示成单号、编辑保存后收起、存没存上都看得见（v3.10.0） | 用户要求加发票；两处毛病是用户报的 | 2026-12-27 | CHANGELOG #196–#199 · 决定见 DECISIONS_v3.md · 分支 `feature/invoice-files` → `main`。测试见 CHANGELOG |
| 性能：第一次打开、写完重算、首页和运输地图（v3.9.1） | 用户「做完之后进行性能优化」 | 2026-12-26 | CHANGELOG #192–#195 · 数字见 PERF.md · 分支 `feature/perf` → `main` · 标签 `v3.9.1` · Release。Linux、Windows 测试和升级演练见 CHANGELOG |
| 首页「要你办的」：来信要资料、凭证、税费的排最前，轨迹写着在等证件的也列，办好了自己收；决定表单独成文件（v3.9.0） | 打开看板就知道哪些要处理 | 2026-12-26 | CHANGELOG #188–#189 · v3 文档 §2.1.1 · 决定见 DECISIONS_v3.md · 分支 `light/needs-action`。测试见 CHANGELOG |
| 看原信、去邮箱找：提到邮件的地方一键打开那封信，没归上的按单号补找（v3.9.0） | 用户要求：点一下直接到对应那封邮件 | 2026-12-26 | CHANGELOG #190–#191 · 决定见 DECISIONS_v3.md · 分支 `light/open-mail`，和「要你办的」合在 `release/v3.9.0`。测试见 CHANGELOG |
| 换过单号的包裹：最后轨迹、停更、到手时间只认现在的单号（v3.8.1） | v3.8.0 复查时发现，记作下一版 | 2026-12-26 | CHANGELOG #184–#187 · v3 文档 §2.2.1 · 分支 `feature/v381` → `main` · 标签 `v3.8.1` · Release。测试见 CHANGELOG |
| 包裹状态灯；清关、停更认得更准（v3.8.0） | 用户「就这样定」（R1.10） | 2026-12-26 | CHANGELOG #182–#183 · v3 文档 §2.2.1 · 分支 `feature/status-light` → `main` · 标签 `v3.8.0` · Release。Linux、Windows 测试和升级演练见 CHANGELOG |
| 下单日期自动记、取消信真的取消、拆开记和分开买的单算准、合并恢复补齐（v3.7.1） | 用户「继续」 | 2026-12-25 | CHANGELOG #176–#181 · 分支 `feature/v371` → `main` · 标签 `v3.7.1` · Release。Linux、Windows 测试和升级演练见 CHANGELOG |
| 把数据弄准：数据整理、合并重复的单、写法统一、从邮件读价格和转运费（v3.7.0） | 用户「直接给我最终版本」 | 2026-12-24 | CHANGELOG #172–#175 · 分支 `feature/v370` → `main` · 标签 `v3.7.0` · Release。Linux、Windows 测试和升级演练见 CHANGELOG |
| 一次记一批卖出、核实队列自己收拾（v3.6.0） | 用户「继续」 | 2026-12-24 | CHANGELOG #170–#171 · 分支 `feature/v360` → `main` · 标签 `v3.6.0` · Release。Linux、Windows 测试和升级演练见 CHANGELOG |
| 补数据的空：到货日从邮件读、一次补一批价格、一键加常用分类（v3.5.0） | 用户「继续往下做」 | 2026-12-23 | CHANGELOG #167–#169 · 分支 `feature/v350` → `main` · 标签 `v3.5.0` · Release。Linux、Windows 测试和升级演练见 CHANGELOG |
| 修复：抽屉开着也能点侧栏去算汇率，回来填的还在；打开设置页自动查新版本（v3.4.2） | 用户要求 | 2026-12-23 | CHANGELOG #165–#166 · 分支 `fix/drawer-sidebar` → `main` · 标签 `v3.4.2` · Release。Linux、Windows 测试和升级演练见 CHANGELOG |
| 修复：断网时的自动同步误报「失败」，过几分钟自动补查；AI 小结误判数字对不上；检查新版本断了会再试（v3.4.1） | 真实看板日志 | 2026-12-23 | CHANGELOG #163–#164 · 分支 `fix/sync-retry` → `main` · 标签 `v3.4.1` · Release。Linux 全量 304 个文件 1861 条通过、0 失败；Windows 相关 55 个文件、专项和冒烟通过；真实备份副本上升级和回退正常；浏览器里把查件服务断开再接通，5 分钟后自己补上 |
| 修复：切到别的页面再回来，还是离开时的样子；浏览器后退、前进能用（v3.4.0） | 用户要求 | 2026-12-23 | CHANGELOG #162 · 分支 `release/v3.4.0` → `main` · 标签 `v3.4.0` · Release。浏览器来回切各页走过，填到一半的内容、滚动位置都在；Linux 全量 303 个文件 1849 条通过、0 失败；Windows 上邮箱和切页面相关的 25 个文件、专项和冒烟通过；真实备份副本上从 v3.3.0、v3.2.1 升级和两种回退都正常。真手机、Chrome 以外的浏览器没有验证 |
| 接多个邮箱，邮箱服务商加到 26 家，Outlook 改成说明和重定向办法（v3.4.0） | 用户要求 | 2026-12-22 | CHANGELOG #161 · 分支 `feature/more-mailboxes`。新加 49 条测试，另有 17 条验收测试；邮件相关 38 个文件 291 条通过；用 v3.3.0 的代码读新版存的设置正常；浏览器里用假邮箱走过。Linux 全量 1849 条通过。真账号登录没有验证 |
| 物流动态检测每一行带商品图，能看大图、能加图；升级前先查最新版（v3.3.0） | 用户要求 | 2026-12-22 | CHANGELOG #160 · 分支 `feature/watch-images` → `main` · 标签 `v3.3.0` · Release。Linux 全量 297 个文件 1765 条通过、0 失败；Windows 专项和冒烟通过；真实备份副本上升级、两种回退、再升级都正常 |
| 修复：Notion 的一段日期被改成一天；外网访问的 HTTPS 判断更严（v3.2.1） | 修复 | 2026-12-22 | CHANGELOG #159 · 分支 `fix/notion-range` → `main` · 标签 `v3.2.1` · Release。Linux 全量 296 个文件 1762 条通过、0 失败；Windows 专项和从 v3.2.0 升级、回退的冒烟通过；真实备份副本上从 v2.67.0 升级、退回、再升级都正常 |
| **第五、第六阶段正式版 v3.2.0** | v3 P5–P6 | 2026-12-22 | CHANGELOG #158 · 分支 `release/v3.2.0` → `main` · 标签 `v3.2.0` · Release。测试和演练见下一行；发布提交只改版本号和文档，类型检查、打包和升级相关测试重跑通过 |
| AI 小结、生意建议、建议价、市场价、问库存；外网访问；飞书 / Notion / Google Tasks 待办对接（v3.2.0-alpha.1） | v3 P5–P6 | 2026-12-22 | CHANGELOG #156–#157 · PR #17 · 合并 `721d712` · 分支 `feature/p5-p6` → `v3`。Linux 全量 296 个文件 1759 条通过、0 失败；Windows 上新功能和占用标记 54 条、专项和从 v3.1.1 升级、回退的冒烟通过；真实备份副本上从 v3.1.1 和 v2.67.0 升级、只退代码、再升级、连数据一起退都正常；P1–P6 逐条验收见 v3 文档 §9.5 |
| 修复：留着旧占用标记时同时启动会放进两个看板；输出断开时空转（v3.1.1） | 修复 | 2026-12-22 | CHANGELOG #155 · 分支 `fix/stale-lock-race` → `main` · 标签 `v3.1.1` · Release。压力测试 8 个程序 600 轮每轮正好一个（换回旧代码测试会失败）；Linux 全量 289 个文件 1673 条通过、0 失败；Windows 上占用标记的压力测试、专项 48 条、从 v3.1.0 升级和回退的冒烟都通过 |
| **第二到第四阶段正式版 v3.1.0** | v3 P2–P4 | 2026-12-22 | CHANGELOG #154 · 分支 `release/v3.1.0` → `main` · 标签 `v3.1.0` · Release。测试和演练见下一行，发布提交上又跑了一遍 Linux 全量和 Windows 专项、发布冒烟 |
| 进销存、新首页和手机页面、帮手、表格导入、品牌、按邮件核对（v3.1.0-alpha.2） | v3 P2–P4 | 2026-12-22 | CHANGELOG #150–#153 · PR #14 · 合并 `934d730` · 分支 `feature/p2-stock` → `v3`。Linux 全量 287 个测试文件、1660 多条通过（四组并行时有几个文件等待超时，单独重跑全过）；`tsc -b`、服务端 `tsc`、oxlint、`vite build` 通过；Windows 专项 48 条和发布冒烟通过；真实备份的临时副本上演练了升级、只退代码到 v3.0.2 和 v2.67.0、连数据一起退（v3 文档 §9.4）；浏览器里 1440 和 375 宽度、深色配色、帮手账号都看过。没有验：淘宝、京东、闲鱼真实导出的表格 |
| 异地备份停了要提醒、NAS 没开机不卡（v3.0.2） | 维护 | 2026-12-22 | CHANGELOG #148 · 分支 `fix/offsite-silent-stop` · 标签 `v3.0.2` · Release。Linux 全量 271 文件 1455 条通过、1 条跳过（其中 `membersHttp` 在四组并行时启动超时，单独重跑通过）；`tsc -b`、服务端 `tsc`、oxlint、`vite build` 通过；Windows 专项测试和发布冒烟通过。Windows 上指向一个连不上的共享实测：后台查了 41 秒，看板最长停顿 64 毫秒，设置页 2.5 秒返回。真实备份的临时副本 v3.0.1 → v3.0.2 → 只退代码，39 张表内容不变 |
| 回退窗口可选只退代码（3.1.0-alpha.1） | 维护 | 2026-12-22 | CHANGELOG #149 · 分支 `feature/rollback-choice`。Linux 全量四组并行，当时电脑上还有别的测试在跑，16 个文件等待超时，负载降下来后重跑全部通过；`tsc -b`、服务端 `tsc`、oxlint、`vite build` 通过；终端窗口里试过直接回车和选 1；Windows 上新测试 7 条、专项测试 48 条通过（1 条跳过）。双击 .bat 的窗口没有单独试 |
| 安全审计加固（v3.0.1） | 维护 | 2026-12-22 | CHANGELOG #147 · 分支 `fix/security-hardening-3`（取代 PR #4）· 标签 `v3.0.1` · Release。Linux 全量 269 文件 1447 条通过（1 条跳过）；`tsc -b`、服务端 `tsc`、oxlint、`vite build` 通过，`npm audit` 0 个漏洞；Windows 专项测试和发布冒烟（升级、升级前备份、回退）全部通过 |
| 项目搬到 shipment-board（同步到 v2.67.0） | 维护 | 2026-12-22 | 用户 2026-12-22 决定：以后在 shipment-board 开发和发版，旧仓库 shipment-status 改成私有、只留存档。PR #5 · 合并 `84fc7b8` · 标签 `v2.67.0` · Release；`v3` 接在后面（`118dae1`）。Linux 全量 1341 条、Windows 专项 47 条 + 发布冒烟通过；本机文件夹的 `origin` 已换过来，检查更新正常 |
| **第一阶段正式版 v3.0.0** | v3 P1 | 2026-12-22 | CHANGELOG #146 · 分支 `release/v3.0.0` → `main` · 标签 `v3.0.0` · Release。Linux 全量 1394 条、Windows 专项和发布冒烟、升级回退演练通过 |
| 真合箱、补税记账、运单号规则合成一份；脱敏邮件样本、异地加密备份、撤下 Notion（v3.0.0-alpha.6） | v3 P1 | 2026-12-22 | CHANGELOG #144、#145 · PR #9 · 合并 `d1f2fa8` · 分支 `feature/v3-consolidation` → `v3`。Linux 全量、Windows 专项和发布冒烟、真实备份副本上的升级 / 只退代码 / 完整回退都通过（细节见 CHANGELOG #144） |
| 性能测试、查件先后修正、升级演练、方案复审（v3.0.0-alpha.5） | v3 P1 | 2026-12-22 | CHANGELOG #143 · PR #8 · 合并 `8b80b48` · 分支 `feature/v3-perf-release` → `v3`。Linux 全量 1367 条通过；Windows 专项和发布冒烟通过 |
| 主界面同步栏可以按日期拉邮件（v3.0.0-alpha.4） | v3 P1 | 2026-12-22 | CHANGELOG #142 · PR #7 · 合并 `420f306` · 分支 `feature/v3-home-mail-pull` → `v3`。Linux 全量 1366 条通过；没有用真实邮箱拉过 |
| 每个包裹标直邮 / 转运（v3.0.0-alpha.3） | v3 P1 | 2026-12-22 | CHANGELOG #141 · PR #6 · 合并 `a907136` · 分支 `feature/v3-package-route` → `v3`。Linux 全量 1361 条通过；Windows 专项 48 条 + 发布冒烟通过 |
| 亚马逊四站识别、界面风格规范、预发布号比较修正（v3.0.0-alpha.2） | v3 P1 | 2026-12-22 | CHANGELOG #140 · 旧仓库 PR #113 · 合并 `cbd08ad` · 分支 `feature/v3-amazon-sites` → `v3`。Linux 全量 1352 条通过；Windows 专项 48 条 + 发布冒烟通过 |
| 首页「最近更新」显示商品主图（v2.67.0） | 功能 | 2026-12-18 | CHANGELOG #138 · PR #111 · 合并 `092978e` · 标签 `v2.67.0` |
| 清掉 Git 历史里漏掉的早期真实包裹信息（v2.66.6） | 维护 | 2026-12-18 | CHANGELOG #137 · PR #110 · 合并 `ff40822` · 标签 `v2.66.6` · Release。第三次改写历史（所有分支和 108 个标签，`main` 目录树不变，改写前备份在用户电脑 `backups/git-history/`），用户看板文件夹已同步新标签；Linux 全量 255 文件 1338 条通过（1 条跳过）；只改测试和文档，没跑 Windows 那步。PR #1–#105 旧引用仍在，用户选择暂不找 GitHub 客服 |
| 安全加固（v2.66.5） | 维护 | 2026-12-18 | CHANGELOG #136 · PR #109 · 合并 `6bd9659`（改写前 `006e0d8`）· 标签 `v2.66.5` · Release。Linux 全量 255 文件 1337 条通过（1 条跳过）、`npm audit` 0；用户 Windows 电脑临时克隆：Windows 专项 47 条 + 发布冒烟通过，加跑加密和依赖相关 4 个文件 42 条通过 |
| GitHub 设置：漏洞提醒、干净副本仓库同步（不发版本） | 维护 | 2026-12-18 | 两个仓库打开 Dependabot 漏洞提醒，「自动修复 PR」关闭（会占 Actions 分钟数；shipment-board 上 GitHub 自己打开过一次，开了 vite PR 并跑了一次 CI，已关）。shipment-board 同步到 v2.66.5（该仓库 PR #3 · 合并 `e5a4035` · 标签和 Release v2.66.5；Linux 全量 1337 条、Windows 专项 + 冒烟通过）。shipment-board 现为公开仓库（用户决定保持公开），已开推送拦截；公开前全量隐私扫描干净 |
| 自动测试改在本地跑（v2.66.4） | 维护 | 2026-12-18 | CHANGELOG #135 · PR #108 · 合并 `4439cfa` · 标签 `v2.66.4` · Release。Linux 全量 254 文件 1331 条通过（1 条跳过）；用户 Windows 电脑临时克隆：Windows 专项 47 条通过、发布冒烟全部通过；合并后确认没有触发 Actions |
| npm 改写的 package-lock.json 不再挡住升级（v2.66.3） | 维护 | 2026-12-18 | CHANGELOG #134 · PR #107 · 合并 `a64a31b` · 标签 `v2.66.3` · Release。全量 254 文件 1331 条通过（1 条跳过）；Linux CI、Windows CI（含发布冒烟）通过；用户电脑上手动还原过一次 lockfile |
| 换到新仓库 shipment-board（v2.66.2，只在 shipment-board） | 维护 | 2026-12-18 | CHANGELOG #133 · shipment-board PR #1 · 合并 `003973a` · 标签 `v2.66.2` · Release。全量 253 文件 1329 条通过；新仓库 Linux、Windows CI 通过（第一次因为没有上个版本标签失败，补 v2.66.1 标签后通过）。之后用户决定暂时还从旧仓库升级 |
| 清掉仓库里残留的个人信息、改写 Git 历史（v2.66.1） | 维护 | 2026-12-18 | CHANGELOG #132 · PR #106 · 合并 `3dc9776` · 标签 `v2.66.1` · Release。所有分支和标签改写后新克隆复查 0 处；全量 253 文件 1329 条通过（1 条跳过）；Linux CI 通过。PR #1–#10 的旧副本要 GitHub Support 清 |
| AI 助手独立页面（v2.66.0） | P3 | 2026-12-18 | CHANGELOG #131 · PR #105 · 合并 `e5578f8`（历史改写后的新号）· 标签 `v2.66.0` · Release。全量 253 文件 1328 条通过（1 条跳过）；Linux CI 通过；无头浏览器（假 Ollama、编造数据）会话切换 / 改名 / 搜索 / 删除 / 抽屉互通 / 刷新后还在 / 手机宽度 |
| 转运仓库包裹明细自动同步（v2.65.0） | P3 | 2026-12-18 | CHANGELOG #130 · PR #104 · 合并 `c085fb4` · 标签 `v2.65.0` · Release。全量 252 文件 1323 条通过（1 条跳过）；Linux CI 通过（只改前端）；无头浏览器仓库明细 / 互跳 / 预选默认仓 / 手机 |
| AI 模型自动拉取（v2.64.0） | P3 | 2026-12-18 | CHANGELOG #129 · PR #103 · 合并 `5b5d357` · 标签 `v2.64.0` · Release。全量 251 文件 1318 条通过（1 条跳过）；Linux CI 通过（只改前端）；无头浏览器（本机假模型服务）自动拉取 / 编辑时拉取 / 错 Key |
| 搜索结果显示商品图片（v2.63.1） | 修复 | 2026-12-18 | CHANGELOG #128 · PR #102 · 合并 `72b8b17` · 标签 `v2.63.1` · Release。全量 251 文件 1318 条通过（1 条跳过）；Linux CI 通过（只改前端）；无头浏览器有图 / 无图两票 |
| 承运商可能填错提示（v2.63.0） | P3 | 2026-12-18 | CHANGELOG #127 · PR #101 · 合并 `d4d2c57` · 标签 `v2.63.0` · Release。全量 251 文件 1318 条通过（1 条跳过）；Linux CI 通过（只改前端，Windows CI 不触发）；无头浏览器详情一键改 / 忽略 / 物流动态检测 / 手机 |
| 运输段承运商被查件写回旧值（v2.62.1） | 修复 | 2026-12-17 | CHANGELOG #126 · PR #100 · 合并 `318514c` · 标签 `v2.62.1` · Release。全量 250 文件 1312 条通过（1 条跳过）；Linux + Windows CI 通过；新测试在旧代码上复现失败 |
| 后台运行 + 关闭看板（v2.62.0） | P3 | 2026-12-17 | CHANGELOG #125 · PR #99 · 合并 `675b470` · 标签 `v2.62.0` · Release。全量 249 文件 1310 条通过（1 条跳过）；Linux + Windows CI 通过（Windows 上实跑后台启动）；无头浏览器「关闭看板」 |
| FedEx 查不到轨迹 + 承运商标签（v2.61.1） | 修复 | 2026-12-17 | CHANGELOG #124 · PR #98 · 合并 `cd5bf3c` · 标签 `v2.61.1` · Release。全量 248 文件 1307 条通过（1 条跳过）；Linux + Windows CI 通过；无头浏览器承运商标签 |
| 日历周视图（v2.61.0） | P3 | 2026-12-17 | CHANGELOG #123 · PR #97 · 合并 `8de518e` · 标签 `v2.61.0` · Release。全量 248 文件 1299 条通过（1 条跳过）；Linux CI 通过（只改前端，Windows CI 不触发）；无头浏览器周视图桌面 / 夜间 / 手机 |
| 性能第十三轮（v2.60.2） | 性能 | 2026-12-17 | CHANGELOG #122 · PR #96 · 合并 `8b58d4b` · 标签 `v2.60.2` · Release。全量 248 文件 1295 条通过（1 条跳过）；Linux + Windows CI 通过；PERF.md 第十三轮 |
| 全面体检（v2.60.1） | P3 | 2026-12-17 | CHANGELOG #121 · PR #95 · 合并 `67e9879` · 标签 `v2.60.1` · Release。全量 246 文件 1289 条通过（1 条跳过）；Linux + Windows CI 通过；无头浏览器 92 次（17 页 + 详情 + 抽屉 + AI 设置 × 两种配色 × 桌面 / 手机）无溢出、无控制台报错 |
| AI 分析页（v2.60.0） | P3 | 2026-12-17 | CHANGELOG #120 · PR #94 · 合并 `1915cc8` · 标签 `v2.60.0` · Release。全量 245 文件 1288 条通过（1 条跳过）；Linux + Windows CI 通过；无头浏览器验证表格、周/月趋势、出处角标、引用运单、固定到看板、重新生成、会话搜索、日志来源、夜间配色、手机宽度 |
| AI 模型设置补充服务商（v2.59.0） | P3 | 2026-12-17 | CHANGELOG #119 · PR #93 · 合并 `5fb9e83` · 标签 `v2.59.0` · Release。全量 243 文件 1281 条通过（1 条跳过）；Linux + Windows CI 通过；无头浏览器验证新预设、拉取模型列表、添加 / 删除提供方、数据发往、下拉分组、按服务商用量、接口不回 Key、夜间配色、手机宽度 |
| 运单详情手动加入后续转运单（v2.58.0） | P2 | 2026-12-17 | CHANGELOG #118 · PR #92 · 合并 `6e3badd` · 标签 `v2.58.0` · Release。全量 241 文件 1273 条通过（1 条跳过）；Linux + Windows CI 通过；无头浏览器验证填写国内单号、校验 / 查重、开新段换单号、删除最后一段恢复、夜间配色、手机宽度 |
| 世界时间（v2.57.0） | P3 | 2026-12-17 | CHANGELOG #117 · PR #91 · 合并 `fa915d3` · 标签 `v2.57.0` · Release。全量 240 文件 1269 条通过（1 条跳过）；Linux CI 通过（只改前端，Windows 按设定不跑）；无头浏览器验证自动加入、滑块、置顶、增删、排序、刷新保留、夜间配色、手机宽度 |
| AI 对话抽屉按 Stitch v1.7.1 补齐（v2.56.0） | P3 | 2026-12-16 | CHANGELOG #116 · PR #90 · 合并 `81aa281` · 标签 `v2.56.0` · Release。全量 239 文件 1264 条通过（1 条跳过）；Linux / Windows CI 通过；无头浏览器验证遮罩 480px、换模型、历史、查询明细、表格卡、条形图、有用 / 没用、@ 引用运单、夜间配色、手机宽度 |
| AI 对话抽屉 Ctrl+J（v2.55.0） | P3 | 2026-12-16 | CHANGELOG #115 · PR #89 · 合并 `c7eda16` · 标签 `v2.55.0` · Release。全量 239 文件 1259 条通过（1 条跳过）；Linux / Windows CI 通过；无头浏览器验证开关、常用问题、包裹卡片、确认卡创建 / 撤销、刷新保留、追问 AI、出错提示、夜间配色、手机宽度 |
| 运单 AI 解读；加入 Gemini（v2.54.0） | P3 | 2026-12-16 | CHANGELOG #114 · PR #88 · 合并 `e3c47f9` · 标签 `v2.54.0` · Release。全量 237 文件 1244 条通过（1 条跳过）；Linux / Windows CI 通过；无头浏览器验证生成、依据定位、待办创建 / 撤销、新轨迹提示、出错、夜间配色、手机宽度 |
| AI 助手 · 地基（v2.53.0） | P3 | 2026-12-16 | CHANGELOG #113 · PR #87 · 合并 `b6bef41` · 标签 `v2.53.0` · Release。设置 · AI 模型（Claude / DeepSeek / OpenAI 兼容 / Ollama）、AI 操作日志、状态提示、`runAi`。全量 235 文件 1228 条通过（1 条跳过）；Linux / Windows CI 通过；无头浏览器验证四家测试连接、错 Key、预算提醒 / 暂停、日志、夜间配色、手机宽度 |
| 运单详情 · 选择仓库（v2.52.0） | P3 | 2026-12-16 | CHANGELOG #112 · PR #86 · 合并 `21b8715` · 标签 `v2.52.0` · Release。全量 233 文件 1206 条通过；Linux CI 通过；无头浏览器验证分组、搜索、保存、夜间配色、手机宽度 |
| 旧 HTTP 测试收尾（v2.51.1） | 测试 | 2026-12-15 | CHANGELOG #111 · PR #85 · 合并 `a92e8d2` · 标签 `v2.51.1` · Release。全量 232 文件 1200 条通过；Linux + Windows CI 通过；跑完无残留服务端进程 |
| 改写 Git 历史：去掉真实姓名和旧的真实数据文件 | 维护 | 2026-12-16 | 用户要求去掉「真实姓名」，并选择连真实数据文件一起清。用 git-filter-repo 从全部历史删掉 `src/data/orders.json`、`server/data/notion-snapshot.json`，名字（含拼音）换成「演示 用户」/ demo；`main` 和 84 个标签强制推送，Release 都还在。改写前的完整备份在本机 `backups/git-history/`（不进 git）。文档里的提交号已按新旧对照表换成新号。GitHub 只读的 `refs/pull/*` 仍指向旧提交，要彻底清除得找 GitHub 支持 |
| 运输地图 · 3D 地球补完（v2.51.0） | P3 | 2026-12-15 | CHANGELOG #110 · PR #84 · 合并 `1febabf` · 标签 `v2.51.0` · Release。全量 231 文件 1198 条通过；Linux CI 通过；无头浏览器验证云层开关、方向光点、浮卡、放大镜、手机宽度 |
| 合箱运费试算 + 石墨夜间核对（v2.50.0） | P3 | 2026-12-15 | CHANGELOG #108、#109 · PR #83 · 合并 `99471d2` · 标签 `v2.50.0` · Release。全量 230 文件 1189 条通过；Linux + Windows CI 通过 |
| 看板按货物分类分组 · 分类拖拽排序（v2.49.0） | P3 | 2026-12-15 | CHANGELOG #107 · PR #82 · 合并 `bf84611` · 标签 `v2.49.0` · Release。全量 228 文件 1177 条通过；Linux CI 通过 |
| 商品图粘贴 + 黑猫单号识别 + 新增订单数量 / 日期（v2.48.0） | P1 | 2026-12-15 | CHANGELOG #104–#106 · PR #81 · 合并 `d44c958` · 标签 `v2.48.0` · Release。全量 227 文件 1174 条通过；Linux + Windows CI 通过 |
| 货物分类两级树（v2.47.0） | P3 | 2026-12-15 | CHANGELOG #103 · PR #80 · 合并 `4727168` · 标签 `v2.47.0` · Release。全量 224 文件 1164 条通过；Linux + Windows CI 通过 |
| 运单详情 · 当前焦点状态卡（v2.46.0） | P2 | 2026-12-15 | CHANGELOG #102 · PR #79 · 合并 `237df71` · 标签 `v2.46.0` · Release。全量 222 文件 1148 条通过；Linux + Windows CI 通过 |
| 运输地图 · 3D 地球（v2.45.0） | P2 | 2026-12-15 | CHANGELOG #101 · PR #78 · 合并 `9c4b300` · 标签 `v2.45.0` · Release。全量 220 文件 1135 条通过；Linux CI 通过 |
| 转运标签（v2.44.0） | P1 | 2026-12-15 | CHANGELOG #100 · PR #77 · 合并 `4045e6d` · 标签 `v2.44.0` · Release。全量 219 文件 1125 条通过；Linux + Windows CI 通过 |
| 转运与合箱（v2.43.0） | P2 | 2026-12-15 | CHANGELOG #99 · PR #76 · 合并 `a8b99d5` · 标签 `v2.43.0` · Release。全量 217 文件 1116 条通过；Linux CI 通过 |
| 清单表格（v2.42.0） | P2 | 2026-12-15 | CHANGELOG #98 · PR #75 · 合并 `6a5e0fc` · 标签 `v2.42.0` · Release。全量 216 文件 1109 条通过；Linux + Windows CI 通过 |
| 侧栏重组（v2.41.0） | P2 | 2026-12-15 | CHANGELOG #97 · PR #74 · 合并 `258a0d7` · 标签 `v2.41.0` · Release。全量 215 文件 1105 条通过；Linux CI 通过 |
| 运单详情 · 优先跟进（v2.40.0） | P1 | 2026-12-15 | CHANGELOG #96 · PR #73 · 合并 `bb1ef24` · 标签 `v2.40.0` · Release。全量 215 文件 1102 条通过；Linux CI 通过 |
| 主界面 · 聚焦跟进（v2.39.0） | P1 | 2026-12-15 | CHANGELOG #95 · PR #72 · 合并 `00f6810` · 标签 `v2.39.0` · Release。全量 214 文件 1098 条通过；Linux CI 通过（只改前端，Windows 按规则不跑） |
| 自动读邮箱 · 手动模式和立即拉取（v2.38.0） | P1 | 2026-12-15 | CHANGELOG #94 · PR #71 · 合并 `4a43678` · 标签 `v2.38.0` · Release。全量 213 文件 1092 条通过；Linux + Windows CI 通过 |
| 设置 · 标签与分类（v2.37.0） | P1 | 2026-12-14 | CHANGELOG #93 · PR #70 · 合并 `47237a9` · 标签 `v2.37.0` · Release。全量 213 文件 1089 条通过；Linux + Windows CI 通过。按标题和现有风格先做，对照 Stitch 设计稿调整另列待办 |
| CI 省分钟数 · 合并前确认基于最新 main（v2.36.3） | 运维 | 2026-12-14 | CHANGELOG #92 · PR #68 · 合并 `71b3651` · 标签 `v2.36.3` · Release。CI（Linux + Windows）通过；本地跑了 repoHygiene / composeSecurity / aboutApi 12 条和构建（只改 CI 与文档，没跑全量） |
| docker-compose.yml Postgres 端口与弱密码（v2.36.2） | 安全 | 2026-12-14 | CHANGELOG #91 · PR #69 · 合并 `4dc7f69` · 标签 `v2.36.2` · Release。全量 211 文件 1075 条通过（1 条按平台跳过）；Linux + Windows CI 通过 |
| 页面完整 CSP · 猜令牌限流（v2.36.1） | 安全 | 2026-12-14 | CHANGELOG #90 · PR #67 · 合并 `9a0ee78` · 标签 `v2.36.1` · Release。全量 210 文件 1070 条通过（1 条按平台跳过）；PR 的 Linux + Windows CI 通过；合并后 main 的 CI 先因 GitHub Actions 账单问题没能启动，账单恢复后补跑通过 |
| 容错搜索（v2.36.0） | P1 | 2026-12-14 | CHANGELOG #89 · PR #66 · 合并 `e2506a9` · 标签 `v2.36.0` · Release。全量 208 文件 1062 条通过（1 条按平台跳过）；Linux + Windows CI 通过 |
| 登录保护（方案 15） | 安全 | 2026-12-07 | 复查（2026-12-14）：v1.3.0（CHANGELOG #28）已完成——令牌不进前端包，HttpOnly / SameSite=Strict 会话登录，登录限流。原待办行是旧记录 |
| 安全响应头 / 令牌比较 / 猜令牌限流 | 安全 | 2026-12-14 | v1.2.1（#27）防嵌入、nosniff、no-referrer、`timingSafeEqual`；v2.36.1（#90）补页面完整 CSP 和带令牌头 / 推送令牌的猜错限流 |
| 我的转运 · 合箱预览（v2.35.0） | P1 | 2026-12-14 | CHANGELOG #88 · PR #65 · 合并 `2344755` · 标签 `v2.35.0` · Release。全量 207 文件 1050 条通过（1 条按平台跳过）；Linux + Windows CI 通过 |
| UPS 单号认不出来 · USPS 条码单号（v2.34.1） | 修复 | 2026-12-14 | CHANGELOG #87 · PR #64 · 合并 `eb44814` · 标签 `v2.34.1` · Release。全量 205 文件 1042 条通过（1 条按平台跳过）；Linux + Windows CI 通过 |
| 邮件拉取范围 · 日历选择（v2.34.0） | P1 | 2026-12-14 | CHANGELOG #86 · PR #63 · 合并 `757b2b0` · 标签 `v2.34.0` · Release。全量 204 文件 1037 条通过（1 条按平台跳过）；Linux + Windows CI 通过 |
| 粘贴截图识别 · 本机识别（v2.33.0） | P1 | 2026-12-14 | CHANGELOG #85 · PR #62 · 合并 `8d37f20` · 标签 `v2.33.0` · Release。全量 203 文件 1026 条通过（1 条按平台跳过）；Linux + Windows CI 通过 |
| 新增订单 · 插入图片（v2.32.0） | P1 | 2026-12-13 | CHANGELOG #84 · PR #61 · 合并 `13a39ee` · 标签 `v2.32.0` · Release。全量 201 文件 1019 条通过；Linux + Windows CI 通过 |
| 删除运单 · 撤销 · 最近删除（v2.31.0） | P1 | 2026-12-13 | CHANGELOG #83 · PR #60 · 合并 `14ee386` · 标签 `v2.31.0` · Release。全量 200 文件 1013 条通过；Linux + Windows CI 通过 |
| 拼音 / 首字母搜索（v2.30.0） | P1 | 2026-12-12 | CHANGELOG #82 · PR #59 · 合并 `3a4bc2e` · 标签 `v2.30.0` · Release。全量 198 文件 1000 条通过；Linux + Windows CI 通过 |
| 清单搜索：搜单号不混进备注里提到的（v2.29.0） | P1 | 2026-12-12 | CHANGELOG #81 · PR #58 · 合并 `4d52c6f` · 标签 `v2.29.0` · Release。全量 197 文件 995 条通过；Linux + Windows CI 通过 |
| 添加包裹 · 复用商品信息（v2.28.0） | P2 | 2026-12-12 | CHANGELOG #80 · PR #57 · 合并 `9004a00` · 标签 `v2.28.0` · Release。全量 196 文件 989 条通过；Linux + Windows CI 通过 |
| 设置页直接填邮箱授权码（v2.27.0） | P1 | 2026-12-12 | CHANGELOG #79 · PR #56 · 合并 `b167ac5` · 标签 `v2.27.0` · Release。全量 194 文件 977 条通过；Linux + Windows CI 通过 |
| 清单搜索输入完整单号直接打开（v2.26.0） | P1 | 2026-12-12 | CHANGELOG #78 · PR #55 · 合并 `59fa686` · 标签 `v2.26.0` · Release。全量 193 文件 970 条通过；Linux + Windows CI 通过 |
| 修：新增订单切页面后内容丢失（v2.25.1） | 修复 | 2026-12-12 | CHANGELOG #77 · PR #54 · 合并 `80391d6` · 标签 `v2.25.1` · Release。全量 192 文件 968 条通过；Linux + Windows CI 通过 |
| 全局搜索 + 来自搜索返回条（v2.25.0） | P1 | 2026-12-12 | CHANGELOG #76 · PR #53 · 合并 `279c754` · 标签 `v2.25.0` · Release。全量 191 文件 964 条通过；Linux + Windows CI 通过 |
| 手机 / 窄屏适配（v2.24.0） | P1 | 2026-12-12 | CHANGELOG #75 · PR #52 · 合并 `b9ab271` · 标签 `v2.24.0` · Release。全量 190 文件 957 条通过；Linux + Windows CI 通过 |
| 运输地图 · 认不出的地名（v2.23.0） | P1 | 2026-12-12 | CHANGELOG #74 · PR #51 · 合并 `f94627e` · 标签 `v2.23.0` · Release。新表 `custom_places`（迁移 0014）；全量 189 文件 954 条通过；Linux + Windows CI 通过 |
| 修：顺丰单运单里查不到 / 每日查件整轮失败（v2.22.1） | 修复 | 2026-12-12 | CHANGELOG #73 · PR #50 · 合并 `c98d278` · 标签 `v2.22.1` · Release。TrackingMore 时间「+8:00」；全量 187 文件 946 条通过；Linux + Windows CI 通过 |
| 运输地图 + 单包裹轨迹（v2.22.0） | P1 | 2026-12-12 | CHANGELOG #72 · PR #49 · 合并 `73c670b` · 标签 `v2.22.0` · Release。全量 186 文件 943 条通过；Linux + Windows CI 通过 |
| 送达估算 + 运单详情三段进度（v2.21.0） | P1 | 2026-12-12 | CHANGELOG #71 · PR #48 · 合并 `fa686cd` · 标签 `v2.21.0` · Release。全量 184 文件 931 条通过；Linux + Windows CI 通过 |
| 录入与运维 · 邮件接入状态（v2.20.0） | P1 | 2026-12-12 | CHANGELOG #70 · PR #47 · 合并 `aae32eb` · 标签 `v2.20.0` · Release。全量 182 文件 916 条通过；Linux + Windows CI 通过 |
| 运单详情 · 手动设定预计日期（v2.19.0） | P1 | 2026-12-11 | CHANGELOG #69 · PR #46 · 合并 `a834dc8` · 标签 `v2.19.0` · Release。全量 180 文件 899 条通过；Linux + Windows CI 通过 |
| 转运仓库：服务商仓 / 自定义仓、入仓备注（v2.18.0） | P1 | 2026-12-11 | CHANGELOG #68 · PR #45 · 合并 `e6b54f3` · 标签 `v2.18.0` · Release。全量 178 文件 886 条通过；Linux + Windows CI 通过 |
| 修：灰掉的按钮鼠标放上去转圈（v2.17.5） | 修复 | 2026-12-11 | CHANGELOG #67 · PR #44 · 合并 `e70d756` · 标签 `v2.17.5` · Release。全量 176 文件 875 条通过；Linux + Windows CI 通过 |
| 性能第十二轮：大响应不卡、导出卡顿减半（v2.17.4） | 性能 | 2026-12-11 | CHANGELOG #66 · PERF.md 第十二轮 · PR #43 · 合并 `d43102f` · 标签 `v2.17.4` · Release。全量 175 文件 873 条通过；CI 通过 |
| 性能第十一轮：自动备份不卡、挑空闲（v2.17.3） | 性能 | 2026-12-11 | CHANGELOG #65 · PERF.md 第十一轮 · PR #42 · 合并 `3f6b7fa` · 标签 `v2.17.3` · Release。全量 174 文件 868 条通过；CI 通过 |
| 性能第十轮：点击后卡顿、待办测速（v2.17.2） | 性能 | 2026-12-11 | CHANGELOG #64 · PERF.md 第十轮 · PR #41 · 合并 `9c7508d` · 标签 `v2.17.2` · Release。全量 862 条通过；CI 通过 |
| 性能第九轮：我的转运、待办列表（v2.17.1） | 性能 | 2026-12-11 | CHANGELOG #63 · PERF.md 第九轮 · PR #40 · 合并 `234f1c4` · 标签 `v2.17.1` · Release。全量 173 文件 862 条通过；CI 通过 |
| 订单详情 · 金额与积分（v2.17.0） | P1 | 2026-12-11 | CHANGELOG #62 · PR #39 · 合并 `f7151f1` · 标签 `v2.17.0` · Release。全量 171 文件 857 条通过；Linux + Windows CI 通过 |
| 我的转运 · 添加包裹抽屉 + 列表商品图（v2.16.0） | P1 | 2026-12-11 | CHANGELOG #61 · PR #38 · 合并 `07f38eb` · 标签 `v2.16.0` · Release。全量 847 条通过；Linux + Windows CI 通过 |
| 运单详情页直接粘贴 / 拖入图片（v2.15.0） | P1 | 2026-12-10 | CHANGELOG #60 · PR #37 · 合并 `bea3b9f` · 标签 `v2.15.0` · Release。全量 168 文件 841 条通过；Linux + Windows CI 通过 |
| 批量表格导入 + 图片从链接获取（v2.14.0） | P1 | 2026-12-10 | CHANGELOG #59 · PR #36 · 合并 `5882f7e` · 标签 `v2.14.0` · Release。全量 167 文件 832 条通过；Linux + Windows CI 通过 |
| 商品 / 运单图片：添加图片、大图查看（v2.13.0） | P1 | 2026-12-10 | CHANGELOG #58 · PR #35 · 合并 `e94e076` · 标签 `v2.13.0` · Release。全量 164 文件 815 条通过；Linux + Windows CI 通过 |
| 汇率换算自动认币种（v2.12.0） | P1 | 2026-12-10 | CHANGELOG #57 · PR #34 · 合并 `998607c` · 标签 `v2.12.0` · Release。全量 162 文件 805 条通过；Linux + Windows CI 通过 |
| 清单 · 订单详情抽屉（v2.11.0） | P1 | 2026-12-10 | CHANGELOG #56 · PR #33 · 合并 `b41da3d` · 标签 `v2.11.0` · Release。全量 162 文件 801 条通过；Linux + Windows CI 通过 |
| 待办事情清单 · Notion 风格（v2.10.0） | P1 | 2026-12-10 | CHANGELOG #55 · PR #32 · 合并 `4640b93` · 标签 `v2.10.0` · Release。全量 161 文件 798 条通过；Linux + Windows CI 通过。接手另一个会话未提交的版本，照 Stitch 设计稿做完 |
| 我的转运（v2.9.0） | P1 | 2026-12-10 | CHANGELOG #54 · PR #31 · 合并 `2425049` · 标签 `v2.9.0` · Release。全量 159 文件 791 条通过；Linux + Windows CI 通过 |
| 日历事项关联 Google 文档（v2.8.0） | P1 | 2026-12-10 | CHANGELOG #53 · PR #30 · 合并 `01d1777` · 标签 `v2.8.0` · Release。全量 157 文件 784 条通过；Linux + Windows CI 通过 |
| 日历同步到 Google 日历（v2.7.0） | P1 | 2026-12-10 | CHANGELOG #52 · PR #29 · 合并 `d09459d` · 标签 `v2.7.0` · Release。全量 156 文件 778 条通过；Linux + Windows CI 通过 |
| 性能第八轮：录入与运维、日历、物流动态检测、今日待办（v2.6.1） | P1 | 2026-12-10 | CHANGELOG #51 · PR #28 · 合并 `b9ab924` · 标签 `v2.6.1` · Release。全量 154 文件 765 条通过；Linux + Windows CI 通过 |
| 设置里检查更新、一键升级（v2.6.0） | P1 | 2026-12-10 | CHANGELOG #50 · PR #27 · 合并 `c2028cc` · 标签 `v2.6.0` · Release。全量 153 文件 761 条通过；Linux + Windows CI 通过；真实启动器 v2.6.0 → v2.6.1 → v2.6.2 演练 |
| 运单详情随时编辑（v2.5.0） | P1 | 2026-12-10 | CHANGELOG #49 · PR #26 · 合并 `6d7ca8a` · 标签 `v2.5.0` · Release。全量 152 文件 757 条通过；Linux + Windows CI 通过 |
| 同步时间可选；录入金额可选币种；修复日期范围保存报 Invalid time value（v2.4.0） | P1 | 2026-12-09 | CHANGELOG #48 · PR #25 · 合并 `8e6f29d` · 标签 `v2.4.0` · Release。全量 152 文件 754 条通过；Linux + Windows CI 通过 |
| 日历页（月 / 列表）；汇率换算关联订单、写入账单（锁定汇率）；取价二分查找（v2.3.0） | P1 | 2026-12-09 | CHANGELOG #47 · PR #24 · 合并 `a656e4c` · 标签 `v2.3.0` · Release。全量 149 文件 744 条通过；Linux + Windows CI 通过；5000 单 × 3 年汇率取价 92.3 → 16.9 ms |
| 性能第七轮：同步状态按状态计数、账单按数据版本缓存、首页「最近更新」少解析日期（v2.2.1） | P2 | 2026-12-09 | CHANGELOG #46 · PR #23 · 合并 `920530a` · 标签 `v2.2.1` · Release。全量 145 文件 731 条通过；Linux + Windows CI 通过 |
| 界面按设计稿第二版细化：复制按钮、详情顶部「立即同步 / 去承运商官网查询」、核实队列提示条与最近已处理、清单页码、账单状态列、重刷确认框（v2.2.0） | P1 | 2026-12-09 | CHANGELOG #45 · PR #22 · 合并 `0fd46db` · 标签 `v2.2.0` · Release。全量 144 文件 731 条通过；Linux + Windows CI 通过；无头浏览器按 11 页 × 1440 / 390 宽检查无溢出 |
| 性能第六轮：写入后看板列表只重查变了的订单（触发器记变动 + 内存快照，迁移 0007），包裹顺序固定（v2.1.0） | P2 | 2026-12-09 | CHANGELOG #44 · PR #21 · 合并 `9e2d3f3` · 标签 `v2.1.0` · Release。5000 单：完成后读列表 0.55–0.64 → 0.09–0.16 s，预热时再点完成 0.40–0.58 → 0.02–0.03 s；全量 142 文件 724 条通过；Linux + Windows CI 通过 |
| 性能第五轮：页面按需加载、启动少等一次、共用金额格式器、账单长表格分批显示（v2.0.1） | P2 | 2026-12-09 | CHANGELOG #43 · PR #20 · 合并 `918eb2e` · 标签 `v2.0.1` · Release。5000 单 4 倍降速：打开到数据上屏 1056–1128 → 567–646 ms，首次 JS 598 → 329 KB，打开账单 17118 → 1302 个元素；全量 141 文件 720 条通过；Linux + Windows CI 通过 |
| 界面改版 v2.0.0：按 Stitch 设计稿重做各页，在 main 上重建（不带 Cursor 分支历史里的真实订单快照）+ 合入 v1.8–v1.9.2 + 修测试报告里的问题 | P1 | 2026-12-09 | CHANGELOG #42 · PR #19 · 合并 `d242f2e` · 标签 `v2.0.0` · Release。2000 单：运单上屏 2.8–3.7 → 0.34–0.47 s，打开物流动态检测 1681 → 55 ms；全量 139 文件 712 条通过；Linux + Windows CI 通过。旧 Cursor 分支与旧 `v2.0.0` 标签已从 GitHub 删除（删前镜像备份在本机 `backups/git-mirror/shipment-status-mirror-2026-12-09.tar.gz`） |
| 性能第四轮：首屏——`?view=board` 只取用到的列、订单列表后台预热（v1.9.2） | P2 | 2026-12-08 | CHANGELOG #41 · PR #18 · 合并 `ab807ba` · 标签 `v1.9.2` · Release。5000 单刚启动数据上屏 3.4 → 1.7 s，写入后打开 1.6–2.2 → 1.0–1.4 s；全量 137 文件 698 条通过；Linux + Windows CI 通过 |
| 性能第三轮：订单列表按写入计数缓存、并发合并、gzip 异步（v1.9.1） | P2 | 2026-12-08 | CHANGELOG #40 · PR #17 · 合并 `feb5f66` · 标签 `v1.9.1` · Release。5000 单 200 并发 18.8 → 2.6 s、热读 843 → 95 ms；全量 695 条通过 |
| 汇率计算器加「计算历史」（v1.9.0） | P1 | 2026-12-08 | CHANGELOG #39 · PR #16 · 合并 `ad0d52b` · 标签 `v1.9.0` · Release。新增 5 条测试，全量 685 条通过；无头浏览器实测记录 / 恢复 / 删除 / 清空 |
| 汇率换算做成计算器 + 电脑键盘输入（v1.8.0） | P1 | 2026-12-08 | CHANGELOG #38 · PR #15 · 合并 `17314aa` · 标签 `v1.8.0` · Release。修了敲数字没反应（下拉框聚焦 / 中文输入法 / NumLock 关）、逗号当小数点、回车抢按钮、粘贴时数字被拼接；全量 680 条通过 |
| 设置 →「数据接入」重新排版：三张卡片 + 接口说明折叠（v1.7.2） | P1 | 2026-12-08 | CHANGELOG #37 · PR #14 · 合并 `d28da37` · 标签 `v1.7.2` · Release。全量 678 条通过；无头浏览器桌面 / 手机截图 |
| 访问密码登录时侧栏显示「管理员」（v1.7.1） | P1 | 2026-12-08 | CHANGELOG #36 · PR #13 · 合并 `053891e` · 标签 `v1.7.1` · Release。全量 678 条通过；无头浏览器核对管理员 / 成员 / 本机三种侧栏。另：GitHub 上 16 个已合并的旧分支按用户确认删除，只留 `main` |
| 成员账号：每人自己的名字和密码，操作记录写明是谁（v1.7.0） | P1 | 2026-12-07 | CHANGELOG #35 · PR #12 · 合并 `01ef493` · 标签 `v1.7.0` · Release。新增成员单元 / HTTP 测试，全量 135 文件 678 条通过；无头浏览器走完管理员添加成员 → 成员登录 → 改名 → 操作记录显示新名字 |
| 强度测试 + 核实「忽略」卡顿 + 去掉默认显示名里的姓名（v1.6.1） | P1 | 2026-12-07 | CHANGELOG #34 · PR #11 · 合并 `af6feec` · 标签 `v1.6.1` · Release。2000 / 5000 单强度测试 0 错误；卡顿 300–400 ms → 0 |
| 仓库清掉真实资料（v1.6.0），并改写 GitHub 历史 | P1 | 2026-12-07 | CHANGELOG #33 · PR #10 · 合并 `25e9c29`（改写后的提交号）· 标签 `v1.6.0` · Release。用户选择彻底删除：改写前做了镜像备份（本机 `backups/git-mirror/`），去掉历史里的快照文件和真实编号 / 商品名，强推 14 个分支和 9 个标签，比对 2719 个历史文件版本 0 残留。GitHub 的 PR 只读引用（#1–#10）里还有旧提交，需要用户联系 GitHub Support 清除 |
| 开发依赖漏洞清零（v1.5.1） | P1 | 2026-12-07 | CHANGELOG #32 · PR #9 · 合并 `de9b6bd` · 标签 `v1.5.1` · Release |
| 取消页面邮箱授权码，改为数据接入（手动导入 / 接口推送）（v1.5.0） | P1 | 2026-12-07 | CHANGELOG #31 · PR #8 · 合并 `d481a4f` · 标签 `v1.5.0` · Release · Windows CI 实际执行了设置页的 PowerShell 示例 |
| 测试不留后台服务端；登录 cookie 签名校验更严（v1.4.1） | P1 | 2026-12-07 | CHANGELOG #30 · PR #7 · 合并 `33447fd` · 标签 `v1.4.1` · Release |
| 备份加密（可选，v1.4.0） | P1 | 2026-12-07 | CHANGELOG #29 · PR #6 · 合并 `4df2698` · 标签 `v1.4.0` · Release |
| 团队访问：登录页、密码不进页面代码（v1.3.0） | P1 | 2026-12-07 | CHANGELOG #28 · PR #5 · 合并 `e8799f3` · 标签 `v1.3.0` · Release；发布后按用户要求清空项目文件夹里看板的测试记录（先备份到 `backups/auto/safety/pglite-before-clear-…`，只清这一次） |
| 安全加固：防点击劫持、日志打码补漏、令牌常数时间比对（v1.2.1） | P1 | 2026-12-07 | CHANGELOG #27 · PR #4 · 合并 `32aaafd` · 标签 `v1.2.1` · Release |
| 升级更安全 / 数据完整性自检 / 页面恢复备份（v1.2.0） | P2 | 2026-12-07 | CHANGELOG #26 · PR #3 · 合并 `0bef923` · 标签 `v1.2.0` · Release · Windows CI 发布冒烟 |
| 专业化第一轮：版本号、日志文件、崩溃兜底、页面出错提示、关于与诊断（v1.1.0） | P2 | 2026-12-07 | CHANGELOG #25 · `c608a46` · PR #2 · 合并 `95d76a5` · 标签 `v1.1.0` · Release |
| 设置页「数据存放位置」 | P2 | 2026-12-07 | CHANGELOG #24 · `07a5444` · 随 v1.1.0 合并（PR #2）；Windows 路径由 v1.2.0 起的 Windows CI 覆盖 |
| 分支 `feature/order-remark` / `feature/easy-setup` / `feature/fx-bill` 合并 | P2 | 2026-12-07 | CHANGELOG #18–#23 · `bb66150` `96425df` `a8653c0` · 随 v1.1.0 合并（PR #2）；`.bat` 由 Windows CI 实测 |
| 汇率换算页 + 订单金额折合人民币 + 基础账单（含整体测试修掉的 4 个问题） | P2 | 2026-12-06 | CHANGELOG #23 · `a8653c0` · 分支 `feature/fx-bill` · 迁移 `0005_fx_rates` · `server/services/fxRates.ts` `bill.ts` · `src/pages/FxPage.tsx` `BillPage.tsx` · 全量 121 文件 596 条通过 · `docs/PERF.md` 5000 单数据 |
| 双击启动 + 初始设置向导 + 页面里填邮箱 / 自动查件（个人使用免 `.env`、免命令行） | P2 | 2026-12-06 | CHANGELOG #22 · 分支 `feature/easy-setup` · `scripts/launch.mjs` · `启动看板.bat` · `server/routes/settings.ts` · `src/components/SetupWizard.tsx` · 新增 19 个测试 + 26 项浏览器检查 · 未在 Windows 实测 |
| 核实队列关联后运单马上进「物流动态检测」（填空包裹 + 当场查件） | P2 | 2026-12-06 | CHANGELOG #21 · `server/services/orders/packageOps.ts`（`fillEmpty`）· `refreshPackageTrackAfterLink` · `tests/server/reviewLinkTrack.test.ts`（7 个） |
| 物流供应商：统一接口 + 分类 + 设置页填密钥（新增 AfterShip / 快递鸟 / 顺丰直连） | P2 | 2026-12-06 | CHANGELOG #20 · `scripts/providers/catalog.mjs` · `server/routes/providers.ts` · `src/pages/ProvidersPage.tsx` · 新增 42 个测试 · 未用真实密钥验证 |
| 清单 / 安全实测 + 修错误响应泄露 SQL、备注非文字 | P2 | 2026-12-06 | CHANGELOG #19 · `server/http/errors.ts` · `tests/server/errorLeakHttp.test.ts` |
| 手动录入订单 + 备注 | P2 | 2026-12-06 | CHANGELOG #18 · 迁移 `0004_order_remark` · `OrderRemark.tsx` |
| `arch-hardening` 合并进 `main` | P2 | 2026-12-06 | PR #1 · b287d15 · `docs/MERGE_2026-12-06.md` |
| 复测强度 2000/5000 单 + 修多包裹「完成」按钮 | P2 | 2026-12-06 | `docs/PERF.md` 复测 · `shipmentDone.ts` · CHANGELOG #16 · 分支 arch-hardening |
| 清理 lint 警告（运维面板改 useQuery） | P2 | 2026-12-05 | oxlint 0 警告 · 修核实高亮不消失、原文加载卡住 · CHANGELOG #15 · 010e3bb |
| 方案 12：前端数据层 TanStack Query + App.tsx 按页面拆分 | P2 | 2026-12-05 | `src/queries/` `src/app/` `src/pages/` · App.tsx 926→241 行 · 待办退场动画去重排 · CHANGELOG #14 · 683e996 |
| 方案 13：前端只认服务端台账 | P2 | 2026-12-05 | 本机草稿只读存档 + 一次性入库 · 快照移至 `server/data/` · CHANGELOG #13 · 108660a |
| 方案 16：Docker + 每日自动备份 | P2 | 2026-12-05 | `autoBackup.ts` · `Dockerfile` `compose.yaml` · CHANGELOG #12 · 168972b |
| 方案 14：日同步移到服务端 | P2 | 2026-12-05 | `dailySync.ts` · `POST /api/sync/daily` · CHANGELOG #11 · d6da3c5 |
| 今日待办「完成」即时反馈 | P2 | 2026-12-05 | 乐观更新 + 失败回滚 · CHANGELOG #10 · fbfb71b |
| 邮件正文回填完整产品名 | P3 | 2026-12-04 | extract 优先 `* 品名` · getOrder 回填 notes/items · PR #1 |
| 订单备注展示完整产品名 | P3 | 2026-12-04 | listOrders 带 items · 备注区独立产品块 · 产品≠平台回退 · PR #1 |
| 过滤邮件正文误作票名 | P3 | 2026-12-04 | displayName 拒中段正文/付款主题 · PR #1 |
| 详情订单号为准 + 备注产品全名 | P3 | 2026-12-04 | 详情「订单号」用 orderNo · 备注展示完整产品名 · PR #1 |
| 原邮件一键跳转 Gmail/QQ 邮箱 | P3 | 2026-12-04 | buildMailboxOpenLink · 待办/核实「打开邮箱」· 原文件面板 · PR #1 |
| 架构方案 G1：合箱/分配订单点选 | G1 | 2026-12-04 | ConsolidationTools 勾选 · AllocationTools 订单下拉 · 段内轨迹 · PR #1 |
| 架构方案 G1：事件挂段 + 分配点选 | G1 | 2026-12-04 | events.package_leg_id · delta legs · AllocationTools 下拉 · PR #1 |
| 架构方案 G1：legs 备份 + 开段 UI | G1 | 2026-12-04 | ledgerBackup legs/alloc · 详情开启下一段 · PR #1 |
| 架构方案 G1：独立运输段 package_legs | G1 | 2026-12-03 | package_legs · openPackageLeg · track-meta legs · PR #1 |
| 高强度测试：合箱边全图 + 分配并发锁 | QA | 2026-12-03 | intensity.stress · FOR UPDATE · 308 tests · PR #1 |
| 架构方案 G1 补强：商品↔包裹分配覆盖 | G1 | 2026-12-03 | order_item_allocations · PUT allocations · PR #1 |
| 架构方案 G1 补强：T09 工具区 + T10 阶段更正 | G1 | 2026-12-03 | ConsolidationTools · correctPackageStage · PR #1 |
| 架构方案 G1 补强：T09 拆箱 + 验收矩阵 | G1 | 2026-12-03 | createSplit · ACCEPTANCE_MATRIX · PR #1 |
| 架构方案 G1 补强：§5.4 人工完成/履约确认可撤销 | G1 | 2026-12-03 | undoComplete · undoConfirmFulfillment · 清单撤销 · PR #1 |
| 架构方案 G1 补强：T09 合箱履约路径 | G1 | 2026-12-03 | consolidations · selectPackagesForFinalDelivery · PR #1 |
| 架构方案 G1 补强：T17 整单取消 | G1 | 2026-12-03 | order_items.cancelled · cancelOrder · 已取消非已签收 · PR #1 |
| 架构方案 G3 补强：T13 迁移批次可见 | G3 | 2026-12-03 | import batches provenance · ImportCutoverBar · PR #1 |
| 架构方案 G2 补强：T01 同邮件并发认领 | G2 | 2026-12-03 | processSourceRecord 原子 claim + lease · 不重复建单 · PR #1 |
| 架构方案 G1 补测：T07/T10 trackRefresh 服务层 | G1 | 2026-12-03 | warehouse→待集运 · 终态不回退 · webhook 审计 · PR #1 |
| 架构方案 G5：快照默认迁出 src/ | G5 | 2026-12-03 | snapshotPath · data/orders-snapshot.json · sync:notion · PR #1 |
| 架构方案 G5：T14 发布鉴权验收 | G5 | 2026-12-03 | boardAuthHttp · startProdAuth · health 最小化 · PR #1 |
| 架构方案 G5：观察期清理门槛（dry-run） | G5 | 2026-12-03 | observationCleanup · `/api/ops/observation` · observation:cleanup · PR #1 |
| 架构方案 G5：独立启动 · 重启演练 · 运行文档 | G5 | 2026-12-03 | start/SERVE_DIST · restart-drill · G5_RELEASE · PR #1 |
| 架构方案 G4 余量：邮件清扫 · T03 事务 · 日同步 due | G4 | 2026-12-03 | sweepUnprocessedSources · createOrder tx · runDailySync notion · PR #1 |
| 架构方案 G4 首片：T05/T06 · due 作业 · Retry-After · poller | G4 | 2026-12-03 | eventIdentity · listDueMirrorJobs · NotionHttpError · NOTION_MIRROR_MINUTES · PR #1 |
| 架构方案 G3 余量：T18 延后入队 · 本机草稿批次 · T16 delta | G3 | 2026-12-03 | deferred_inbounds · local_packages · ledger/delta · PR #1 |
| 架构方案 G3 首片：冻结窗口导入 + 对账放行 | G3 | 2026-12-03 | writeFreeze 豁免 · importReconcile · 切换向导 · G3_CUTOVER · PR #1 |
| 架构方案 G2 余量：并发租约 / 丢响应续跑 | G2 | 2026-12-03 | import lease · processing 原子认领 · recoverExpired · PR #1 |
| 架构方案 G2：导入闭环（预演·幂等提交·断点续跑） | G2 | 2026-12-03 | import_batches · preview/commit · T12 · LedgerTrialPanel · PR #1 |
| 架构方案 G1：PGlite 互斥 + 停写恢复演练（T15） | G1 | 2026-12-03 | dataDirLock · writeFreeze · restoreDrill · db:restore-drill · PR #1 |
| 架构方案 G1：持久同步作业（T02–T04） | G1 | 2026-12-03 | syncJobs · target/lease/uncertain · source processing · PR #1 |
| 架构方案 G1：字段锁 + 核实版本（T11） | G1 | 2026-12-03 | field_locks · row_version · mergeFieldsWithLocks · PATCH orders · PR #1 |
| 架构方案 G1：履约覆盖门闩 + 列表单位合同 | G1 | 2026-12-03 | assessFulfillmentCoverage · confirm-fulfillment · boardUnits · PR #1 |
| 架构方案 G0 基线核查 + 健康探针收紧 | G0 | 2026-12-03 | `ARCHITECTURE_PLAN_v1.md` · `G0_BASELINE.md` · `/api/health` 最小化 · `/api/ops/health` · PR #1 |
| 工具区台账导出 + README 供应商同步 | P2 | 2026-12-02 | LedgerExportBar · ledgerApi · README TRACK_PROVIDER 含 Ship24/快递100 · PR #1 |
| 列表久未更新改用物流事件时钟 | P2 | 2026-12-02 | listOrders.lastEventAt · apiOrderToShipments · staleWatch 跳过待集运 · 详情三时钟 · PR #1 |
| 接入快递100 查件适配器 | P2 | 2026-12-02 | kuaidi100.mjs · CUSTOMER/KEY 签名查询 · auto 第四优先 · fixture 单测 · PR #1 |
| 运维可观测：审计 API + 健康探针 + Ship24 webhook | P2 | 2026-12-02 | GET /api/audit ·  enrichment health · trackings[] 归一 · AuditRecentBar · PR #1 |
| 接入 Ship24 查件适配器 | P2 | 2026-12-02 | ship24.mjs · TRACK_PROVIDER/SHIP24_API_KEY · auto 第三优先 · fixture 单测 · PR #1 |
| 供应商错误分类可观测（auth/quota/not_found…） | P2 | 2026-12-02 | providers/errors.mjs · refresh/sync_runs 带 errorClass · 详情/今日同步可读原因 · PR #1 |
| 扩展自动同步：mail/track 写入 sync_runs + 看板可见 | P2 | 2026-12-02 | syncRuns 互斥 · poll/mail 落库 · DailySyncBar 三类上次结果 · `/api/sync/status` · PR #1 |
| 架构评审续：试导入对照 + 快照脱敏 + 同步限流 | P1 | 2026-12-02 | LedgerTrialPanel · `GET /api/ledger/trial` · 前端不再打包 orders.json · rateLimit · 密钥无 hint · PR #1 |
| 架构评审 P1：同步失败可见可重试 + 备份恢复 | P1 | 2026-12-02 | DailySyncBar 镜像健康/重试 · `db:backup|restore|export` · ledgerBackup 演练 · track-meta 拆分运输段/拉轨迹 · PR #1 |
| 架构评审 P0：台账唯一化 + 仓签收不关单 + 防重/鉴权 | P0 | 2026-12-02 | `docs/ARCHITECTURE.md` §9 · 主看板只读 server · `at_warehouse`/`待集运` · `BOARD_API_TOKEN` · process 幂等 · PR #1 |
| 一键确认有运单缺键核实 | P3 | 2026-12-02 | `confirm-tracking` · 以运单作订单键 · PR #1 |
| 今日待办连原邮件/Notion | P3 | 2026-12-02 | SourceOriginalPanel · `/api/mail/sources/:id` · PR #1 |
| 今日待办/核实可辨识（主题·入队时间） | P3 | 2026-12-02 | taskCard · reviewCard · PR #1 |
| 已签收不自动刷物流 + 冷却缓存 | P1 | 2026-12-01 | trackRefreshPolicy · PR #1 |
| 清单票名商品名 + 价格列 | P3 | 2026-12-01 | ticketTitle · SummaryList 价格 · PR #1 |
| 核实队列首页化 + 详情自动查件 | P3 | 2026-12-01 | ReviewQueue 首屏 · 清理营销噪音 · ServerTrackPanel autoRefresh · PR #1 |
| 点击进入运单详情页（完整轨迹） | P3 | 2026-12-01 | hash `#/s/...` · ShipmentDetailPage · 拉取 packageEvents · PR #1 |
| 今日同步 + 久未更新需关注 | P3 | 2026-11-30 | DailySyncBar · withStaleWatch（仅自建）· PR #1 |
| 最近更新 + 平台筛选 | P3 | 2026-11-30 | RecentUpdates · PlatformFilter · PR #1 |
| 看板搜索 + 净化污染标题 | P3 | 2026-11-30 | BoardSearch · displayName · extract 拒正文 · PR #1 |
| 服务端 TrackingMore 轮询 + pending 映射修复 | P1 | 2026-11-30 | `POST /api/track/poll` · auto 优先 TM · pending 不改成待发货 · PR #1 |
| 多配色主题 + 跟随系统 | P3 | 2026-11-30 | ThemePicker · sand/ocean/bamboo/ink/slate · system · PR #1 |
| 清单翻页 + 手动完成 | P3 | 2026-11-30 | SummaryList 完成按钮 · PaginationBar · POST /api/packages/:id/complete · 工具区折叠 · PR #1 |
| TrackingMore 真实查件（detect/create/get） | P1 | 2026-11-30 | `trackingmore.mjs` · 密钥注入 · providers=trackingmore · 建单后 pending · PR #1 |
| 核实队列清理非物流噪音 | P3 | 2026-11-30 | `cleanup-non-logistics` · 一键忽略支付类并关待办 · PR #1 |
| 接入 17TRACK 物流供应商 | P1 | 2026-11-30 | `seventeentrack.mjs` · 开发机注入后 `activeProvider=17track`；当前密钥被 17TRACK 拒为 401 · PR #1 |
| 导入跳过非物流平台（招商银行等） | P4 | 2026-11-30 | `isNonLogisticsImportPlatform` · 不再进核实 · PR #1 |
| P4-1 历史导入应用到本地订单 | P4 | 2026-11-30 | `stage_snapshot` + `apply` · 137→73 建单 / 64 核实 · 重复应用不加倍核实 · PR #1 |
| P4 Notion 单向镜像（推送 + 失败重试） | P4 | 2026-11-30 | `POST /api/sync/notion` · `notion_mirrors` · 无 token 不阻塞 · PR #1 |
| P2-4 匹配引擎（合并 / 核实 / 新建） | P2 | 2026-11-30 | `decideMatch` · `applyMailExtractUpdate` · 同单发货合并运单 · PR #1 |
| P2-3 抽取器（Amazon.jp / Buy&Ship / Amazon.com） | P2 | 2026-11-30 | `extractMail` · `POST /api/mail/extract` · 有订单号直接建单 · PR #1 |
| 手动导入信息（source_records） | P2 | 2026-11-30 | `POST /api/source-records` · `ManualImportPanel` · 分段导入+去重 · PR #1 |
| P2-2 邮件分类器接口（规则优先） | P2 | 2026-11-30 | `classifyMail` · `POST /api/mail/classify` · 营销主题否决 · 实拉核实 13→8 · PR #1 |
| P2-1 QQ IMAP 采集 + source_records 去重 | P2 | 2026-11-30 | `/api/mail/*` · `mailIngest` · `MailSyncBar` · 实拉 QQ 收件箱 · 二次同步全 dup · PR #1 |
| P3-3 核实队列 resolve API + UI | P3 | 2026-11-26 | `/api/review-items` · `ReviewQueue` · 冲突入队 · PR #1 |
| P3-1/P3-2 今日待办 API + 看板首区 | P3 | 2026-11-25 | `/api/tasks` · `TodayTasks` · 逾期优先 · PR #1 |
| 定时查询与推送落地 | P1 | 2026-11-25 | `trackRefresh` · refresh/poll/webhook · `ServerTrackPanel` · PR #1 |
| 五项产品决策锁定 | 决策 | 2026-11-24 | MVP 规格（Notion） |
| P0-1 50 封脱敏样本 + expected | P0 | 2026-11-24 | `p0/samples/` · PR #1 |
| P0-2 同步规则可运行测试 | P0 | 2026-11-24 | `tests/` · `npm test` · PR #1 |
| P0 覆盖矩阵与 README | P0 | 2026-11-24 | `p0/README.md` · `p0/coverage-matrix.md` |
| 台账双写存档 | 决策 | 2026-11-24 | `AGENTS.md` · `docs/DEV_LEDGER.md` · Memory |
| 粘贴文本自动识别订单 | P1 | 2026-11-24 | `AddOrderPanel` · `pasteParse` · 确认前不落库 |
| 物流供应商适配层 + mock | P1 | 2026-11-24 | `scripts/providers/*` · `/api/track` · 默认 mock |
| P1-1 Drizzle schema + migrate | P1 | 2026-11-24 | `server/db/*` · PGlite + `docker-compose.yml` |
| P1-2 订单/包裹 CRUD API | P1 | 2026-11-24 | `POST/GET /api/orders` · 一单多票 · 部分签收 |
| 前端对接服务端订单 API | P1 | 2026-11-24 | `ordersApi` · 确认写 `/api/orders` · 降级 localStorage · 「自建」筛 |

## 待办（下一阶段）

| 任务 | 阶段 | 验收标准 |
| --- | --- | --- |
| AI 服务商用真实 Key 验证 | P3 | 你在「设置 · AI 模型」填好 Claude / DeepSeek / Gemini Key 后点「测试连接」通过，再在一票运单上点「生成 AI 解读」 |
| 配置 NOTION_TOKEN 后实推镜像 | P4 | `.env` 写入 Integration 密钥后点「推送全部订单」 |
| 新供应商用真实密钥验证 | P2 | AfterShip / 快递鸟 / 顺丰「测试连接」通过并查到真实轨迹（快递鸟、顺丰签名细节资料不一） |
| 一键启动在 Windows 实测 | P2 | 双击 `启动看板.bat`：首次装依赖 + 构建 + 打开浏览器；`创建桌面快捷方式.bat` 生成快捷方式；关窗口即停止 |

## 阻塞

| 项 | 原因 |
| --- | --- |
| Next.js 迁移 | 已取消规格条目；Vite+API 先跑通 MVP，迁移可选不阻塞 |
