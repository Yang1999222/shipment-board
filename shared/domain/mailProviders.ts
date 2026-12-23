/**
 * v3.4.0 邮箱服务商目录：服务器地址、端口、去哪里拿授权码。服务端和页面共用这一份。
 *
 * 收录规则：服务器地址要能在这家自己的帮助页查到（`docs`，2026-12-22 核对），
 * 查不到的不列，让用户走「其他邮箱」自己填。没列的和原因见 docs/ARCHITECTURE.md「邮箱服务商」。
 */

export type MailProvider = {
  id: string;
  name: string;
  /** 选单里的分组 */
  group: "cn" | "intl" | "other";
  /** IMAP 服务器；custom 为空，由用户填 */
  host: string;
  port: number;
  /** 地址后缀，用来自动认出服务商 */
  domains: string[];
  /** 同一家按地址后缀分服务器的，后缀 → 服务器 */
  hostByDomain?: Record<string, string>;
  /** 这家把 IMAP 用的密码叫什么 */
  codeName: string;
  /** 拿授权码的步骤 */
  steps: string[];
  /** 打开哪个网页去设置 */
  url: string;
  urlLabel: string;
  /** 官方帮助页（服务器地址的依据） */
  docs: string;
  /** 不能用授权码登录的：说明原因和替代办法，不能保存 */
  unsupported?: { reason: string; steps: string[] };
};

const PASTE = "复制它，回到这里粘贴到「授权码」，点「测试连接」。";
const NETEASE_STEPS = [
  "登录邮箱网页版，点上方「设置 → POP3/SMTP/IMAP」；",
  "开启「IMAP/SMTP 服务」，按提示用手机扫码或发短信验证；",
  "页面会显示 16 位授权码（只显示一次）；",
  PASTE,
];
const NETEASE_DOCS =
  "https://help.mail.163.com/faqDetail.do?code=d7a5dc8471cd0c0e8b4b8f4f8e49998b374173cfe9171305fa1ce630d7f67ac22b85ac2e7c90cd63";
const deSteps = [
  "登录网页版，打开邮箱「Einstellungen（设置）→ POP3/IMAP」，打开「POP3- und IMAP-Zugriff erlauben」；",
  "长时间不用时它会自动关掉，读不到信先看这里；",
  "开了两步验证的，在账号安全设置里新建一个 App-Passwort（应用专用密码）；没开的用登录密码；",
  "回到这里填进「授权码」，点「测试连接」。",
];

export const MAIL_PROVIDERS: MailProvider[] = [
  {
    id: "qq",
    name: "QQ 邮箱 / Foxmail",
    group: "cn",
    host: "imap.qq.com",
    port: 993,
    domains: ["qq.com", "vip.qq.com", "foxmail.com"],
    codeName: "授权码",
    steps: [
      "登录 QQ 邮箱网页版（Foxmail 地址也在这里登录），进入「设置 → 账号与安全」；",
      "在「安全设置」里开启「POP3/IMAP/SMTP 服务」；",
      "按提示用绑定的手机完成验证，页面会显示一串 16 位授权码；",
      "复制它，回到这里粘贴到「授权码」，点「测试连接」。改了 QQ 密码以后授权码会失效，要重新生成。",
    ],
    url: "https://mail.qq.com/",
    urlLabel: "打开 QQ 邮箱",
    docs: "https://wx.mail.qq.com/list/readtemplate?name=app_intro.html#/agreement/authorizationCode",
  },
  {
    id: "exmail",
    name: "腾讯企业邮箱",
    group: "cn",
    host: "imap.exmail.qq.com",
    port: 993,
    domains: [],
    codeName: "客户端授权码",
    steps: [
      "公司管理员要先在企业微信管理后台「协作 → 邮件 → 安全管理 → 客户端访问权限」里允许 IMAP；",
      "登录企业邮箱网页版，在「设置 → 收发信设置」里开启 IMAP/SMTP 服务；",
      "开了「安全登录」的，在「设置 → 邮箱绑定」里拿客户端授权码；没开的用邮箱密码；",
      "回到这里填进「授权码」，点「测试连接」。",
    ],
    url: "https://exmail.qq.com/",
    urlLabel: "打开腾讯企业邮箱",
    docs: "https://open.work.weixin.qq.com/help2/pc/19886",
  },
  {
    id: "163",
    name: "网易 163 邮箱",
    group: "cn",
    host: "imap.163.com",
    port: 993,
    domains: ["163.com"],
    codeName: "授权码",
    steps: NETEASE_STEPS,
    url: "https://mail.163.com/",
    urlLabel: "打开 163 邮箱",
    docs: NETEASE_DOCS,
  },
  {
    id: "126",
    name: "网易 126 邮箱",
    group: "cn",
    host: "imap.126.com",
    port: 993,
    domains: ["126.com"],
    codeName: "授权码",
    steps: NETEASE_STEPS,
    url: "https://mail.126.com/",
    urlLabel: "打开 126 邮箱",
    docs: NETEASE_DOCS,
  },
  {
    id: "yeah",
    name: "网易 yeah.net 邮箱",
    group: "cn",
    host: "imap.yeah.net",
    port: 993,
    domains: ["yeah.net"],
    codeName: "授权码",
    steps: NETEASE_STEPS,
    url: "https://mail.yeah.net/",
    urlLabel: "打开 yeah.net 邮箱",
    docs: NETEASE_DOCS,
  },
  {
    id: "qiye163",
    name: "网易企业邮箱",
    group: "cn",
    host: "imaphz.qiye.163.com",
    port: 993,
    domains: [],
    codeName: "客户端授权码",
    steps: [
      "登录网易企业邮箱网页版，在设置里打开客户端授权码并生成一个（看不到这一项的，找公司管理员开权限）；",
      "没开授权码功能的，用邮箱密码；",
      "回到这里填进「授权码」，点「测试连接」；",
      "连不上时，问管理员你们公司用的 IMAP 服务器地址，再改选「其他邮箱」自己填。",
    ],
    url: "https://qiye.163.com/login/",
    urlLabel: "打开网易企业邮箱",
    docs: "https://office.163.com/helpCenter/mail/d/1892515196109991937.html",
  },
  {
    id: "aliyun",
    name: "阿里云邮箱（个人）",
    group: "cn",
    host: "imap.aliyun.com",
    port: 993,
    domains: ["aliyun.com"],
    codeName: "密码",
    steps: [
      "登录阿里云邮箱网页版，在设置里确认允许用客户端（IMAP）收信；",
      "设置里有「三方客户端安全密码」的，生成一个来用；没有的用邮箱密码；",
      "回到这里填进「授权码」，点「测试连接」。",
    ],
    url: "https://mail.aliyun.com/",
    urlLabel: "打开阿里云邮箱",
    docs: "https://help.aliyun.com/zh/document_detail/465307.html",
  },
  {
    id: "alimail",
    name: "阿里企业邮箱",
    group: "cn",
    host: "imap.qiye.aliyun.com",
    port: 993,
    domains: [],
    codeName: "三方客户端安全密码",
    steps: [
      "阿里企业邮箱默认不让第三方客户端登录，要公司管理员先给你的账号打开 IMAP 权限；",
      "登录网页版，在账号安全设置里生成一个「三方客户端安全密码」；",
      PASTE,
    ],
    url: "https://qiye.aliyun.com/",
    urlLabel: "打开阿里企业邮箱",
    docs: "https://help.aliyun.com/zh/document_detail/36576.html",
  },
  {
    id: "sina",
    name: "新浪邮箱",
    group: "cn",
    host: "imap.sina.com",
    port: 993,
    domains: ["sina.com", "sina.cn", "vip.sina.com", "vip.sina.cn"],
    hostByDomain: { "sina.cn": "imap.sina.cn", "vip.sina.com": "imap.vip.sina.com", "vip.sina.cn": "imap.vip.sina.cn" },
    codeName: "授权码",
    steps: [
      "登录新浪邮箱网页版，进入「设置 → 客户端 pop/imap/smtp」；",
      "把「授权码状态」设为开启，按提示用手机验证，弹窗里勾上开启 IMAP 服务；",
      "页面会显示 16 位授权码（只显示一次）；",
      PASTE,
    ],
    url: "https://mail.sina.com.cn/",
    urlLabel: "打开新浪邮箱",
    docs: "https://help.sina.com.cn/comquestiondetail/view/160/",
  },
  {
    id: "139",
    name: "中国移动 139 邮箱",
    group: "cn",
    host: "imap.139.com",
    port: 993,
    domains: ["139.com"],
    codeName: "授权码",
    steps: [
      "电脑登录 139 邮箱网页版，点右上角「设置 → 常规设置 → 账户与安全 → 邮箱协议设置」；",
      "勾上「开启 IMAP/SMTP 服务」，保存，按提示收短信验证码；",
      "生成授权码；",
      PASTE,
    ],
    url: "https://mail.10086.cn/",
    urlLabel: "打开 139 邮箱",
    docs: "https://help.mail.10086.cn/statichtml/0/Content/858.html",
  },
  {
    id: "189",
    name: "中国电信 189 邮箱",
    group: "cn",
    host: "imap.189.cn",
    port: 993,
    domains: ["189.cn"],
    codeName: "客户端专用密码",
    steps: [
      "登录 189 邮箱网页版，在「设置」里确认已开启 IMAP/POP3/SMTP 服务；",
      "进入「设置 → 安全」，点「生成客户端专用密码」（只显示一次）；",
      PASTE,
    ],
    url: "https://mail.189.cn/",
    urlLabel: "打开 189 邮箱",
    docs: "https://help.189.cn/mailType/mailType.html",
  },
  {
    id: "gmail",
    name: "Gmail",
    group: "intl",
    host: "imap.gmail.com",
    port: 993,
    domains: ["gmail.com", "googlemail.com"],
    codeName: "应用专用密码",
    steps: [
      "Google 账号要先开启「两步验证」；",
      "打开 Google 账号的「应用专用密码」页面，新建一个（名字随便写，比如「物流看板」）；",
      "页面会显示 16 位密码，这就是授权码；",
      PASTE,
    ],
    url: "https://myaccount.google.com/apppasswords",
    urlLabel: "打开应用专用密码",
    docs: "https://support.google.com/mail/answer/7126229",
  },
  {
    id: "icloud",
    name: "iCloud 邮箱",
    group: "intl",
    host: "imap.mail.me.com",
    port: 993,
    domains: ["icloud.com", "me.com", "mac.com"],
    codeName: "App 专用密码",
    steps: [
      "Apple 账户要先开启「双重认证」；",
      "登录 account.apple.com，进入「登录与安全 → App 专用密码」，新建一个；",
      "复制它，回到这里粘贴到「授权码」，点「测试连接」。改了 Apple 账户密码以后要重新生成。",
    ],
    url: "https://account.apple.com/",
    urlLabel: "打开 Apple 账户",
    docs: "https://support.apple.com/102525",
  },
  {
    id: "yahoo",
    name: "Yahoo 邮箱",
    group: "intl",
    host: "imap.mail.yahoo.com",
    port: 993,
    domains: ["yahoo.com", "ymail.com", "rocketmail.com", "yahoo.de", "yahoo.co.uk", "yahoo.fr", "yahoo.it", "yahoo.es"],
    codeName: "应用密码",
    steps: [
      "登录 Yahoo 的「Account Security（账号安全）」页面；",
      "在「External connections」下点「Create app password」，生成一个（有的账号没有这一项，就接不了）；",
      PASTE,
    ],
    url: "https://login.yahoo.com/account/security",
    urlLabel: "打开 Yahoo 账号安全",
    docs: "https://help.yahoo.com/kb/SLN4075.html",
  },
  {
    id: "yahoojp",
    name: "日本雅虎邮箱",
    group: "intl",
    host: "imap.mail.yahoo.co.jp",
    port: 993,
    domains: ["yahoo.co.jp", "ymail.ne.jp"],
    codeName: "登录密码",
    steps: [
      "登录 Yahoo!メール 网页版，点右上角设置，打开「IMAP/POP/SMTPアクセス」；",
      "「Yahoo! JAPAN公式サービス以外からのアクセス」选「許可する」，IMAP 选「利用する」，按「保存」；",
      "日本雅虎没有单独的授权码，这里填 Yahoo! JAPAN ID 的登录密码；平时不用密码登录的，要先设一个；",
      "太久没读信它会自动关掉，读不到时先回到第 2 步看一眼。",
    ],
    url: "https://mail.yahoo.co.jp/",
    urlLabel: "打开日本雅虎邮箱",
    docs: "https://support.yahoo-net.jp/PccMail/s/article/H000007321",
  },
  {
    id: "gmx",
    name: "GMX",
    group: "intl",
    host: "imap.gmx.net",
    port: 993,
    domains: ["gmx.de", "gmx.net", "gmx.at", "gmx.ch", "gmx.com", "gmx.us", "gmx.co.uk"],
    hostByDomain: { "gmx.com": "imap.gmx.com", "gmx.us": "imap.gmx.com", "gmx.co.uk": "imap.gmx.com" },
    codeName: "应用专用密码",
    steps: deSteps,
    url: "https://www.gmx.net/",
    urlLabel: "打开 GMX",
    docs: "https://hilfe.gmx.net/pop-imap/imap/imap-serverdaten.html",
  },
  {
    id: "webde",
    name: "WEB.DE",
    group: "intl",
    host: "imap.web.de",
    port: 993,
    domains: ["web.de"],
    codeName: "应用专用密码",
    steps: deSteps,
    url: "https://web.de/",
    urlLabel: "打开 WEB.DE",
    docs: "https://hilfe.web.de/pop-imap/imap/imap-serverdaten.html",
  },
  {
    id: "zoho",
    name: "Zoho 邮箱（个人）",
    group: "intl",
    host: "imap.zoho.com",
    port: 993,
    domains: ["zohomail.com", "zoho.com"],
    codeName: "应用专用密码",
    steps: [
      "登录 Zoho Mail 网页版，在「Settings → Mail Accounts → IMAP」里勾上「IMAP Access」；",
      "开了两步验证的，在 Zoho 账号安全设置里生成「Application-specific Password」；没开的用登录密码；",
      "回到这里填进「授权码」，点「测试连接」；",
      "公司域名的，或者账号不在美国站的（.eu、.in、.com.cn 等），服务器不一样：照 IMAP 设置页写的地址，改选「其他邮箱」自己填。",
    ],
    url: "https://mail.zoho.com/",
    urlLabel: "打开 Zoho Mail",
    docs: "https://www.zoho.com/mail/help/imap-access.html",
  },
  {
    id: "outlook",
    name: "Outlook / Hotmail",
    group: "intl",
    host: "outlook.office365.com",
    port: 993,
    domains: ["outlook.com", "hotmail.com", "live.com", "msn.com", "outlook.jp", "outlook.de", "hotmail.co.jp", "hotmail.de", "hotmail.co.uk", "live.jp", "live.cn"],
    codeName: "授权码",
    steps: [],
    url: "https://outlook.live.com/mail/0/options/mail/forwarding",
    urlLabel: "打开 Outlook 转发设置",
    docs: "https://support.microsoft.com/office/c5d65390-9676-4763-b41f-d7986499a90d",
    unsupported: {
      reason: "微软从 2024 年 9 月 16 日起不再让第三方程序用密码或应用密码登录 Outlook / Hotmail，所以这里接不了。可以让 Outlook 把邮件自动转到已经接好的邮箱：",
      steps: [
        "先在这里接好另一个邮箱（比如 QQ、163 或 Gmail）；",
        "打开 Outlook 网页版「设置 → 邮件 → 转发」，可能要再验证一次身份；",
        "打开「启用转发」，填那个邮箱的地址，勾上「保留转发邮件的副本」，保存；",
        "之后的新邮件会跟着那个邮箱一起进来。以前的邮件不会补转，可以在 Outlook 里打开，手动转发过去。",
      ],
    },
  },
  {
    id: "custom",
    name: "其他邮箱",
    group: "other",
    host: "",
    port: 993,
    domains: [],
    codeName: "授权码",
    steps: [
      "在邮箱的帮助页搜「IMAP」，找到收信（IMAP）服务器地址和端口，端口一般是 993（SSL）；",
      "在邮箱设置里开启 IMAP，有「授权码」或「应用专用密码」的生成一个，没有的用邮箱密码；",
      "回到这里填好服务器、端口和授权码，点「测试连接」。",
    ],
    url: "",
    urlLabel: "",
    docs: "",
  },
];

export const MAIL_GROUP_LABEL: Record<MailProvider["group"], string> = { cn: "国内", intl: "海外", other: "其他" };

export function mailProvider(id: string | null | undefined): MailProvider | undefined {
  return MAIL_PROVIDERS.find((p) => p.id === id);
}

function domainOf(address: string): string {
  return address.trim().toLowerCase().split("@")[1] ?? "";
}

/** 按地址后缀认服务商；企业邮箱用自己的域名，认不出来，返回 undefined。 */
export function providerForAddress(address: string): MailProvider | undefined {
  const domain = domainOf(address);
  return domain ? MAIL_PROVIDERS.find((p) => p.domains.includes(domain)) : undefined;
}

/** 这个地址该连哪台服务器（新浪、GMX 按后缀分）。custom 返回空字符串。 */
export function mailHostFor(p: MailProvider, address: string): string {
  return p.hostByDomain?.[domainOf(address)] ?? p.host;
}

/** 来源记录里的 source 值。QQ 沿用早年的写法。 */
export function mailSourceOf(provider: string | null | undefined): string {
  return provider === "qq" ? "qq_mail" : provider || "mail";
}

/** 所有邮箱来源的 source 值：判断同一封信是不是从别的邮箱进来过。 */
export const MAIL_SOURCES: string[] = [...MAIL_PROVIDERS.map((p) => mailSourceOf(p.id)), "mail"];
