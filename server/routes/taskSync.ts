/**
 * 待办对接（飞书、Notion、Google Tasks）。密钥、令牌只写不读。
 *
 *   GET  /api/task-sync/status
 *   PUT  /api/task-sync/feishu/app        {appId, appSecret}
 *   POST /api/task-sync/feishu/connect    → {url}（页面在新窗口打开）
 *   GET  /api/task-sync/feishu/callback   飞书跳回来（不需要看板登录，靠一次性 state）
 *   PUT  /api/task-sync/notion            {token?, database}
 *   PUT  /api/task-sync/<哪家>/enabled    {enabled}
 *   POST /api/task-sync/<哪家>/sync       立即同步
 *   POST /api/task-sync/<哪家>/disconnect {removeTasks?}：清掉授权；要的话把拉来的待办也移走
 */
import type { ServerResponse } from "node:http";
import { isTaskProvider, TASK_PROVIDER_LABEL, type TaskSyncStatus } from "../../shared/contracts/taskSync.ts";
import type { AppDb } from "../db/client.ts";
import { auditLogs } from "../db/schema.ts";
import { readBody, send } from "../http/respond.ts";
import type { Route } from "../http/router.ts";
import { currentActor } from "../identity.ts";
import { checkRateLimit } from "../rateLimit.ts";
import { feishuRedirectUri, finishFeishuAuth, startFeishuAuth } from "../services/taskSync/feishu.ts";
import { inspectNotion, notionDatabaseIdFrom } from "../services/taskSync/notion.ts";
import { readTaskSync, updateTaskSync } from "../services/taskSync/store.ts";
import { providerStatuses, removePulledTasks, syncTasks } from "../services/taskSync/sync.ts";
import { TaskSyncError } from "../services/taskSync/types.ts";
import { callbackPage } from "./google.ts";

const KEY = /^[\x21-\x7e]{8,1000}$/;

async function status(db: AppDb): Promise<TaskSyncStatus> {
  return { providers: await providerStatuses(db), feishuRedirectUri: feishuRedirectUri() };
}
const sendStatus = async (res: ServerResponse, db: AppDb, extra: object = {}) => send(res, 200, { ok: true, ...extra, status: await status(db) });
const bad = (res: ServerResponse, message: string, code = 400) => send(res, code, { ok: false, message });
const audit = (db: AppDb, action: string, summary: string) => db.insert(auditLogs).values({ actor: currentActor(), action, objectType: "task_sync", summary });

function limited(res: ServerResponse, kind: string): boolean {
  const r = checkRateLimit(kind);
  if (!r.ok) bad(res, `点得太快了，${r.retryAfterSec} 秒后再试`, 429);
  return !r.ok;
}

/** 出错只把写给人看的那句送出去。 */
async function guarded(res: ServerResponse, fn: () => Promise<void>) {
  try {
    await fn();
  } catch (err) {
    if (!(err instanceof TaskSyncError)) throw err;
    bad(res, err.message);
  }
}

const str = (v: unknown) => (typeof v === "string" ? v.trim() : "");
const bodyOf = async (req: Parameters<typeof readBody>[0]) => ((await readBody(req)) || {}) as Record<string, unknown>;

export const taskSyncRoutes: Route[] = [
  {
    method: "GET",
    pattern: "/api/task-sync/status",
    role: "admin",
    handle: ({ res, db }) => sendStatus(res, db),
  },
  {
    method: "PUT",
    pattern: "/api/task-sync/feishu/app",
    role: "admin",
    handle: async ({ req, res, db }) => {
      const body = await bodyOf(req);
      const id = str(body.appId);
      const secret = str(body.appSecret);
      if (!/^cli_[0-9a-zA-Z]{8,60}$/.test(id)) return bad(res, "App ID 不对：以 cli_ 开头，在应用的「凭证与基础信息」里");
      if (!KEY.test(secret)) return bad(res, "App Secret 不对：复制完整的一串，不要有空格");
      updateTaskSync((f) => {
        // 换了应用，旧授权不能再用
        if (f.feishu.app?.id !== id) Object.assign(f.feishu, { tokens: null, expired: false });
        Object.assign(f.feishu, { app: { id, secret }, lastError: null });
      });
      await audit(db, "task_sync.feishu_app", "保存飞书应用凭据（内容不记录）");
      await sendStatus(res, db);
    },
  },
  {
    method: "POST",
    pattern: "/api/task-sync/feishu/connect",
    role: "admin",
    handle: ({ res }) =>
      guarded(res, async () => {
        if (!limited(res, "task_sync_connect")) send(res, 200, { ok: true, ...startFeishuAuth() });
      }),
  },
  {
    method: "GET",
    pattern: "/api/task-sync/feishu/callback",
    handle: async ({ res, url, db }) => {
      const code = url.searchParams.get("code") || "";
      const state = url.searchParams.get("state") || "";
      if (url.searchParams.get("error")) return callbackPage(res, 200, "没有连接飞书", "你在飞书页面上取消了授权。");
      if (!code || !state) return callbackPage(res, 400, "连接没有完成", "地址里缺少授权信息，请回看板重新点「连接飞书」。");
      try {
        await finishFeishuAuth(code, state);
      } catch (err) {
        return callbackPage(res, 400, "连接没有完成", err instanceof TaskSyncError ? err.message : "看板这边出错了，详情在日志里。");
      }
      await audit(db, "task_sync.connect", "连接飞书待办");
      callbackPage(res, 200, "已连接飞书", "看板正在拉取你负责的任务，之后每 10 分钟同步一次。");
      void syncTasks(db, "feishu");
    },
  },
  {
    method: "PUT",
    pattern: "/api/task-sync/notion",
    role: "admin",
    handle: ({ req, res, db }) =>
      guarded(res, async () => {
        const body = await bodyOf(req);
        const typed = str(body.token);
        const token = typed || readTaskSync().notion.token;
        const databaseId = notionDatabaseIdFrom(str(body.database));
        if (!token || !KEY.test(token)) return bad(res, "先填 Notion 集成的令牌（ntn_ 或 secret_ 开头）");
        if (!databaseId) return bad(res, "数据库链接不对：在 Notion 里打开那个数据库，复制浏览器地址栏的链接");
        if (limited(res, "task_sync_connect")) return;
        // 真去读一次，读不到就不存
        const { name, fields } = await inspectNotion(token, databaseId);
        updateTaskSync((f) => Object.assign(f.notion, { token, databaseId, databaseName: name, enabled: true, lastError: null }));
        await audit(db, "task_sync.connect", `连接 Notion 待办：${name}（令牌不记录）`);
        void syncTasks(db, "notion");
        await sendStatus(res, db, { fields: { done: fields.done.name, due: fields.due } });
      }),
  },
  {
    method: "PUT",
    pattern: /^\/api\/task-sync\/([^/]+)\/enabled$/,
    role: "admin",
    handle: async ({ req, res, db, match }) => {
      const provider = match[1];
      if (!isTaskProvider(provider)) return bad(res, "没有这一家", 404);
      const { enabled } = await bodyOf(req);
      if (typeof enabled !== "boolean") return bad(res, "enabled 要是 true / false");
      updateTaskSync((f) => {
        f[provider].enabled = enabled;
      });
      await audit(db, "task_sync.enabled", `${enabled ? "打开" : "暂停"}${TASK_PROVIDER_LABEL[provider]}待办同步`);
      await sendStatus(res, db);
    },
  },
  {
    method: "POST",
    pattern: /^\/api\/task-sync\/([^/]+)\/sync$/,
    role: "admin",
    handle: async ({ res, db, match }) => {
      const provider = match[1];
      if (!isTaskProvider(provider)) return bad(res, "没有这一家", 404);
      if (limited(res, "task_sync")) return;
      const result = await syncTasks(db, provider);
      send(res, 200, { ...result, status: await status(db) });
    },
  },
  {
    method: "POST",
    pattern: /^\/api\/task-sync\/([^/]+)\/disconnect$/,
    role: "admin",
    handle: async ({ req, res, db, match }) => {
      const provider = match[1];
      if (!isTaskProvider(provider)) return bad(res, "没有这一家", 404);
      const { removeTasks } = await bodyOf(req);
      updateTaskSync((f) => {
        if (provider === "feishu") Object.assign(f.feishu, { tokens: null, expired: false });
        else if (provider === "notion") Object.assign(f.notion, { token: null, databaseId: null, databaseName: null });
        else f.google_tasks.enabled = false;
        Object.assign(f[provider], { lastSyncAt: null, lastError: null });
      });
      const removed = removeTasks === true ? await removePulledTasks(db, provider) : 0;
      await audit(db, "task_sync.disconnect", `断开${TASK_PROVIDER_LABEL[provider]}待办${removeTasks === true ? `，移走拉来的 ${removed} 条` : "，拉来的待办留着"}`);
      await sendStatus(res, db, { removed });
    },
  },
];
