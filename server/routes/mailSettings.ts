/**
 * 设置页「邮件接入」：在页面上填邮箱和授权码。v3.4.0 起可以接好几个（最多 MAILBOX_MAX 个）。
 *
 *   GET    /api/settings/mail          → 存的邮箱（授权码只说有没有，不回传）+ .env 状态 + 服务商目录
 *   POST   /api/settings/mail/test     {provider, user, host?, port?, authCode?} → 只登录试一下，不保存
 *   PUT    /api/settings/mail          {id?, provider, user, host?, port?, authCode?, skipTest?}
 *                                      → 先登录试，成功才保存。有 id 改那一个；没有就新加（地址已经在的改原来那个）
 *   PUT    /api/settings/mail/enabled  {id, enabled} → 停用 / 启用一个
 *   DELETE /api/settings/mail/auth?id= → 清掉一个的授权码（邮箱地址留着）
 *   DELETE /api/settings/mail?id=      → 删掉一个；删光了回到 .env
 *
 * 后两个不给 id = 第一个（v3.3.0 及更早的页面这样调用）。
 * 授权码只写不读：加密存在本机（secretBox.ts），接口、日志、操作记录里都没有它。
 * authCode 不填 = 用已经存的那个。
 */
import { currentActor, currentIdentity } from "../identity.ts";
import type { Route } from "../http/router.ts";
import { readBody, send } from "../http/respond.ts";
import { checkRateLimit } from "../rateLimit.ts";
import { auditLogs } from "../db/schema.ts";
import type { AppDb } from "../db/client.ts";
import { MAILBOX_MAX, pageMailboxes, removeMailbox, saveMailbox, setMailboxEnabled } from "../services/appSettings.ts";
import { MAIL_PROVIDERS } from "../../shared/mailProviders.ts";
import { mailProvider } from "../../shared/domain/mailSources.ts";
import { testMailLogin } from "../services/mailIngest/imapSync.ts";
import { setMailAuthPause } from "../services/mailIngest/liveState.ts";
import { mailAccountLabels, maskMailUser } from "../services/mailIngest/config.ts";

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
  const preset = mailProvider(provider);
  if (!preset) return { ok: false, code: "bad_provider", message: "请选择邮箱服务商" };
  const user = String(body.user ?? "").trim();
  if (!USER_RE.test(user)) return { ok: false, code: "bad_user", message: "邮箱地址看起来不对，例如 name@qq.com" };
  // 接不了的只拦新加的；以前存过的照常能测试、换授权码
  if (!preset.supported && !pageMailboxes().some((m) => m.provider === provider && m.user.toLowerCase() === user.toLowerCase())) {
    return { ok: false, code: "provider_unsupported", message: preset.note || `${preset.name}现在接不了` };
  }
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

type Saved = ReturnType<typeof pageMailboxes>[number];

const sameServer = (m: Saved, c: { user: string; host: string; port: number }) =>
  m.user.toLowerCase() === c.user.toLowerCase() && m.host.toLowerCase() === c.host.toLowerCase() && m.port === c.port;

/** 页面没填授权码时，用已经存的（邮箱地址、服务器和端口都未变才复用）。 */
function codeToUse(c: Extract<Checked, { ok: true }>): string | null {
  if (c.authCode) return c.authCode;
  return pageMailboxes().find((m) => m.authCode && sameServer(m, c))?.authCode ?? null;
}

function publicMailbox(m: Saved, label: string) {
  return {
    id: m.id,
    label,
    enabled: m.enabled,
    provider: m.provider,
    user: m.user,
    host: m.host,
    port: m.port,
    hasAuthCode: Boolean(m.auth),
    unreadable: m.unreadable,
    verifiedAt: m.verifiedAt,
    savedAt: m.savedAt,
  };
}

export function mailSettingsView() {
  const page = pageMailboxes();
  const labels = mailAccountLabels(page);
  const mailboxes = page.map((m) => publicMailbox(m, labels.get(m.id)!));
  const env = (k: string) => String(process.env[k] || "").trim();
  const envUser = env("MAIL_USER");
  return {
    ok: true as const,
    mailboxes,
    /** 第一个；v3.3.0 及更早的页面只认它 */
    mailbox: mailboxes[0] ?? null,
    max: MAILBOX_MAX,
    env: {
      configured: Boolean(env("MAIL_PROVIDER") && envUser && env("MAIL_AUTH_CODE")),
      userMasked: maskMailUser(envUser || null),
    },
    source: page.length ? ("settings" as const) : env("MAIL_AUTH_CODE") ? ("env" as const) : null,
    presets: MAIL_PROVIDERS.map(({ id, name, host, port, steps }) => ({ id, name, host, port, help: steps.join("") })),
  };
}

/** 要改哪一个：?id= 或正文里的 id；没给就是第一个。 */
function pickSaved(id: unknown): Saved | undefined {
  const all = pageMailboxes();
  return typeof id === "string" && id ? all.find((m) => m.id === id) : all[0];
}

const NOT_FOUND = { ok: false, code: "not_found", message: "页面上没有保存这个邮箱，可能已经删掉了" };

async function audit(db: AppDb, action: string, summary: string, diff: Record<string, unknown>) {
  try {
    await db.insert(auditLogs).values({ actor: currentActor(), action, objectType: "settings", objectId: null, summary, diff });
  } catch (err) {
    console.error("[api] mail settings audit failed", err);
  }
}

/** 存到哪一个（没有就是新加），以及不能存的原因。没说改哪个时，地址已经在列表里就是改那一个。 */
function findSlot(user: string, wantId: string | null) {
  const all = pageMailboxes();
  const same = (m: Saved) => m.user.toLowerCase() === user.toLowerCase();
  const prev = wantId ? all.find((m) => m.id === wantId) : all.find(same);
  const no = (status: number, code: string, message: string) => ({ prev, refuse: { status, body: { ok: false, code, message } } });
  if (all.some((m) => m.id !== prev?.id && same(m))) return no(409, "duplicate", "这个邮箱已经在列表里了，直接改那一个就行");
  if (!prev && all.length >= MAILBOX_MAX) return no(400, "too_many", `最多接 ${MAILBOX_MAX} 个邮箱，先删掉不用的`);
  return { prev, refuse: null };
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
      const wantId = typeof body.id === "string" && body.id ? body.id : null;
      const before = findSlot(c.user, wantId);
      if (wantId && !before.prev) return send(res, 404, NOT_FOUND);
      if (before.refuse) return send(res, before.refuse.status, before.refuse.body);
      const code = codeToUse(c);
      if (!code) return send(res, 400, { ok: false, code: "no_auth", message: "请填授权码" });
      let verifiedAt: string | null = null;
      if (body.skipTest !== true) {
        if (limited(res)) return;
        const r = await testMailLogin({ user: c.user, authCode: code, host: c.host, port: c.port });
        if (!r.ok) return send(res, 400, { ok: false, code: "login_failed", message: r.message });
        verifiedAt = new Date().toISOString();
      }
      // 登录要几秒，这期间别的页面可能加了、改了、删了：再查一遍。原来那个被删掉了就当新加的
      const { prev, refuse } = findSlot(c.user, wantId);
      if (refuse) return send(res, refuse.status, refuse.body);
      const id = saveMailbox({
        id: prev?.id,
        provider: c.provider,
        user: c.user,
        host: c.host,
        port: c.port,
        // 总是写刚用来登录的那个：别的页面这时可能已经换了服务器和授权码，不能混着存
        authCode: code,
        verifiedAt,
      });
      // 换了授权码：之前「需重新授权」暂停的自动拉取恢复
      setMailAuthPause(id, null);
      await audit(db, "settings.mail_save", `邮件接入：${prev ? "保存" : "添加"} ${maskMailUser(c.user)}${verifiedAt ? "（登录成功）" : "（没测试）"}`, {
        provider: c.provider,
        user: maskMailUser(c.user),
        host: c.host,
        port: c.port,
        added: !prev,
        authChanged: code !== prev?.authCode,
        verified: Boolean(verifiedAt),
      });
      send(res, 200, { ...mailSettingsView(), savedId: id, message: verifiedAt ? "已保存，登录成功。" : "已保存（没有测试连接）。" });
    },
  },
  {
    method: "PUT",
    pattern: "/api/settings/mail/enabled",
    handle: async ({ req, res, db }) => {
      if (adminOnly(res)) return;
      const body = ((await readBody(req)) || {}) as Record<string, unknown>;
      if (typeof body.id !== "string" || typeof body.enabled !== "boolean") {
        return send(res, 400, { ok: false, code: "bad_request", message: "没说要停用还是启用哪个邮箱" });
      }
      const prev = pickSaved(body.id);
      if (!prev) return send(res, 404, NOT_FOUND);
      setMailboxEnabled(prev.id, body.enabled);
      // 重新启用：再试一次登录
      if (body.enabled) setMailAuthPause(prev.id, null);
      const who = maskMailUser(prev.user);
      await audit(db, "settings.mail_enabled", `邮件接入：${body.enabled ? "启用" : "停用"} ${who}`, { user: who, enabled: body.enabled });
      send(res, 200, {
        ...mailSettingsView(),
        message: body.enabled ? "已启用，下次拉取会接着上次读到的地方。" : "已停用，不再读这个邮箱。设置和授权码都留着。",
      });
    },
  },
  {
    method: "DELETE",
    pattern: "/api/settings/mail/auth",
    handle: async ({ res, db, url }) => {
      if (adminOnly(res)) return;
      const prev = pickSaved(url.searchParams.get("id"));
      if (!prev) return send(res, 404, NOT_FOUND);
      saveMailbox({ id: prev.id, provider: prev.provider, user: prev.user, host: prev.host, port: prev.port, authCode: null, verifiedAt: null });
      setMailAuthPause(prev.id, null);
      const who = maskMailUser(prev.user);
      await audit(db, "settings.mail_clear_auth", `邮件接入：清除 ${who} 的授权码`, { user: who });
      send(res, 200, { ...mailSettingsView(), message: "授权码已清除，这个邮箱不再自动读，直到重新填写。" });
    },
  },
  {
    method: "DELETE",
    pattern: "/api/settings/mail",
    handle: async ({ res, db, url }) => {
      if (adminOnly(res)) return;
      const prev = pickSaved(url.searchParams.get("id"));
      if (!prev) return send(res, 404, NOT_FOUND);
      removeMailbox(prev.id);
      setMailAuthPause(prev.id, null);
      const who = maskMailUser(prev.user);
      await audit(db, "settings.mail_remove", `邮件接入：删除 ${who}`, { user: who });
      send(res, 200, { ...mailSettingsView(), message: `已删除 ${who}。已经读进来的邮件和订单不受影响。` });
    },
  },
];
