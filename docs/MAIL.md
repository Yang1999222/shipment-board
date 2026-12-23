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

## 邮箱服务商

名单在 `shared/mailProviders.ts`，每家的服务器、官方依据、没列的和没核实的都在 [`MAIL_PROVIDERS.md`](./MAIL_PROVIDERS.md)。分组、来源名这些小工具在 `shared/domain/mailSources.ts`。

- **自动选**：填地址时按后缀认。认不出（公司域名）就空着让用户选，不猜；用户自己选过以后不再跟着地址变。
- **授权码或密码**：腾讯、网易的企业邮，阿里云个人，Yahoo! JAPAN，Zoho 和「其他邮箱」可能用账号密码，输入框写「授权码或密码」。存法一样：加密、只写不读。
- **登录失败的提示**带上这家的 `note`，比如 139 授权码 90 天过期、改了 QQ 密码授权码会失效。
- **iCloud**：先用完整地址登录；只有账号密码不对时，才用 @ 前面的部分再试一次。连不上、超时不重试，别家都不这样试。
- **Outlook / Hotmail**（`supported: false`）：不能新加，选到它时显示原因和「重定向」的步骤，接口返回 `provider_unsupported`。以前存的和 `.env` 里配的不删不改，照常尝试，登录失败时写明原因。
