/**
 * 邮箱服务商名单：IMAP 地址、怎么拿授权码、官方依据。前后端共用。
 * 只收服务商自己的帮助页写明的设置，依据和核对日期见 docs/MAIL_PROVIDERS.md。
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
  /** 怎么拿到授权码 */
  steps: string[];
  /** 去哪里设置 */
  url: string;
  urlLabel: string;
  /** 官方说明页；null = 还没核对到 */
  official: string | null;
  /** false = 服务商不让用授权码登录，接不了 */
  supported: boolean;
  /** 要特别提醒的；接不了时写原因和别的办法 */
  note?: string;
};

export const MAIL_PROVIDERS: MailProvider[] = [
  {
    id: "qq",
    name: "QQ 邮箱",
    host: "imap.qq.com",
    port: 993,
    domains: ["qq.com"],
    steps: [
      "登录 QQ 邮箱网页版，进入「设置 → 账号与安全」；",
      "找到「POP3/IMAP/SMTP 服务」，开启「IMAP/SMTP 服务」；",
      "按提示用绑定的手机完成验证，页面会显示一串 16 位授权码；",
      "复制授权码，回到这里粘贴到「邮箱授权码」，点「测试连接」。",
    ],
    url: "https://mail.qq.com/",
    urlLabel: "打开 QQ 邮箱",
    official: null,
    supported: true,
  },
  {
    id: "163",
    name: "网易 163 邮箱",
    host: "imap.163.com",
    port: 993,
    domains: ["163.com"],
    steps: [
      "登录 163 邮箱网页版，进入「设置 → POP3/SMTP/IMAP」；",
      "开启「IMAP/SMTP 服务」，按提示用手机完成验证；",
      "页面会显示授权码（只显示一次）；",
      "复制授权码，回到这里粘贴到「邮箱授权码」，点「测试连接」。",
    ],
    url: "https://mail.163.com/",
    urlLabel: "打开 163 邮箱",
    official: null,
    supported: true,
  },
  {
    id: "126",
    name: "网易 126 邮箱",
    host: "imap.126.com",
    port: 993,
    domains: ["126.com"],
    steps: [
      "登录 126 邮箱网页版，进入「设置 → POP3/SMTP/IMAP」；",
      "开启「IMAP/SMTP 服务」，按提示用手机完成验证；",
      "页面会显示授权码（只显示一次）；",
      "复制授权码，回到这里粘贴到「邮箱授权码」，点「测试连接」。",
    ],
    url: "https://mail.126.com/",
    urlLabel: "打开 126 邮箱",
    official: null,
    supported: true,
  },
  {
    id: "gmail",
    name: "Gmail",
    host: "imap.gmail.com",
    port: 993,
    domains: ["gmail.com"],
    steps: [
      "Google 账号要先开启「两步验证」；",
      "打开 Google 账号的「应用专用密码」页面，新建一个（名字随便写，比如「物流看板」）；",
      "页面会显示 16 位密码，这就是授权码；",
      "复制它，回到这里粘贴到「邮箱授权码」，点「测试连接」。",
    ],
    url: "https://myaccount.google.com/apppasswords",
    urlLabel: "打开应用专用密码",
    official: null,
    supported: true,
  },
  {
    id: "outlook",
    name: "Outlook / Hotmail",
    host: "outlook.office365.com",
    port: 993,
    domains: ["outlook.com", "hotmail.com", "live.com", "msn.com"],
    steps: [
      "Microsoft 账号要先开启「两步验证」；",
      "在「安全 → 高级安全选项 → 应用密码」里新建一个应用密码；",
      "复制显示出来的密码，这就是授权码；",
      "回到这里粘贴到「邮箱授权码」，点「测试连接」。",
    ],
    url: "https://account.live.com/proofs/AppPassword",
    urlLabel: "打开应用密码",
    official: null,
    supported: true,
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
