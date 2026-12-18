/** v2.27.0 设置页「邮件接入」：在页面上填邮箱和授权码（授权码只写不读）。 */
import { boardFetch } from "./boardFetch.ts";

export type MailPreset = { id: string; name: string; host: string; port: number; help: string };

export type MailSettingsView = {
  ok: true;
  mailbox: {
    provider: string;
    user: string;
    host: string;
    port: number;
    hasAuthCode: boolean;
    /** 存过授权码但解不开（加密钥匙丢了 / 换了电脑）：要重新填 */
    unreadable: boolean;
    verifiedAt: string | null;
    savedAt: string;
  } | null;
  env: { configured: boolean; userMasked: string | null };
  source: "settings" | "env" | null;
  presets: MailPreset[];
  message?: string;
};

export type MailForm = { provider: string; user: string; host: string; port: number | string; authCode?: string };

export const mailSettingsKey = ["mail-settings"] as const;

async function json<T>(res: Response): Promise<T> {
  const data = (await res.json().catch(() => null)) as (T & { message?: string }) | null;
  if (!res.ok || !data) throw new Error(data?.message || `服务端返回 ${res.status}`);
  return data;
}

const body = (f: MailForm) => JSON.stringify({ ...f, port: Number(f.port) || 993, authCode: f.authCode?.trim() || undefined });

export async function fetchMailSettings(): Promise<MailSettingsView> {
  return json(await boardFetch("/api/settings/mail", { cache: "no-store" }));
}

/** 只登录试一下，不保存。连不上不算出错：返回 ok:false 和原因。 */
export async function testMailSettings(f: MailForm): Promise<{ ok: boolean; message: string }> {
  const res = await boardFetch("/api/settings/mail/test", { method: "POST", headers: { "content-type": "application/json" }, body: body(f) });
  const data = (await res.json().catch(() => null)) as { ok?: boolean; message?: string } | null;
  return { ok: Boolean(res.ok && data?.ok), message: data?.message || `服务端返回 ${res.status}` };
}

export async function saveMailSettings(f: MailForm): Promise<MailSettingsView> {
  return json(await boardFetch("/api/settings/mail", { method: "PUT", headers: { "content-type": "application/json" }, body: body(f) }));
}

export async function clearMailAuth(): Promise<MailSettingsView> {
  return json(await boardFetch("/api/settings/mail/auth", { method: "DELETE" }));
}

export async function removeMailSettings(): Promise<MailSettingsView> {
  return json(await boardFetch("/api/settings/mail", { method: "DELETE" }));
}

/** 「如何获取授权码」：每家邮箱的步骤、服务器、去哪里设置。 */
export const AUTH_GUIDES: {
  id: string;
  name: string;
  steps: string[];
  server: string;
  url: string;
  urlLabel: string;
}[] = [
  {
    id: "qq",
    name: "QQ 邮箱",
    steps: [
      "登录 QQ 邮箱网页版，进入「设置 → 账号与安全」；",
      "找到「POP3/IMAP/SMTP 服务」，开启「IMAP/SMTP 服务」；",
      "按提示用绑定的手机完成验证，页面会显示一串 16 位授权码；",
      "复制授权码，回到这里粘贴到「邮箱授权码」，点「测试连接」。",
    ],
    server: "imap.qq.com · 端口 993 · SSL",
    url: "https://mail.qq.com/",
    urlLabel: "打开 QQ 邮箱",
  },
  {
    id: "163",
    name: "163 邮箱",
    steps: [
      "登录 163 邮箱网页版，进入「设置 → POP3/SMTP/IMAP」；",
      "开启「IMAP/SMTP 服务」，按提示用手机完成验证；",
      "页面会显示授权码（只显示一次）；",
      "复制授权码，回到这里粘贴到「邮箱授权码」，点「测试连接」。",
    ],
    server: "imap.163.com · 端口 993 · SSL",
    url: "https://mail.163.com/",
    urlLabel: "打开 163 邮箱",
  },
  {
    id: "gmail",
    name: "Gmail",
    steps: [
      "Google 账号要先开启「两步验证」；",
      "打开 Google 账号的「应用专用密码」页面，新建一个（名字随便写，比如「物流看板」）；",
      "页面会显示 16 位密码，这就是授权码；",
      "复制它，回到这里粘贴到「邮箱授权码」，点「测试连接」。",
    ],
    server: "imap.gmail.com · 端口 993 · SSL",
    url: "https://myaccount.google.com/apppasswords",
    urlLabel: "打开应用专用密码",
  },
  {
    id: "outlook",
    name: "Outlook",
    steps: [
      "Microsoft 账号要先开启「两步验证」；",
      "在「安全 → 高级安全选项 → 应用密码」里新建一个应用密码；",
      "复制显示出来的密码，这就是授权码；",
      "回到这里粘贴到「邮箱授权码」，点「测试连接」。",
    ],
    server: "outlook.office365.com · 端口 993 · SSL",
    url: "https://account.live.com/proofs/AppPassword",
    urlLabel: "打开应用密码",
  },
];

/** 从服务商 id 找说明（126 用 163 的步骤）。 */
export function guideFor(provider: string) {
  const id = provider === "126" ? "163" : provider;
  return AUTH_GUIDES.find((g) => g.id === id) ?? AUTH_GUIDES[0]!;
}
