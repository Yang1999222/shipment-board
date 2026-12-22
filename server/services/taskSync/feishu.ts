/**
 * 飞书待办（任务 v2）：以用户身份读「我负责的」任务，改完成和截止。
 *
 * - 授权：企业自建应用 + 本机回调，一次性 state（10 分钟）。飞书的说明里 PKCE 和新的 v3 令牌接口
 *   怎么配合写得不一致，这里有应用密钥，不用 PKCE。
 * - refresh token 只能用一次：换到新的马上存；用过、过期、被撤销就标「要重新连接」。
 * - 只有日期的截止，飞书存成那天 UTC 零点。
 */
import { randomBytes } from "node:crypto";
import { requestJson } from "./http.ts";
import { readTaskSync, updateTaskSync } from "./store.ts";
import { cleanTitle, httpsUrl, isDay, TaskSyncError, type RemoteDue, type RemoteTask, type TaskConnector } from "./types.ts";

const NAME = "飞书";
const SCOPE = "task:task:write offline_access";
const authUrl = () => process.env.FEISHU_AUTH_URL || "https://accounts.feishu.cn/open-apis/authen/v1/authorize";
const tokenUrl = () => process.env.FEISHU_TOKEN_URL || "https://accounts.feishu.cn/oauth/v3/token";
const apiBase = () => (process.env.FEISHU_API_BASE || "https://open.feishu.cn").replace(/\/+$/, "");

export function feishuRedirectUri() {
  return `http://127.0.0.1:${Number(process.env.API_PORT || 43125)}/api/task-sync/feishu/callback`;
}

const STATE_TTL_MS = 10 * 60_000;
const states = new Map<string, number>();

export function startFeishuAuth(): { url: string } {
  const { app } = readTaskSync().feishu;
  if (!app) throw new TaskSyncError("先填飞书应用的 App ID 和 App Secret");
  const now = Date.now();
  for (const [k, at] of states) if (now - at > STATE_TTL_MS) states.delete(k);
  const state = randomBytes(24).toString("base64url");
  states.set(state, now);
  return { url: `${authUrl()}?${new URLSearchParams({ client_id: app.id, response_type: "code", redirect_uri: feishuRedirectUri(), scope: SCOPE, state })}` };
}

async function askToken(form: Record<string, string>) {
  const { app } = readTaskSync().feishu;
  if (!app) throw new TaskSyncError("先填飞书应用的 App ID 和 App Secret", true);
  const { json } = await requestJson(NAME, tokenUrl(), {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ client_id: app.id, client_secret: app.secret, ...form }),
  });
  return json as { code?: number; access_token?: string; refresh_token?: string; expires_in?: number; error_description?: string; error?: string };
}

const expiry = (sec: unknown) => Date.now() + (Number(sec) || 7200) * 1000;

export async function finishFeishuAuth(code: string, state: string): Promise<void> {
  const at = states.get(state);
  states.delete(state);
  if (!at || Date.now() - at > STATE_TTL_MS) throw new TaskSyncError("这次连接已过期，或不是从看板发起的，请回看板重新点「连接飞书」");
  const r = await askToken({ grant_type: "authorization_code", code, redirect_uri: feishuRedirectUri() });
  if (!r.access_token) throw new TaskSyncError(r.code === 20002 ? "App Secret 不对，回看板重新填" : `飞书没有完成授权（${r.error_description || r.error || r.code || "没有说明"}）`.slice(0, 200));
  if (!r.refresh_token) throw new TaskSyncError("飞书没有给长期授权：在应用后台「权限管理」开通 offline_access，发布新版本后重新连接");
  updateTaskSync((f) => {
    f.feishu.tokens = { access: r.access_token!, refresh: r.refresh_token!, expiresAt: expiry(r.expires_in) };
    f.feishu.expired = false;
    f.feishu.lastError = null;
  });
}

/** 换不了新的、只能重新授权的几种（过期、撤销、用过、对不上应用、用户停用）。 */
const DEAD = new Set([20024, 20026, 20037, 20064, 20066, 20073]);
let refreshing: Promise<string> | null = null;

async function accessToken(force: boolean): Promise<string> {
  const f = readTaskSync().feishu;
  if (!f.tokens) throw new TaskSyncError("还没连接飞书", true);
  if (f.expired) throw new TaskSyncError("飞书授权已过期，请重新连接", true);
  if (!force && f.tokens.expiresAt - Date.now() > 60_000) return f.tokens.access;
  refreshing ??= (async () => {
    const r = await askToken({ grant_type: "refresh_token", refresh_token: f.tokens!.refresh });
    if (!r.access_token) {
      if (r.code === 20074) throw new TaskSyncError("飞书应用没有打开「刷新 user_access_token」：在后台「安全设置」里打开并发布", true);
      if (r.error === "invalid_grant" || DEAD.has(Number(r.code))) {
        updateTaskSync((g) => {
          g.feishu.expired = true;
        });
        throw new TaskSyncError("飞书授权已过期，请重新连接", true);
      }
      throw new TaskSyncError(`飞书没有续上授权（${r.error_description || r.error || r.code || "没有说明"}）`.slice(0, 200), true);
    }
    updateTaskSync((g) => {
      if (g.feishu.tokens) g.feishu.tokens = { access: r.access_token!, refresh: r.refresh_token ?? g.feishu.tokens.refresh, expiresAt: expiry(r.expires_in) };
    });
    return r.access_token;
  })().finally(() => {
    refreshing = null;
  });
  return refreshing;
}

/** 令牌不认了（过期、被换掉）。 */
const BAD_TOKEN = new Set([99991663, 99991668, 99991677]);

/** 应用或用户没给这项权限。 */
const NO_SCOPE = new Set([99991672, 99991679]);

async function api(method: string, path: string, body?: unknown): Promise<{ code: number; data: any; msg: string }> {
  for (let again = false; ; again = true) {
    const { status, json } = await requestJson(NAME, `${apiBase()}/open-apis/task/v2${path}`, {
      method,
      headers: { authorization: `Bearer ${await accessToken(again)}`, "content-type": "application/json; charset=utf-8" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const code = Number(json.code ?? (status < 400 ? 0 : status));
    if (!again && BAD_TOKEN.has(code)) continue;
    if (NO_SCOPE.has(code)) throw new TaskSyncError("飞书应用没有任务权限：在后台「权限管理」开通 task:task:write，发布新版本后重新连接", true);
    return { code, data: json.data ?? {}, msg: String(json.msg || status).slice(0, 160) };
  }
}

const fail = (what: string, r: { code: number; msg: string }) => new TaskSyncError(`飞书${what}失败（${r.code}：${r.msg}）`);

function toTask(t: any): RemoteTask {
  const ms = Number(t.due?.timestamp);
  const due = ms > 0 ? new Date(ms).toISOString() : null;
  return {
    id: String(t.guid),
    container: null,
    title: cleanTitle(t.summary),
    done: Number(t.completed_at) > 0,
    due: due && t.due.is_all_day ? due.slice(0, 10) : due,
    url: httpsUrl(t.url),
  };
}

const patch = async (what: string, id: string, task: Record<string, unknown>, field: string) => {
  const r = await api("PATCH", `/tasks/${encodeURIComponent(id)}`, { task, update_fields: [field] });
  if (r.code) throw fail(what, r);
};

export const feishuConnector: TaskConnector = {
  provider: "feishu",
  async listOpen(max) {
    const tasks: RemoteTask[] = [];
    let page = "";
    do {
      const r = await api("GET", `/tasks?${new URLSearchParams({ page_size: "100", completed: "false", type: "my_tasks", ...(page ? { page_token: page } : {}) })}`);
      if (r.code) throw fail("读取任务", r);
      tasks.push(...(r.data.items ?? []).map(toTask));
      page = r.data.has_more ? String(r.data.page_token || "") : "";
    } while (page && tasks.length < max);
    return { tasks: tasks.slice(0, max), more: Boolean(page) || tasks.length > max };
  },
  async get(ref) {
    const r = await api("GET", `/tasks/${encodeURIComponent(ref.id)}`);
    if (r.code === 1470404 || r.code === 1470403) return null;
    if (r.code) throw fail("读取任务", r);
    return toTask(r.data.task);
  },
  setDone: (ref, done) => patch("改完成状态", ref.id, { completed_at: done ? String(Date.now()) : "0" }, "completed_at"),
  async setDue(ref, due: RemoteDue) {
    const at = due && String(Date.parse(isDay(due) ? `${due}T00:00:00Z` : due));
    await patch("改截止时间", ref.id, due ? { due: { timestamp: at, is_all_day: isDay(due) } } : {}, "due");
    return due;
  },
};
