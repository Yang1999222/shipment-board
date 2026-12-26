/**
 * 邮箱服务商名单：IMAP 地址、怎么拿授权码、官方依据。前后端共用。
 * 只收服务商自己的帮助页写明的设置，依据和核对日期见 docs/MAIL.md。
 * id 存在用户的设置里：可以加，不能改、不能删。
 */
export type MailProvider = {
  id: string;
  name: string;
  /** custom 是空的，由用户填 */
  host: string;
  port: number;
  /** 邮箱地址 @ 后面的部分，小写；用来按地址自动选 */
  domains: string[];
  /** 怎么拿到授权码；接不了的是别的办法怎么做 */
  steps: string[];
  /** 去哪里设置 */
  url: string;
  urlLabel: string;
  /** 网页版收信的首页；和 url 一样的不写。只收服务商自己域名下的 */
  webmail?: string;
  /** 写着服务器地址和端口的官方页；只有「其他邮箱」是 null */
  official: string | null;
  /** false = 服务商不让用授权码登录，接不了 */
  supported: boolean;
  /** 要特别提醒的；接不了时写原因和别的办法 */
  note?: string;
};

const PASTE = "复制它，回到这里粘贴到「邮箱授权码」，点「测试连接」。";

/** 网易个人邮箱几个后缀的步骤一样 */
const NETEASE_STEPS = [
  "登录网页版邮箱，点上方「设置 → POP3/SMTP/IMAP」；",
  "开启「IMAP/SMTP 服务」，再点「新增授权密码」，按提示验证；",
  "页面会显示授权码（只显示一次）；",
  PASTE,
];
const NETEASE_NOTE = "拉不到一个月前的邮件时，在网页版设置里把「仅收取最近30天」改成「收取全部」。";
const NETEASE_FAQ = "https://help.mail.163.com/faqDetail.do?code=d7a5dc8471cd0c0e8b4b8f4f8e49998b374173cfe9171305fa1ce630d7f67ac25c12dcb3d46222b6";
const NETEASE_VIP_FAQ = "http://help.163.com/14/0807/16/A32EERJ100754J1M.html";

const SINA_STEPS = [
  "登录新浪邮箱网页版，进入「设置区 → 客户端POP/IMAP/SMTP」；",
  "把授权码状态设为开启，用手机完成验证，弹窗里勾选开启 IMAP；",
  "页面会显示 16 位授权码（只显示一次）；",
  PASTE,
];
const SINA_NOTE = "新注册的 3 天试用期内不能用，要先升级为正式用户。";
const SINA_HELP = "https://help.sina.com.cn/comquestiondetail/view/367/";

/** GMX 德国版和 WEB.DE 是同一套页面 */
const germanSteps = (name: string) => [
  `登录 ${name}，点右上角姓名缩写 →「E-Mail-Einstellungen」，打开「POP3- und IMAP-Zugriff erlauben」；`,
  "再点姓名缩写 →「Account verwalten → Login & Sicherheit → App-Passwörter verwalten」；",
  "点「Neues App-Passwort erstellen」，名字随便写，密码只显示一次；",
  PASTE,
];
const GERMAN_NOTE = "在欧洲、美国、加拿大以外连接，必须用应用密码（App-Passwort）。长时间不用，IMAP 会自动关掉，要重新打开。";

/** 支持的每一家都有官方页面写明 IMAP 地址；查不到的不列，用户走「其他邮箱」。 */
export const MAIL_PROVIDERS: MailProvider[] = [
  {
    id: "qq",
    name: "QQ 邮箱",
    host: "imap.qq.com",
    port: 993,
    domains: ["qq.com", "vip.qq.com", "foxmail.com"],
    steps: [
      "登录 QQ 邮箱网页版，进入「设置 → 账号与安全 → 安全设置」；",
      "开启「POP3/IMAP/SMTP/Exchange/CardDAV 服务」，按提示用绑定的手机验证；",
      "点「生成授权码」，页面会显示一串 16 位授权码；",
      PASTE,
    ],
    url: "https://mail.qq.com/",
    urlLabel: "打开 QQ 邮箱",
    official: "https://help.mail.qq.com/detail/0/1088",
    supported: true,
    note: "改了 QQ 密码，授权码会失效，要重新生成。",
  },
  {
    id: "exmail",
    name: "腾讯企业邮箱",
    host: "imap.exmail.qq.com",
    port: 993,
    domains: [],
    steps: [
      "登录企业邮箱网页版，进入「设置 → 收发信设置」，开启 IMAP 服务；",
      "再到「设置 → 邮箱绑定」，看有没有开启「安全登录」；",
      "开了就在那里生成客户端专用密码；没开就用邮箱密码；",
      "把密码粘贴到「邮箱授权码」，点「测试连接」。",
    ],
    url: "https://exmail.qq.com/",
    urlLabel: "打开腾讯企业邮箱",
    official: "https://open.work.weixin.qq.com/help2/pc/19886",
    supported: true,
    note: "找不到 IMAP 开关时，要请公司管理员在后台放开客户端访问权限。",
  },
  {
    id: "163",
    name: "网易 163 邮箱",
    host: "imap.163.com",
    port: 993,
    domains: ["163.com"],
    steps: NETEASE_STEPS,
    url: "https://mail.163.com/",
    urlLabel: "打开 163 邮箱",
    official: NETEASE_FAQ,
    supported: true,
    note: NETEASE_NOTE,
  },
  {
    id: "126",
    name: "网易 126 邮箱",
    host: "imap.126.com",
    port: 993,
    domains: ["126.com"],
    steps: NETEASE_STEPS,
    url: "https://mail.126.com/",
    urlLabel: "打开 126 邮箱",
    official: NETEASE_FAQ,
    supported: true,
    note: NETEASE_NOTE,
  },
  {
    id: "yeah",
    name: "网易 yeah.net 邮箱",
    host: "imap.yeah.net",
    port: 993,
    domains: ["yeah.net"],
    steps: NETEASE_STEPS,
    url: "https://mail.yeah.net/",
    urlLabel: "打开 yeah.net 邮箱",
    official: NETEASE_FAQ,
    supported: true,
    note: NETEASE_NOTE,
  },
  {
    id: "vip163",
    name: "网易 VIP163 邮箱",
    host: "imap.vip.163.com",
    port: 993,
    domains: ["vip.163.com"],
    steps: NETEASE_STEPS,
    url: "https://vip.163.com/",
    urlLabel: "打开 VIP163 邮箱",
    official: NETEASE_VIP_FAQ,
    supported: true,
  },
  {
    id: "vip126",
    name: "网易 VIP126 邮箱",
    host: "imap.vip.126.com",
    port: 993,
    domains: ["vip.126.com"],
    steps: NETEASE_STEPS,
    url: "https://vip.126.com/",
    urlLabel: "打开 VIP126 邮箱",
    official: NETEASE_VIP_FAQ,
    supported: true,
  },
  {
    id: "188",
    name: "网易 188 邮箱",
    host: "imap.188.com",
    port: 993,
    domains: ["188.com"],
    steps: NETEASE_STEPS,
    url: "https://www.188.com/",
    urlLabel: "打开 188 邮箱",
    official: NETEASE_VIP_FAQ,
    supported: true,
  },
  {
    id: "qiye163",
    name: "网易企业邮箱",
    host: "imaphz.qiye.163.com",
    port: 993,
    domains: [],
    steps: [
      "登录企业邮箱网页版，进入「设置 → 客户端设置」，确认 IMAP 已开启；",
      "到「设置 → 客户端授权码」开启并生成；没有这一项就用邮箱密码；",
      "按页面提示点完确认，授权码才生效；",
      PASTE,
    ],
    url: "https://qiye.163.com/",
    urlLabel: "打开网易企业邮箱",
    webmail: "https://qiye.163.com/login/",
    official: "https://office.163.com/helpCenter/mail/d/1967405873862115330.html",
    supported: true,
    note: "授权码可能要请公司管理员在后台开启。",
  },
  {
    id: "aliyun",
    name: "阿里云个人邮箱",
    host: "imap.aliyun.com",
    port: 993,
    domains: ["aliyun.com"],
    steps: [
      "官方说明写的是直接用邮箱登录密码，没有提到授权码；",
      "把登录密码填到「邮箱授权码」，点「测试连接」；",
      "连不上时，登录网页版看设置里有没有 IMAP 或客户端密码的开关。",
    ],
    url: "https://mail.aliyun.com/",
    urlLabel: "打开阿里云邮箱",
    official: "https://help.aliyun.com/zh/document_detail/465545.html",
    supported: true,
  },
  {
    id: "aliqiye",
    name: "阿里企业邮箱",
    host: "imap.qiye.aliyun.com",
    port: 993,
    domains: [],
    steps: [
      "登录阿里邮箱网页版，进入「设置 → 查看更多设置 → 账户与安全 → 账户安全」；",
      "打开「三方客户端安全密码」，点「生成新密码」，用手机验证；",
      "在「设备」里写个名字并点「确定」，密码才生效（只显示一次）；",
      PASTE,
    ],
    url: "https://qiye.aliyun.com/",
    urlLabel: "打开阿里企业邮箱",
    official: "https://help.aliyun.com/zh/document_detail/36576.html",
    supported: true,
    note: "新开的阿里企业邮箱默认不让第三方软件登录，要请管理员在「安全 → 账号安全 → 访问策略」里放开。",
  },
  {
    id: "sina",
    name: "新浪邮箱（sina.com）",
    host: "imap.sina.com",
    port: 993,
    domains: ["sina.com"],
    steps: SINA_STEPS,
    url: "https://mail.sina.com.cn/",
    urlLabel: "打开新浪邮箱",
    official: SINA_HELP,
    supported: true,
    note: SINA_NOTE,
  },
  {
    id: "sina-cn",
    name: "新浪邮箱（sina.cn）",
    host: "imap.sina.cn",
    port: 993,
    domains: ["sina.cn"],
    steps: SINA_STEPS,
    url: "https://mail.sina.com.cn/",
    urlLabel: "打开新浪邮箱",
    official: SINA_HELP,
    supported: true,
    note: SINA_NOTE,
  },
  {
    id: "sina-vip",
    name: "新浪 VIP 邮箱（vip.sina.com）",
    host: "imap.vip.sina.com",
    port: 993,
    domains: ["vip.sina.com"],
    steps: SINA_STEPS,
    url: "https://mail.sina.com.cn/",
    urlLabel: "打开新浪邮箱",
    official: SINA_HELP,
    supported: true,
    note: SINA_NOTE,
  },
  {
    id: "sina-vip-cn",
    name: "新浪 VIP 邮箱（vip.sina.cn）",
    host: "imap.vip.sina.cn",
    port: 993,
    domains: ["vip.sina.cn"],
    steps: SINA_STEPS,
    url: "https://mail.sina.com.cn/",
    urlLabel: "打开新浪邮箱",
    official: SINA_HELP,
    supported: true,
    note: SINA_NOTE,
  },
  {
    id: "sohu",
    name: "搜狐邮箱",
    host: "imap.sohu.com",
    port: 993,
    domains: ["sohu.com"],
    steps: [
      "登录搜狐邮箱网页版，进入右上角「设置 → 通用设置 → 邮件服务」；",
      "生成「独立密码」，这就是授权码；",
      PASTE,
    ],
    url: "https://mail.sohu.com/",
    urlLabel: "打开搜狐邮箱",
    official: "https://se.mail.sohu.com/help/smtp-imap/q2",
    supported: true,
  },
  {
    id: "139",
    name: "中国移动 139 邮箱",
    host: "imap.139.com",
    port: 993,
    domains: ["139.com"],
    steps: [
      "登录 139 邮箱网页版，进入「设置 → 账号与安全 → 邮箱协议设置」；",
      "「服务开关」选 POP3/IMAP，点「保存」，用短信验证码确认；",
      "点「获取授权码」，再用短信验证一次；",
      PASTE,
    ],
    url: "https://mail.10086.cn/",
    urlLabel: "打开 139 邮箱",
    official: "https://help.mail.10086.cn/statichtml/1/Content/858.html",
    supported: true,
    note: "授权码 90 天后过期，到期要重新获取。",
  },
  {
    id: "189",
    name: "中国电信 189 邮箱",
    host: "imap.189.cn",
    port: 993,
    domains: ["189.cn"],
    steps: [
      "登录 189 邮箱网页版，在「设置」里确认已开启 IMAP/POP3/SMTP 服务；",
      "进入「设置 → 安全」，点「生成客户端专用密码」；",
      "用绑定的手机扫码验证（手机要先关掉 WiFi），密码只显示一次；",
      PASTE,
    ],
    url: "https://mail.189.cn/",
    urlLabel: "打开 189 邮箱",
    official: "https://help.189.cn/client/client.html",
    supported: true,
  },
  {
    id: "gmail",
    name: "Gmail",
    host: "imap.gmail.com",
    port: 993,
    domains: ["gmail.com", "googlemail.com"],
    steps: [
      "Google 账号要先开启「两步验证」；",
      "打开 Google 账号的「应用专用密码」页面，新建一个（名字随便写，比如「物流看板」）；",
      "页面会显示 16 位密码，这就是授权码；",
      PASTE,
    ],
    url: "https://myaccount.google.com/apppasswords",
    urlLabel: "打开应用专用密码",
    webmail: "https://mail.google.com/",
    official: "https://developers.google.com/workspace/gmail/imap/imap-smtp",
    supported: true,
    note: "改了 Google 密码，应用专用密码会失效，要重新生成。",
  },
  {
    id: "outlook",
    name: "Outlook / Hotmail",
    host: "outlook.office365.com",
    port: 993,
    domains: ["outlook.com", "hotmail.com", "live.com", "msn.com"],
    steps: [
      "先在这里接好另一个邮箱（比如 QQ 或 Gmail）；",
      "登录 Outlook 网页版，进入「设置 → 邮件 → 规则」，点「添加规则」，名字随便写；",
      "条件选「应用于所有邮件」，操作选「重定向到」，填刚才接好的邮箱，保存；",
      "以后 Outlook 收到的邮件会自动转过来，看板从那个邮箱读。",
    ],
    url: "https://outlook.live.com/mail/",
    urlLabel: "打开 Outlook",
    official: "https://support.microsoft.com/en-us/outlook/settings-for-imap4-access-to-microsoft-personal-email-accounts",
    supported: false,
    note: "微软的 IMAP 现在只接受 OAuth2 登录，密码和应用密码都用不了，看板还不支持 OAuth2，所以不能直接接。可以让 Outlook 把邮件自动转到已接的邮箱。要选「重定向」，不要选「转发」：重定向会保留原来的发件人。",
  },
  {
    id: "icloud",
    name: "iCloud 邮箱",
    host: "imap.mail.me.com",
    port: 993,
    domains: ["icloud.com", "me.com", "mac.com"],
    steps: [
      "Apple 账户要先开启「双重认证」；",
      "登录 Apple 账户网页，进入「登录和安全 → App 专用密码」；",
      "点「生成 App 专用密码」，名字随便写；",
      PASTE,
    ],
    url: "https://account.apple.com/",
    urlLabel: "打开 Apple 账户",
    webmail: "https://www.icloud.com/mail",
    official: "https://support.apple.com/zh-cn/102525",
    supported: true,
    note: "改了 Apple 账户密码，App 专用密码会全部失效，要重新生成。",
  },
  {
    id: "yahoo",
    name: "Yahoo 邮箱",
    host: "imap.mail.yahoo.com",
    port: 993,
    domains: ["yahoo.com", "myyahoo.com", "yahoo.co.uk", "yahoo.fr"],
    steps: [
      "打开 Yahoo 的「Account Security」页面并登录；",
      "在「External connections」下点「Create app password」；",
      "名字随便写，页面会显示应用密码；",
      PASTE,
    ],
    url: "https://login.yahoo.com/account/security",
    urlLabel: "打开 Yahoo 账号安全",
    webmail: "https://mail.yahoo.com/",
    official: "https://help.yahoo.com/kb/SLN4075.html",
    supported: true,
    note: "有些账号没有「Create app password」，那就接不了。日本雅虎（yahoo.co.jp）是另一家，请选「Yahoo! JAPAN」。",
  },
  {
    id: "yahoo-jp",
    name: "Yahoo! JAPAN 邮箱",
    host: "imap.mail.yahoo.co.jp",
    port: 993,
    domains: ["yahoo.co.jp", "ymail.ne.jp"],
    steps: [
      "先改一次 Yahoo! JAPAN ID 的密码（2026 年 10 月起必须）；",
      "在「IMAP/POP/SMTPアクセス」里选「許可する」，IMAP 选「利用する」；",
      "看板不在日本时，把「海外からのアクセス制限」改成「無効」；",
      "把新密码填到「邮箱授权码」，点「测试连接」。",
    ],
    url: "https://mail.yahoo.co.jp/?action=options&page=moption-mailer",
    urlLabel: "打开访问设置",
    webmail: "https://mail.yahoo.co.jp/",
    official: "https://support.yahoo-net.jp/PccMail/s/article/H000007321",
    supported: true,
    note: "这家用的是账号密码本身，没有授权码。开通时会一起订阅雅虎的推广邮件。关掉海外限制会让账号更容易被盗，请用不和别处重复的密码。",
  },
  {
    id: "gmx",
    name: "GMX 邮箱（德国）",
    host: "imap.gmx.net",
    port: 993,
    domains: ["gmx.net", "gmx.de"],
    steps: germanSteps("GMX"),
    url: "https://www.gmx.net/",
    urlLabel: "打开 GMX",
    official: "https://hilfe.gmx.net/pop-imap/imap/imap-serverdaten.html",
    supported: true,
    note: GERMAN_NOTE,
  },
  {
    id: "gmx-com",
    name: "GMX 邮箱（gmx.com）",
    host: "imap.gmx.com",
    port: 993,
    domains: ["gmx.com"],
    steps: [
      "登录 GMX，进入「Email → Settings → POP3 & IMAP」，勾选「Enable access to this account via POP3 and IMAP」并保存；",
      "点右上角头像 →「Security Options → Manage application-specific passwords」；",
      "新建一个，名字随便写，密码只显示一次；",
      PASTE,
    ],
    url: "https://www.gmx.com/",
    urlLabel: "打开 GMX",
    official: "https://support.gmx.com/pop-imap/imap/outlook.html",
    supported: true,
    note: "在德国 GMX 注册的 gmx.com 地址，请选「GMX 邮箱（德国）」。长时间不用，IMAP 会自动关掉。",
  },
  {
    id: "webde",
    name: "WEB.DE 邮箱",
    host: "imap.web.de",
    port: 993,
    domains: ["web.de"],
    steps: germanSteps("WEB.DE"),
    url: "https://web.de/",
    urlLabel: "打开 WEB.DE",
    official: "https://hilfe.web.de/pop-imap/imap/imap-serverdaten.html",
    supported: true,
    note: GERMAN_NOTE,
  },
  {
    id: "zoho",
    name: "Zoho 个人邮箱",
    host: "imap.zoho.com",
    port: 993,
    domains: ["zoho.com", "zohomail.com"],
    steps: [
      "登录 Zoho Mail，进入「Settings → Mail Accounts」，点主邮箱，勾选「IMAP Access」；",
      "开了两步验证的，要生成「Application-specific Password」；没开就用登录密码；",
      "把密码粘贴到「邮箱授权码」，点「测试连接」。",
    ],
    url: "https://mail.zoho.com/",
    urlLabel: "打开 Zoho Mail",
    official: "https://www.zoho.com/mail/help/imap-access.html",
    supported: true,
    note: "新注册的免费版没有 IMAP。公司域名邮箱或别的地区的账号，服务器不一样：看「IMAP Access」那里显示的地址，用「其他邮箱」填。",
  },
  {
    id: "custom",
    name: "其他邮箱",
    host: "",
    port: 993,
    domains: [],
    steps: ["填写邮箱服务商提供的 IMAP 服务器地址和端口（一般是 993）。"],
    url: "",
    urlLabel: "",
    official: null,
    supported: true,
  },
];

/** 按邮箱地址的后缀找服务商；认不出返回 null（让用户自己选，或走「其他邮箱」）。 */
export function providerForAddress(address: string): MailProvider | null {
  const at = address.lastIndexOf("@");
  if (at < 1) return null;
  const domain = address.slice(at + 1).trim().toLowerCase();
  return MAIL_PROVIDERS.find((p) => p.domains.includes(domain)) ?? null;
}

/** 网页版收信的首页；自己填服务器的「其他邮箱」没有，返回 null。 */
export function webmailOf(p: MailProvider | null | undefined): string | null {
  return p?.webmail ?? (p?.url || null);
}
