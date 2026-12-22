/**
 * v2.27.0 设置页「邮件接入」：在页面上填邮箱和授权码。
 *
 *   GET    /api/settings/mail        → 页面存的邮箱（授权码只说有没有，不回传）+ .env 状态 + 服务商列表
 *   POST   /api/settings/mail/test   {provider, user, host?, port?, authCode?} → 只登录试一下，不保存
 *   PUT    /api/settings/mail        {provider, user, host?, port?, authCode?, skipTest?} → 先登录试，成功才保存
 *   DELETE /api/settings/mail/auth   → 清掉授权码（邮箱地址留着）
 *   DELETE /api/settings/mail        → 删掉页面的邮箱设置（回到 .env）
 *
 * 授权码只写不读：加密存在本机（secretBox.ts），接口、日志、操作记录里都没有它。
 * authCode 不填 = 用已经存的那个。
 */
import { currentActor, currentIdentity } from "../identity.ts";
import type { Route } from "../http/router.ts";
import { readBody, send } from "../http/respond.ts";
import { checkRateLimit } from "../rateLimit.ts";
import { auditLogs } from "../db/schema.ts";
import type { AppDb } from "../db/client.ts";
import { MAIL_PRESETS, pageMailbox, saveMailbox } from "../services/appSettings.ts";
import { testMailLogin } from "../services/mailIngest/imapSync.ts";
import { setMailAuthPause } from "../services/mailIngest/liveState.ts";
import { maskMailUser } from "../services/mailIngest/config.ts";

function adminOnly(res: Parameters<Route["handle"]>[0]["res"]): boolean {
  if (currentIdentity().role === "admin") return false;
  send(res, 403, { ok: false, code: "admin_only", message: "只有管理员能执行此操作" });
  return true;
}

type Checked =
  | { ok: true; provider: string; user: string; host: string; port: number; authCode: string | undefined }
  | { ok: false; code: string; message: string };

const HOST_RE = /^(?=.{1,200}$)[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)*$/i;
const USER_RE = /^[^\s@]{1,100}@[^\s@]{1,100}\.[^\s@]{1,50}$/;

/** 检查页面填的内容；授权码不填时 authCode = undefined。 */
export function checkMailInput(body: Record<string, unknown>): Checked {
  const provider = String(body.provider ?? "").trim();
  const preset = MAIL_PRESETS.find((p) => p.id === provider);
  if (!preset) return { ok: false, code: "bad_provider", message: "请选择邮箱服务商" };
  const user = String(body.user ?? "").trim();
  if (!USER_RE.test(user)) return { ok: false, code: "bad_user", message: "邮箱地址看起来不对，例如 name@qq.com" };
  const host = preset.id === "custom" ? String(body.host ?? "").trim().toLowerCase() : preset.host;
  if (!HOST_RE.test(host)) return { ok: false, code: "bad_host", message: "IMAP 服务器地址看起来不对，例如 imap.example.com" };
  const portRaw = preset.id === "custom" ? Number(body.port ?? 993) : preset.port;
  if (!Number.isInteger(portRaw) || portRaw < 1 || portRaw > 65535) return { ok: false, code: "bad_port", message: "端口要是 1–65535 的数字，一般是 993" };
  const rawCode = body.authCode;
  let authCode: string | undefined;
  if (typeof rawCode === "string" && rawCode.trim()) {
    authCode = rawCode.replace(/\s+/g, "");
    if (authCode.length < 4 || authCode.length > 200) return { ok: false, code: "bad_auth", message: "授权码长度不对，请重新复制" };
  }
  return { ok: true, provider, user, host, port: portRaw, authCode };
}

/** 页面没填授权码时，用已经存的（邮箱地址、服务器和端口都未变才复用）。 */
function codeToUse(c: Extract<Checked, { ok: true }>): string | null {
  if (c.authCode) return c.authCode;
  const saved = pageMailbox();
  if (
    saved?.authCode &&
    saved.user.toLowerCase() === c.user.toLowerCase() &&
    saved.host.toLowerCase() === c.host.toLowerCase() &&
    saved.port === c.port
  ) {
    return saved.authCode;
  }
  return null;
}

export function mailSettingsView() {
  const page = pageMailbox();
  const env = (k: string) => String(process.env[k] || "").trim();
  const envUser = env("MAIL_USER");
  return {
    ok: true as const,
    mailbox: page
      ? {
          provider: page.provider,
          user: page.user,
          host: page.host,
          port: page.port,
          hasAuthCode: Boolean(page.auth),
          unreadable: page.unreadable,
          verifiedAt: page.verifiedAt,
          savedAt: page.savedAt,
        }
      : null,
    env: {
      configured: Boolean(env("MAIL_PROVIDER") && envUser && env("MAIL_AUTH_CODE")),
      userMasked: maskMailUser(envUser || null),
    },
    source: page ? ("settings" as const) : env("MAIL_AUTH_CODE") ? ("env" as const) : null,
    presets: MAIL_PRESETS.map(({ id, name, host, port, help }) => ({ id, name, host, port, help })),
  };
}

async function audit(db: AppDb, action: string, summary: string, diff: Record<string, unknown>) {
  try {
    await db.insert(auditLogs).values({ actor: currentActor(), action, objectType: "settings", objectId: null, summary, diff });
  } catch (err) {
    console.error("[api] mail settings audit failed", err);
  }
}

const limited = (res: Parameters<Route["handle"]>[0]["res"]) => {
  const r = checkRateLimit("mail_test");
  if (!r.ok) send(res, 429, { ok: false, code: "rate_limited", message: r.message });
  return !r.ok;
};

export const mailSettingsRoutes: Route[] = [
  {
    method: "GET",
    pattern: "/api/settings/mail",
    handle: async ({ res }) => {
      if (adminOnly(res)) return;
      send(res, 200, mailSettingsView());
    },
  },
  {
    method: "POST",
    pattern: "/api/settings/mail/test",
    handle: async ({ req, res }) => {
      if (adminOnly(res)) return;
      const c = checkMailInput(((await readBody(req)) || {}) as Record<string, unknown>);
      if (!c.ok) return send(res, 400, c);
      const code = codeToUse(c);
      if (!code) return send(res, 400, { ok: false, code: "no_auth", message: "请填授权码" });
      if (limited(res)) return;
      const r = await testMailLogin({ user: c.user, authCode: code, host: c.host, port: c.port });
      send(res, 200, { ok: r.ok, message: r.message, total: r.total ?? null, ms: r.ms });
    },
  },
  {
    method: "PUT",
    pattern: "/api/settings/mail",
    handle: async ({ req, res, db }) => {
      if (adminOnly(res)) return;
      const body = ((await readBody(req)) || {}) as Record<string, unknown>;
      const c = checkMailInput(body);
      if (!c.ok) return send(res, 400, c);
      const code = codeToUse(c);
      if (!code) return send(res, 400, { ok: false, code: "no_auth", message: "请填授权码" });
      let verifiedAt: string | null = null;
      if (body.skipTest !== true) {
        if (limited(res)) return;
        const r = await testMailLogin({ user: c.user, authCode: code, host: c.host, port: c.port });
        if (!r.ok) return send(res, 400, { ok: false, code: "login_failed", message: r.message });
        verifiedAt = new Date().toISOString();
      }
      const prev = pageMailbox();
      saveMailbox({ provider: c.provider, user: c.user, host: c.host, port: c.port, authCode: code === prev?.authCode ? undefined : code, verifiedAt });
      // 换了授权码：之前「需重新授权」暂停的自动拉取恢复
      setMailAuthPause(null);
      await audit(db, "settings.mail_save", `邮件接入：保存 ${maskMailUser(c.user)}${verifiedAt ? "（登录成功）" : "（没测试）"}`, {
        provider: c.provider,
        user: maskMailUser(c.user),
        host: c.host,
        port: c.port,
        authChanged: code !== prev?.authCode,
        verified: Boolean(verifiedAt),
      });
      send(res, 200, { ...mailSettingsView(), message: verifiedAt ? "已保存，登录成功。" : "已保存（没有测试连接）。" });
    },
  },
  {
    method: "DELETE",
    pattern: "/api/settings/mail/auth",
    handle: async ({ res, db }) => {
      if (adminOnly(res)) return;
      const prev = pageMailbox();
      if (!prev) return send(res, 404, { ok: false, code: "not_found", message: "页面上没有保存邮箱" });
      saveMailbox({ provider: prev.provider, user: prev.user, host: prev.host, port: prev.port, authCode: null, verifiedAt: null });
      await audit(db, "settings.mail_clear_auth", `邮件接入：清除 ${maskMailUser(prev.user)} 的授权码`, { user: maskMailUser(prev.user) });
      send(res, 200, { ...mailSettingsView(), message: "授权码已清除，自动读邮件会停下，直到重新填写。" });
    },
  },
  {
    method: "DELETE",
    pattern: "/api/settings/mail",
    handle: async ({ res, db }) => {
      if (adminOnly(res)) return;
      const prev = pageMailbox();
      if (!prev) return send(res, 404, { ok: false, code: "not_found", message: "页面上没有保存邮箱" });
      saveMailbox(null);
      await audit(db, "settings.mail_remove", `邮件接入：删除页面上的邮箱设置 ${maskMailUser(prev.user)}`, { user: maskMailUser(prev.user) });
      send(res, 200, { ...mailSettingsView(), message: "已删除页面上的邮箱设置。" });
    },
  },
];
