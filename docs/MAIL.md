# 自动读邮箱：多个邮箱与服务商（v3.4.0）

总体流程（邮件 → 来源记录 → 识别 → 建单）见 [`ARCHITECTURE.md`](./ARCHITECTURE.md) §5.1；设计决定见 [`DECISIONS_v3.md`](./DECISIONS_v3.md)。

## 设置怎么存

- `appSettings.ts` 的 `mailboxes`（`PageMailbox[]`）：`id`、`enabled`、服务商、地址、服务器、端口、加密的授权码、验证时间、保存时间。最多 `MAILBOX_MAX` = 10 个。
- **读**：有列表用列表；没有就把旧的 `mailbox` 当第一个（id `main`），授权码不用重填。
- **写**：列表之外继续写 `mailbox` 给旧版本用：启用而且有授权码的第一个。旧版本不认「停用」，所以全部停用时写 `null`。
- **退回旧版本**：旧版读得到上面写的那一个。旧版存任何设置时不认识列表，会把它去掉；之后再升上来就只剩那一个，别的要重新加。
- `mailAccounts()` 给出要读的账号：页面上有就用页面的，否则用 `.env` 的 `MAIL_*`（id `env`）。

## 授权码怎么存

`server/services/secretBox.ts`（v2.66.5 起实现在 `scripts/lib/secretBox.mjs`，和物流供应商设置共用；`openField` 能读明文旧值，并告诉调用方要改写成密文）：AES-256-GCM，钥匙 `secret.key` 在 `app-settings.json` 旁边，`SECRET_KEY_PATH` 可改。`storageLocation` 搬数据文件夹时带上它。保存前先登录成功才存，`mail_test` 限流，操作记录不含授权码。页面是 `DataIntake` 下面的 `MailSettingsCard`，前端接口在 `src/lib/mailSettingsApi.ts`，服务端在 `server/routes/mailSettings.ts`。

## 怎么读

- `syncMailInbox` 按顺序一个个调 `pullMailbox`，同一时间只开一个连接；一个失败不影响下一个。
- 读到哪按「服务器 + 账号 + 文件夹」分开记（`mail_checkpoints`）。
- 登录失败只暂停那一个的定时读取，换好授权码保存或手动读成功后恢复；连不上网不暂停。暂停记在内存里，重启后会再试一次。
- 全部失败记 `failed`，部分失败记 `partial`。每次都写操作记录 `mail.sync`，`diff.mailboxes` 是每个邮箱的结果；重启后页面靠它显示「哪个邮箱上次出错」。
- **按日期、最近 7 / 30 天**只是补读一段，不动「读到哪」，更早没读的信下次照样会来。第一次读还没有记录时除外。
- 服务器重建过邮箱（`UIDVALIDITY` 变了）：编号从头记，不沿用旧的。
- 中途停止：读完手上这批就停，后面的邮箱也不读。中途停用、删除或清掉授权码：只停那一个。都只记到读完的地方，一封没读就不记。
- **两个页面同时保存**：登录成功以后再查一遍重复和数量上限；存进去的总是刚用来登录的那个授权码。

## 同一封信只收一次

- 邮件编号（Message-ID）和标题都一样，算同一封，不管从哪个邮箱、哪家服务商进来（`sourceStore.sameMailElsewhere`）。
- 没有编号的，按时间、发件人、标题、正文算出 `nomid-…`。旧版本给它们存的是 `uid-N`，按标题和时间对上，不重复收。
- 同一个订单的不同邮件，照旧按订单号合到一单。

## 接口

| 接口 | 说明 |
| --- | --- |
| `GET /api/settings/mail` | 邮箱列表（只有管理员能看，返回完整地址，授权码只说有没有） |
| `PUT /api/settings/mail` | 带 `id` 是改，不带是加；先登录成功才存 |
| `PUT /api/settings/mail/enabled` | `{ id, enabled }` 停用 / 启用 |
| `DELETE /api/settings/mail/auth?id=` · `DELETE /api/settings/mail?id=` | 清授权码 · 删除；不带 `id` 是第一个 |
| `POST /api/settings/mail/test` | 只登录试一下 |
| `POST /api/mail/sync` · `POST /api/mail/count` | 可带 `mailboxId`，不带就是全部启用的 |
| `GET /api/mail/refs?mails=&orders=` | 看板里提到的信：标题、发件人、时间、有没有原文、可能在哪家邮箱；各最多 100 个编号，不给正文，帮手 403 |
| `GET /api/mail/state` | 总状态，加上每个邮箱的状态、上次时间和错误 |
| `GET /api/mail/inbox` 等 | v3.15.0「收到的邮件」：每封认没认出来、标记、这封有用、认错了、记住发件人、哪几天没拉过；只给管理员，格式见 `shared/contracts/mailInbox.ts` |

除了管理员的邮箱设置，别处的地址都打码（`mailAccountLabels`，打码后重名的加「（2）」）；错误信息先去掉授权码再打码。自定义服务器地址每个邮箱、每次连接都过 `checkMailHostAllowed`。

## 邮箱服务商

名单在 `shared/mailProviders.ts`，前后端共用，只有这一份；每家的服务器和官方依据在下一节。分组、来源名这些小工具在 `shared/domain/mailSources.ts`。

- **自动选**：填地址时按后缀认。认不出（公司域名）就空着让用户选，不猜；用户自己选过以后不再跟着地址变。
- **去邮箱找**（v3.9.0）：`webmail` 是网页版首页，没写就用 `url`；「其他邮箱」没有。只有 Gmail 能按信的编号直接打开那一封，别家复制标题再去首页搜。
- **授权码或密码**：腾讯、网易的企业邮，阿里云个人，Yahoo! JAPAN，Zoho 和「其他邮箱」可能用账号密码，输入框写「授权码或密码」。存法一样：加密、只写不读。
- **登录失败的提示**带上这家的 `note`，比如 139 授权码 90 天过期、改了 QQ 密码授权码会失效。
- **iCloud**：先用完整地址登录；只有账号密码不对时，才用 @ 前面的部分再试一次。连不上、超时不重试，别家都不这样试。
- **Outlook / Hotmail**（`supported: false`）：不能新加，选到它时显示原因和「重定向」的步骤，接口返回 `provider_unsupported`。以前存的和 `.env` 里配的不删不改，照常尝试，登录失败时写明原因。

## 服务商名单和官方依据

- 只认服务商自己的页面，第三方教程不算依据。查不到就不列，用户选「其他邮箱」自己填。
- 核对日期都是 2026-12-23，方法是打开官方页面读原文，再实际连接一次服务器（见「端口检查」）。**没有用真实账号登录过**。
- 端口都是 993（SSL）。`id` 存在用户的设置里，可以加，不能改、不能删。

### 已列出

| 服务商 | id | 自动识别的后缀 | IMAP 地址 | 端口 | 要什么密码 | 官方依据 |
| --- | --- | --- | --- | --- | --- | --- |
| QQ 邮箱 | `qq` | qq.com、vip.qq.com、foxmail.com | imap.qq.com | 993 | 16 位授权码，要先开启服务 | [地址和授权码](https://help.mail.qq.com/detail/0/1088)、[生成步骤](https://help.mail.qq.com/detail/106/985)、[后缀](https://service.mail.qq.com/detail/0/262) |
| 腾讯企业邮箱 | `exmail` | 公司域名，要手动选 | imap.exmail.qq.com | 993 | 邮箱密码；开了安全登录的用客户端专用密码 | [说明](https://open.work.weixin.qq.com/help2/pc/19886) |
| 网易 163 | `163` | 163.com | imap.163.com | 993 | 授权码，要先开启服务 | [地址和端口](https://help.mail.163.com/faqDetail.do?code=d7a5dc8471cd0c0e8b4b8f4f8e49998b374173cfe9171305fa1ce630d7f67ac25c12dcb3d46222b6)、[新增授权码](https://help.mail.163.com/faqDetail.do?code=d7a5dc8471cd0c0e8b4b8f4f8e49998b374173cfe9171305fa1ce630d7f67ac286624f309a1a7089) |
| 网易 126 | `126` | 126.com | imap.126.com | 993 | 同上 | [同上，写明 126 换成对应地址](https://help.mail.163.com/faqDetail.do?code=d7a5dc8471cd0c0e8b4b8f4f8e49998b374173cfe9171305fa1ce630d7f67ac25c12dcb3d46222b6) |
| 网易 yeah.net | `yeah` | yeah.net | imap.yeah.net | 993 | 同上 | [同上，写明 yeah.net 换成对应地址](https://help.mail.163.com/faqDetail.do?code=d7a5dc8471cd0c0e8b4b8f4f8e49998b374173cfe9171305fa1ce630d7f67ac25c12dcb3d46222b6) |
| 网易 VIP163 | `vip163` | vip.163.com | imap.vip.163.com | 993 | 授权码 | [地址和端口](http://help.163.com/14/0807/16/A32EERJ100754J1M.html)、[授权码规则](http://help.163.com/14/0924/09/A6T8DMQS00754KNP.html) |
| 网易 VIP126 | `vip126` | vip.126.com | imap.vip.126.com | 993 | 授权码 | [地址和端口](http://help.163.com/14/0807/16/A32EERJ100754J1M.html) |
| 网易 188 | `188` | 188.com | imap.188.com | 993 | 授权码 | [地址和端口](http://help.163.com/14/0807/16/A32EERJ100754J1M.html) |
| 网易企业邮箱 | `qiye163` | 公司域名，要手动选 | imaphz.qiye.163.com | 993 | 邮箱密码；开了授权码的用授权码 | [地址和端口](https://office.163.com/helpCenter/mail/d/1967405873862115330.html)、[授权码](https://office.163.com/helpCenter/mail/d/1967865131602903042.html) |
| 阿里云个人邮箱 | `aliyun` | aliyun.com | imap.aliyun.com | 993 | 官方写的是邮箱登录密码 | [说明](https://help.aliyun.com/zh/document_detail/465545.html) |
| 阿里企业邮箱 | `aliqiye` | 公司域名，要手动选 | imap.qiye.aliyun.com | 993 | 三方客户端安全密码 | [地址和端口](https://help.aliyun.com/zh/document_detail/36576.html)、[安全密码](https://help.aliyun.com/zh/document_detail/444269.html)、[管理员放开](https://help.aliyun.com/zh/document_detail/444380.html) |
| 新浪 sina.com | `sina` | sina.com | imap.sina.com | 993 | 16 位授权码 | [地址和端口](https://help.sina.com.cn/comquestiondetail/view/367/)、[授权码](https://help.sina.com.cn/comquestiondetail/view/1566/)、[试用期限制](https://help.sina.com.cn/comquestiondetail/view/1567/) |
| 新浪 sina.cn | `sina-cn` | sina.cn | imap.sina.cn | 993 | 同上 | [同上](https://help.sina.com.cn/comquestiondetail/view/367/) |
| 新浪 VIP | `sina-vip` | vip.sina.com | imap.vip.sina.com | 993 | 同上 | [同上](https://help.sina.com.cn/comquestiondetail/view/367/) |
| 新浪 VIP（cn） | `sina-vip-cn` | vip.sina.cn | imap.vip.sina.cn | 993 | 同上 | [同上](https://help.sina.com.cn/comquestiondetail/view/367/) |
| 搜狐 | `sohu` | sohu.com | imap.sohu.com | 993 | 独立密码 | [地址和端口](https://se.mail.sohu.com/help/smtp-imap/q2)、[独立密码](https://se.mail.sohu.com/help/smtp-imap/q3) |
| 中国移动 139 | `139` | 139.com | imap.139.com | 993 | 授权码，90 天过期 | [地址和端口](https://help.mail.10086.cn/statichtml/1/Content/858.html)、[授权码](https://help.mail.10086.cn/statichtml/4/Content/1234606.html) |
| 中国电信 189 | `189` | 189.cn | imap.189.cn | 993 | 客户端专用密码 | [地址和专用密码](https://help.189.cn/client/client.html)；官方页没写 IMAP 的加密端口，993 由实际连接确认 |
| Gmail | `gmail` | gmail.com、googlemail.com | imap.gmail.com | 993 | 应用专用密码，要先开两步验证 | [地址和端口](https://developers.google.com/workspace/gmail/imap/imap-smtp)、[应用专用密码](https://support.google.com/accounts/answer/185833?hl=zh-Hans)、[IMAP 一直开着](https://support.google.com/mail/answer/7126229?hl=en) |
| Outlook / Hotmail | `outlook` | outlook.com、hotmail.com、live.com、msn.com | outlook.office365.com | 993 | **接不了**，见下 | [只接受 OAuth2](https://support.microsoft.com/en-us/outlook/settings-for-imap4-access-to-microsoft-personal-email-accounts) |
| iCloud | `icloud` | icloud.com、me.com、mac.com | imap.mail.me.com | 993 | App 专用密码，要先开双重认证 | [地址和端口](https://support.apple.com/zh-cn/102525)、[App 专用密码](https://support.apple.com/zh-cn/102654)、[后缀](https://support.apple.com/en-us/118230) |
| Yahoo | `yahoo` | yahoo.com、myyahoo.com、yahoo.co.uk、yahoo.fr | imap.mail.yahoo.com | 993 | 应用密码；有的账号没有这一项 | [地址和端口](https://help.yahoo.com/kb/SLN4075.html)、[应用密码](https://help.yahoo.com/kb/SLN15241.html)、[后缀](https://help.yahoo.com/kb/SLN2153.html) |
| Yahoo! JAPAN | `yahoo-jp` | yahoo.co.jp、ymail.ne.jp | imap.mail.yahoo.co.jp | 993 | 账号密码（2026-10-06 起要先改过一次） | [地址和开关](https://support.yahoo-net.jp/PccMail/s/article/H000007321)、[必须改密码](https://whatsnewmail.yahoo.co.jp/yahoo/20261006a.html)、[海外限制](https://whatsnewmail.yahoo.co.jp/yahoo/20250805a.html) |
| GMX（德国） | `gmx` | gmx.net、gmx.de | imap.gmx.net | 993 | 应用密码，要先打开 IMAP | [地址和端口](https://hilfe.gmx.net/pop-imap/imap/imap-serverdaten.html)、[打开 IMAP](https://hilfe.gmx.net/pop-imap/einschalten.html)、[应用密码](https://hilfe.gmx.net/account/logindaten/app-passwort.html)、[欧洲以外要应用密码](https://hilfe.gmx.net/pop-imap/kein-empfang-mailprogramm.html) |
| GMX（gmx.com） | `gmx-com` | gmx.com | imap.gmx.com | 993 | 应用专用密码，要先打开 IMAP | [地址和端口](https://support.gmx.com/pop-imap/imap/outlook.html)、[打开 IMAP](https://support.gmx.com/pop-imap/toggle.html)、[应用密码](https://support.gmx.com/security/2fa/application-specific-passwords.html) |
| WEB.DE | `webde` | web.de | imap.web.de | 993 | 应用密码，要先打开 IMAP | [地址和端口](https://hilfe.web.de/pop-imap/imap/imap-serverdaten.html)、[应用密码](https://hilfe.web.de/account/logindaten/app-passwort.html)、[欧洲以外要应用密码](https://hilfe.web.de/pop-imap/kein-empfang-mailprogramm.html) |
| Zoho 个人邮箱 | `zoho` | zoho.com、zohomail.com | imap.zoho.com | 993 | 登录密码；开了两步验证的用应用专用密码 | [说明](https://www.zoho.com/mail/help/imap-access.html) |

### Outlook / Hotmail 为什么接不了

- 微软的 IMAP 说明写着：Outlook.com 的 IMAP 只接受 OAuth2，不再支持 Basic Authentication（用账号加密码登录的方式）。[停用公告](https://support.microsoft.com/en-US/Support/known-issues/modern-authentication-methods-now-needed-to-continue-syncing-outlook-email-in-non-microsoft-email-ap)说 2024-09-16 之后这样登录都会失败。应用密码也是拿账号加密码登录，属于同一种方式，所以判断以前写的「生成应用密码」已经不能用。
- 微软的页面有一处不一致：[另一页](https://support.microsoft.com/en-us/outlook/pop-imap-and-smtp-settings-for-outlook-com)还提到密码认不出时「可能需要应用密码」，但没说能用来登 IMAP。这里以专门讲 IMAP 的那页和停用公告为准，没有用真实账号试过。
- 要直接接，得给看板做微软的 OAuth2 登录，这次没做。
- 现在能用的办法：在 Outlook 里建一条规则，把邮件「重定向」到已经接好的邮箱。官方说明：[用规则自动转发或重定向](https://support.microsoft.com/en-us/outlook/mail/use-rules-to-automatically-forward-messages)。要选重定向：转发的邮件会显示成从你的账号发出，重定向的保留原发件人。

### 没列的

| 服务商 | 原因 |
| --- | --- |
| 腾讯企业邮箱海外线路、信创版，阿里企业邮箱香港等线路 | 同一家有几个地址，由公司决定，用「其他邮箱」填 |
| Zoho 公司域名、其他地区的账号 | 地址按账号不同，以自己设置页里显示的为准 |
| gmx.at、gmx.ch，yahoo.de 等其他国家的后缀 | 没找到写明这些后缀用哪个地址的官方页面，不自动识别；可以手动选 GMX 或 Yahoo 试 |

### 端口检查

2026-12-23 在一台 Windows 电脑上，对名单里的 27 个地址逐个连接 993 端口：全部连通，证书有效，都返回了 IMAP 的正常问候。做法是只建立加密连接、严格校验证书、读服务器的第一行回应，没有发送任何账号。

- 这只说明地址和端口是对的，不等于能登录。
- 网易 126、yeah.net 的官方文字只写了「换成对应的地址」，没逐个列出 IMAP 地址；这两个地址由这次连接确认。
- 189 的地址和专用密码来自官方页面，993 端口来自这次连接。

### 没能核实的

- **没有登录过任何一家**：上面都是官方页面的说法，能不能用以「测试连接」的结果为准。
- **网易 VIP126、188 的授权码步骤**：官方页面写了服务器地址，没写这两个后缀怎么生成授权码，步骤按网易个人邮箱的通用说明写，是推断的。
- **网页版首页**（`webmail`，2026-12-26 查公开页面，没登录）：Yahoo! JAPAN、139、189、新浪、搜狐、Zoho 的地址在服务商自己的域名上、打得开，但没找到写明它的帮助页；GMX.net、WEB.DE 打开的是门户首页，登录入口在里面。
- **iCloud 的用户名**：Apple 说一般只填 @ 前面的部分，连不上再填完整地址。看板先用完整地址，被拒时再用前面的部分试一次。
- **德国 GMX 注册的 gmx.com 地址**：[官方](https://www.gmx.net/mail/e-mail-adressen/)只说德国 GMX 的部分套餐可以选这个后缀，用哪个服务器是推断的。自动识别按 gmx.com 国际版选。
- **阿里云个人邮箱**：官方说明比较旧，只写了用登录密码。
