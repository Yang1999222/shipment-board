# 邮箱服务商名单

名单在 [`shared/mailProviders.ts`](../shared/mailProviders.ts)，前后端共用。这里记每一家的官方依据。

- 只认服务商自己的页面，第三方教程不算依据。查不到就不列，用户选「其他邮箱」自己填。
- 核对日期都是 2026-12-23，方法是打开官方页面读原文，再实际连接一次服务器（见「端口检查」）。**没有用真实账号登录过**。
- 端口都是 993（SSL）。`id` 存在用户的设置里，可以加，不能改、不能删。

## 已列出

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

## Outlook / Hotmail 为什么接不了

- 微软的 IMAP 说明写着：Outlook.com 的 IMAP 只接受 OAuth2，不再支持 Basic Authentication（用账号加密码登录的方式）。[停用公告](https://support.microsoft.com/en-US/Support/known-issues/modern-authentication-methods-now-needed-to-continue-syncing-outlook-email-in-non-microsoft-email-ap)说 2024-09-16 之后这样登录都会失败。应用密码也是拿账号加密码登录，属于同一种方式，所以判断以前写的「生成应用密码」已经不能用。
- 微软的页面有一处不一致：[另一页](https://support.microsoft.com/en-us/outlook/pop-imap-and-smtp-settings-for-outlook-com)还提到密码认不出时「可能需要应用密码」，但没说能用来登 IMAP。这里以专门讲 IMAP 的那页和停用公告为准，没有用真实账号试过。
- 要直接接，得给看板做微软的 OAuth2 登录，这次没做。
- 现在能用的办法：在 Outlook 里建一条规则，把邮件「重定向」到已经接好的邮箱。官方说明：[用规则自动转发或重定向](https://support.microsoft.com/en-us/outlook/mail/use-rules-to-automatically-forward-messages)。要选重定向：转发的邮件会显示成从你的账号发出，重定向的保留原发件人。

## 没列的

| 服务商 | 原因 |
| --- | --- |
| 腾讯企业邮箱海外线路、信创版，阿里企业邮箱香港等线路 | 同一家有几个地址，由公司决定，用「其他邮箱」填 |
| Zoho 公司域名、其他地区的账号 | 地址按账号不同，以自己设置页里显示的为准 |
| gmx.at、gmx.ch，yahoo.de 等其他国家的后缀 | 没找到写明这些后缀用哪个地址的官方页面，不自动识别；可以手动选 GMX 或 Yahoo 试 |

## 端口检查

2026-12-23 在一台 Windows 电脑上，对名单里的 27 个地址逐个连接 993 端口：全部连通，证书有效，都返回了 IMAP 的正常问候。做法是只建立加密连接、严格校验证书、读服务器的第一行回应，没有发送任何账号。

- 这只说明地址和端口是对的，不等于能登录。
- 网易 126、yeah.net 的官方文字只写了「换成对应的地址」，没逐个列出 IMAP 地址；这两个地址由这次连接确认。
- 189 的地址和专用密码来自官方页面，993 端口来自这次连接。

## 没能核实的

- **没有登录过任何一家**：上面都是官方页面的说法，能不能用以「测试连接」的结果为准。
- **网易 VIP126、188 的授权码步骤**：官方页面写了服务器地址，没写这两个后缀怎么生成授权码，步骤按网易个人邮箱的通用说明写，是推断的。
- **iCloud 的用户名**：Apple 说一般只填 @ 前面的部分，连不上再填完整地址。看板填的是完整地址。
- **德国 GMX 注册的 gmx.com 地址**：[官方](https://www.gmx.net/mail/e-mail-adressen/)只说德国 GMX 的部分套餐可以选这个后缀，用哪个服务器是推断的。自动识别按 gmx.com 国际版选。
- **阿里云个人邮箱**：官方说明比较旧，只写了用登录密码。
