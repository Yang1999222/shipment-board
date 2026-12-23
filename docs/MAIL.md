# 自动读邮箱：多个邮箱与服务商（v3.4.0）

总体流程（邮件 → 来源记录 → 识别 → 建单）见 [`ARCHITECTURE.md`](./ARCHITECTURE.md) §5.1；设计决定见 [`REQUIREMENTS_ARCHITECTURE_v3.md`](./REQUIREMENTS_ARCHITECTURE_v3.md) §10。

## 设置怎么存

- `appSettings.ts` 的 `mailboxes`（`PageMailbox[]`）：`id`、`enabled`、服务商、地址、服务器、端口、加密的授权码、验证时间、保存时间。最多 `MAILBOX_MAX` = 10 个。
- **读**：有列表用列表；没有就把旧的 `mailbox` 当第一个（id `main`），授权码不用重填。
- **写**：列表之外继续写 `mailbox` = 第一个启用的，给旧版本用。
- **退回旧版本**：旧版读得到列表里第一个启用的邮箱。旧版存任何设置时不认识列表，会把它去掉；之后再升上来就只剩那一个，别的要重新加。
- `mailAccounts()` 给出要读的账号：页面上有就用页面的，否则用 `.env` 的 `MAIL_*`（id `env`）。

## 授权码怎么存

`server/services/secretBox.ts`（v2.66.5 起实现在 `scripts/lib/secretBox.mjs`，和物流供应商设置共用；`openField` 能读明文旧值，并告诉调用方要改写成密文）：AES-256-GCM，钥匙 `secret.key` 在 `app-settings.json` 旁边，`SECRET_KEY_PATH` 可改。`storageLocation` 搬数据文件夹时带上它。保存前先登录成功才存，`mail_test` 限流，操作记录不含授权码。页面是 `DataIntake` 下面的 `MailSettingsCard`，前端接口在 `src/lib/mailSettingsApi.ts`，服务端在 `server/routes/mailSettings.ts`。

## 怎么读

- `syncMailInbox` 按顺序一个个调 `pullMailbox`，同一时间只开一个连接；一个失败不影响下一个。
- 读到哪按「服务器 + 账号 + 文件夹」分开记（`mail_checkpoints`）。
- 登录失败只暂停那一个的定时读取，换好授权码保存或手动读成功后恢复；连不上网不暂停。暂停记在内存里，重启后会再试一次。
- 全部失败记 `failed`，部分失败记 `partial`。每次都写操作记录 `mail.sync`，`diff.mailboxes` 是每个邮箱的结果；重启后页面靠它显示「哪个邮箱上次出错」。
- 中途停止、停用或删除：没轮到的不再读。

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
| `GET /api/mail/state` | 总状态，加上每个邮箱的状态、上次时间和错误 |

除了管理员的邮箱设置，别处的地址都打码（`mailAccountLabels`，打码后重名的加「（2）」）；错误信息先去掉授权码再打码。自定义服务器地址每个邮箱、每次连接都过 `checkMailHostAllowed`。

## 邮箱服务商（2026-12-22 按各家官方帮助页核对）

目录在 `shared/domain/mailProviders.ts`，每一家都带官方说明的链接，页面的教程弹窗里能点开。端口都是 993（SSL）。

| 服务商 | 服务器 | 填什么 |
| --- | --- | --- |
| QQ 邮箱 / Foxmail | `imap.qq.com` | 授权码 |
| 腾讯企业邮箱 | `imap.exmail.qq.com` | 客户端授权码 |
| 网易 163 / 126 / yeah.net | `imap.163.com` / `imap.126.com` / `imap.yeah.net` | 授权码 |
| 网易企业邮箱 | `imaphz.qiye.163.com` | 客户端授权码 |
| 阿里云邮箱（个人） | `imap.aliyun.com` | 三方客户端安全密码；没有这项的用邮箱密码 |
| 阿里企业邮箱 | `imap.qiye.aliyun.com` | 三方客户端安全密码 |
| 新浪邮箱 | 按后缀：`imap.sina.com` / `imap.sina.cn` / `imap.vip.sina.com` / `imap.vip.sina.cn` | 授权码 |
| 中国移动 139 | `imap.139.com` | 授权码 |
| 中国电信 189 | `imap.189.cn` | 客户端专用密码 |
| Gmail | `imap.gmail.com` | 应用专用密码 |
| iCloud | `imap.mail.me.com` | App 专用密码 |
| Yahoo | `imap.mail.yahoo.com` | 应用密码 |
| 日本雅虎 | `imap.mail.yahoo.co.jp` | 登录密码（它没有单独的授权码） |
| GMX | `imap.gmx.net`；`gmx.com` 等用 `imap.gmx.com` | 应用专用密码 |
| WEB.DE | `imap.web.de` | 应用专用密码 |
| Zoho（个人） | `imap.zoho.com` | 应用专用密码 |

不能直接接、没有列的：

- **Outlook / Hotmail / Live 个人账号**：微软从 2024-09-16 起停用密码方式登录（含应用密码），只认 OAuth 网页授权，看板没有做。选单里保留这一项，但只显示原因和「在 Outlook 里设转发」的步骤，接口也拒绝保存。
- **搜狐邮箱**：官方帮助页没有写 IMAP 服务器，不列；知道地址的可以走「其他邮箱」。
- **公司、学校自己的邮箱，Zoho 的企业版和欧洲、日本等其他区**：服务器各不相同，走「其他邮箱」自己填。

已知的不确定：189 的帮助页只写了服务器、没写端口，993 是通用端口；网易企业邮的服务器分机房，连不上时用管理员给的地址走「其他邮箱」。这些服务器没有用真账号登录验证过。
