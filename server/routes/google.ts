/**
 * Google 连接与日历同步（v2.7.0）。凭据、令牌只写不读。
 *
 *   GET  /api/google/status
 *   PUT  /api/google/client          {clientId, clientSecret} | {clear:true}
 *   POST /api/google/connect         → {url}（页面在新窗口打开）
 *   GET  /api/google/callback        Google 跳回来（不需要看板登录，靠一次性 state）
 *   POST /api/google/disconnect
 *   PUT  /api/google/calendar        {enabled?, direction?, kinds?}
 *   POST /api/google/calendar/sync   立即同步
 *   GET  /api/google/drive/search?q= 搜云端硬盘（v2.8.0，要 drive.metadata.readonly）
 */
import type { ServerResponse } from "node:http";
import { currentActor, currentIdentity } from "../identity.ts";
import type { Route } from "../http/router.ts";
import { readBody, send } from "../http/respond.ts";
import { checkRateLimit } from "../rateLimit.ts";
import { auditLogs } from "../db/schema.ts";
import type { AppDb } from "../db/client.ts";
import { GoogleError, disconnect, finishAuth, redirectUri, startAuth } from "../services/google/googleApi.ts";
import { ALL_KINDS, googleClient, readGoogleFile, updateGoogleFile } from "../services/google/googleStore.ts";
import { CALENDAR_NAME, calendarSyncRunning, runCalendarSync } from "../services/google/calendarSync.ts";
import { DRIVE_SCOPE, hasDriveAccess, searchDrive } from "../services/google/drive.ts";
import { GOOGLE_TASKS_SCOPE } from "../services/taskSync/googleTasks.ts";
import type { CalKind } from "../../src/lib/calendarItems.ts";

function adminOnly(res: ServerResponse): boolean {
  if (currentIdentity().role === "admin") return false;
  send(res, 403, { ok: false, code: "admin_only", message: "只有管理员能执行此操作" });
  return true;
}

export function googleStatus() {
  const f = readGoogleFile();
  const client = googleClient();
  return {
    configured: Boolean(client),
    clientSource: client?.source ?? null,
    redirectUri: redirectUri(),
    connected: Boolean(f.tokens),
    email: f.account?.email ?? null,
    expired: f.expired,
    calendar: f.calendar,
    calendarName: CALENDAR_NAME,
    calendarCreated: Boolean(f.calendarId),
    lastSyncAt: f.lastSyncAt,
    lastError: f.lastError,
    syncing: calendarSyncRunning(),
    /** v2.8.0：允许读云端硬盘文件名（关联文档时搜索） */
    driveAccess: hasDriveAccess(),
  };
}

async function audit(db: AppDb, action: string, summary: string, diff: unknown = null) {
  await db.insert(auditLogs).values({ actor: currentActor(), action, objectType: "google", objectId: null, summary, diff });
}

const CLEAN = /^[\x21-\x7e]{8,300}$/;

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

export function callbackPage(res: ServerResponse, status: number, title: string, body: string) {
  res.statusCode = status;
  res.setHeader("content-type", "text/html; charset=utf-8");
  res.setHeader("cache-control", "no-store");
  res.end(`<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width">
<title>${esc(title)}</title>
<body style="font:15px/1.6 system-ui,sans-serif;max-width:480px;margin:15vh auto;padding:0 20px;color:#181c1c">
<h1 style="font-size:20px">${esc(title)}</h1><p>${esc(body)}</p>
<p style="color:#6e7977">可以关掉这个页面，回到看板。</p></body></html>`);
}

export const googleRoutes: Route[] = [
  {
    method: "GET",
    pattern: "/api/google/status",
    handle: async ({ res }) => {
      send(res, 200, { ok: true, google: googleStatus() });
    },
  },
  {
    method: "PUT",
    pattern: "/api/google/client",
    handle: async ({ req, res, db }) => {
      if (adminOnly(res)) return;
      const body = (await readBody(req)) as Record<string, unknown>;
      if (googleClient()?.source === "env") {
        send(res, 409, { ok: false, code: "env_locked", message: "已经在 .env 里设定了 GOOGLE_CLIENT_ID，页面不能改" });
        return;
      }
      if (body.clear === true) {
        updateGoogleFile((f) => {
          f.client = null;
        });
        await audit(db, "google.client_clear", "清除 Google 应用凭据");
        send(res, 200, { ok: true, google: googleStatus() });
        return;
      }
      const clientId = typeof body.clientId === "string" ? body.clientId.trim() : "";
      const clientSecret = typeof body.clientSecret === "string" ? body.clientSecret.trim() : "";
      if (!CLEAN.test(clientId) || !clientId.endsWith(".apps.googleusercontent.com")) {
        send(res, 400, { ok: false, code: "invalid_client_id", message: "客户端 ID 不对：应以 .apps.googleusercontent.com 结尾" });
        return;
      }
      if (!CLEAN.test(clientSecret)) {
        send(res, 400, { ok: false, code: "invalid_client_secret", message: "客户端密钥不对：复制完整的一串，不要有空格" });
        return;
      }
      updateGoogleFile((f) => {
        // 换了应用，旧授权不能再用。
        if (f.client && f.client.clientId !== clientId) {
          f.tokens = null;
          f.account = null;
          f.expired = false;
        }
        f.client = { clientId, clientSecret };
      });
      await audit(db, "google.client_save", "保存 Google 应用凭据（内容不记录）");
      send(res, 200, { ok: true, google: googleStatus() });
    },
  },
  {
    method: "POST",
    pattern: "/api/google/connect",
    handle: async ({ req, res }) => {
      if (adminOnly(res)) return;
      const body = (await readBody(req).catch(() => ({}))) as Record<string, unknown>;
      const asked = Array.isArray(body?.scopes) ? body.scopes : [];
      const extra = [...(asked.includes("drive") ? [DRIVE_SCOPE] : []), ...(asked.includes("tasks") ? [GOOGLE_TASKS_SCOPE] : [])];
      const limited = checkRateLimit("google_connect");
      if (!limited.ok) {
        send(res, 429, { ok: false, message: "点得太快了，稍等一会儿再试" });
        return;
      }
      try {
        send(res, 200, { ok: true, ...startAuth(extra) });
      } catch (err) {
        send(res, 400, { ok: false, code: err instanceof GoogleError ? err.code : "error", message: (err as Error).message });
      }
    },
  },
  {
    method: "GET",
    pattern: "/api/google/callback",
    handle: async ({ res, url, db }) => {
      const error = url.searchParams.get("error");
      if (error) {
        callbackPage(res, 200, "没有连接 Google", error === "access_denied" ? "你在 Google 页面上取消了授权。" : `Google 返回：${error.slice(0, 120)}`);
        return;
      }
      const code = url.searchParams.get("code") || "";
      const state = url.searchParams.get("state") || "";
      if (!code || !state) {
        callbackPage(res, 400, "连接没有完成", "地址里缺少授权信息，请回看板重新点「连接 Google 账号」。");
        return;
      }
      try {
        const { email } = await finishAuth(code, state);
        await audit(db, "google.connect", `连接 Google 账号${email ? `：${email}` : ""}`);
        callbackPage(res, 200, "已连接 Google 账号", `${email || "账号"} 已连接，看板会开始把事项同步到 Google 日历的「${CALENDAR_NAME}」日历。`);
        void runCalendarSync(db).catch(() => undefined);
      } catch (err) {
        callbackPage(res, 400, "连接没有完成", (err as Error).message);
      }
    },
  },
  {
    method: "POST",
    pattern: "/api/google/disconnect",
    handle: async ({ res, db }) => {
      if (adminOnly(res)) return;
      const email = readGoogleFile().account?.email;
      await disconnect();
      await audit(db, "google.disconnect", `断开 Google 账号${email ? `：${email}` : ""}`);
      send(res, 200, { ok: true, google: googleStatus() });
    },
  },
  {
    method: "PUT",
    pattern: "/api/google/calendar",
    handle: async ({ req, res, db }) => {
      if (adminOnly(res)) return;
      const body = (await readBody(req)) as Record<string, unknown>;
      const patch: { enabled?: boolean; direction?: "push" | "two_way"; kinds?: CalKind[] } = {};
      if (body.enabled !== undefined) {
        if (typeof body.enabled !== "boolean") {
          send(res, 400, { ok: false, code: "invalid_field", field: "enabled", message: "enabled 要是 true / false" });
          return;
        }
        patch.enabled = body.enabled;
      }
      if (body.direction !== undefined) {
        if (body.direction !== "push" && body.direction !== "two_way") {
          send(res, 400, { ok: false, code: "invalid_field", field: "direction", message: "同步方向只能是 push 或 two_way" });
          return;
        }
        patch.direction = body.direction;
      }
      if (body.kinds !== undefined) {
        if (!Array.isArray(body.kinds) || body.kinds.some((k) => !ALL_KINDS.includes(k as CalKind))) {
          send(res, 400, { ok: false, code: "invalid_field", field: "kinds", message: "事项类型不认识" });
          return;
        }
        patch.kinds = ALL_KINDS.filter((k) => (body.kinds as string[]).includes(k));
      }
      const before = readGoogleFile().calendar;
      updateGoogleFile((f) => {
        f.calendar = { ...f.calendar, ...patch };
      });
      await audit(db, "google.calendar_settings", "修改 Google 日历同步设置", { before, after: { ...before, ...patch } });
      const status = googleStatus();
      if (status.connected && !status.expired && status.calendar.enabled) void runCalendarSync(db).catch(() => undefined);
      send(res, 200, { ok: true, google: status });
    },
  },
  {
    method: "GET",
    pattern: "/api/google/drive/search",
    handle: async ({ res, url }) => {
      const limited = checkRateLimit("google_drive", "search");
      if (!limited.ok) {
        send(res, 429, { ok: false, message: "搜得太快了，稍等一会儿" });
        return;
      }
      if (!hasDriveAccess()) {
        send(res, 403, { ok: false, code: "need_drive", message: "还没允许看板读取云端硬盘的文件名" });
        return;
      }
      try {
        const files = await searchDrive((url.searchParams.get("q") || "").slice(0, 100));
        send(res, 200, { ok: true, files });
      } catch (err) {
        send(res, 502, { ok: false, code: err instanceof GoogleError ? err.code : "error", message: (err as Error).message });
      }
    },
  },
  {
    method: "POST",
    pattern: "/api/google/calendar/sync",
    handle: async ({ res, db }) => {
      const limited = checkRateLimit("google_sync");
      if (!limited.ok) {
        send(res, 429, { ok: false, message: "同步得太频繁了，稍等一会儿再试" });
        return;
      }
      const result = await runCalendarSync(db);
      send(res, result.ok ? 200 : 502, { ...result, google: googleStatus() });
    },
  },
];
