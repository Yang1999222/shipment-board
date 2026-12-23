/**
 * 设置页「邮件接入」：在页面上填邮箱和授权码（授权码只写不读）。v3.4.0 起可以接好几个。
 * 服务商、服务器地址和拿授权码的步骤在 shared/domain/mailProviders.ts。
 */
import { boardFetch } from "./boardFetch.ts";

export type SavedMailbox = {
  id: string;
  /** 打码后的地址 */
  label: string;
  enabled: boolean;
  provider: string;
  user: string;
  host: string;
  port: number;
  hasAuthCode: boolean;
  /** 存过授权码但解不开（加密钥匙丢了 / 换了电脑）：要重新填 */
  unreadable: boolean;
  verifiedAt: string | null;
  savedAt: string;
};

export type MailSettingsView = {
  ok: true;
  mailboxes: SavedMailbox[];
  /** 最多接几个 */
  max: number;
  env: { configured: boolean; userMasked: string | null };
  source: "settings" | "env" | null;
  message?: string;
};

/** id：改哪一个；不给 = 新加 */
export type MailForm = { id?: string; provider: string; user: string; host: string; port: number | string; authCode?: string };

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

export async function setMailboxEnabled(id: string, enabled: boolean): Promise<MailSettingsView> {
  return json(
    await boardFetch("/api/settings/mail/enabled", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ id, enabled }),
    }),
  );
}

export async function clearMailAuth(id: string): Promise<MailSettingsView> {
  return json(await boardFetch(`/api/settings/mail/auth?id=${encodeURIComponent(id)}`, { method: "DELETE" }));
}

export async function removeMailbox(id: string): Promise<MailSettingsView> {
  return json(await boardFetch(`/api/settings/mail?id=${encodeURIComponent(id)}`, { method: "DELETE" }));
}
