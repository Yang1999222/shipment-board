/** Google Tasks 待办：用已经连接的 Google 账号，多要一项 tasks 权限。截止只有日期，时间 Google 不存。 */
import { GoogleError, googleJson } from "../google/googleApi.ts";
import { readGoogleFile } from "../google/googleStore.ts";
import { cleanTitle, dayOnly, httpsUrl, TaskSyncError, type RemoteRef, type RemoteTask, type TaskConnector } from "./types.ts";

export const GOOGLE_TASKS_SCOPE = "https://www.googleapis.com/auth/tasks";
const base = () => (process.env.GOOGLE_TASKS_BASE || "https://tasks.googleapis.com").replace(/\/+$/, "");

export function hasGoogleTasksAccess(): boolean {
  const f = readGoogleFile();
  return Boolean(f.tokens && !f.expired && f.account?.scopes.includes(GOOGLE_TASKS_SCOPE));
}

async function api(path: string, init: { method?: string; body?: unknown; query?: Record<string, string> } = {}): Promise<{ status: number; json: any }> {
  if (!hasGoogleTasksAccess()) throw new TaskSyncError("还没允许看板读写 Google Tasks，重新连接一次 Google", true);
  let r: { status: number; json: any };
  try {
    r = await googleJson<any>(`/tasks/v1${path}`, { ...init, base: base() });
  } catch (err) {
    throw err instanceof GoogleError ? new TaskSyncError(err.message, true) : err;
  }
  if (r.status === 429) throw new TaskSyncError("Google 说请求太频繁，稍后会自动再试", true);
  if (r.status === 403) throw new TaskSyncError("Google 拒绝了：在 Google Cloud 控制台「API 和服务 → 库」里启用 Google Tasks API", true);
  return r;
}

const fail = (what: string, status: number) => new TaskSyncError(`Google Tasks ${what}失败（${status}）`);
const pathOf = (ref: RemoteRef) => `/lists/${encodeURIComponent(ref.container ?? "@default")}/tasks/${encodeURIComponent(ref.id)}`;

function toTask(t: any, list: string): RemoteTask {
  return {
    id: String(t.id),
    container: list,
    title: cleanTitle(t.title),
    done: t.status === "completed",
    due: typeof t.due === "string" && /^\d{4}-\d{2}-\d{2}T/.test(t.due) ? t.due.slice(0, 10) : null,
    url: httpsUrl(t.webViewLink),
  };
}

async function patch(what: string, ref: RemoteRef, body: unknown) {
  const r = await api(pathOf(ref), { method: "PATCH", body });
  if (r.status !== 200) throw fail(what, r.status);
}

export const googleTasksConnector: TaskConnector = {
  provider: "google_tasks",
  async listOpen(max) {
    const lists = await api("/users/@me/lists", { query: { maxResults: "100" } });
    if (lists.status !== 200) throw fail("读取清单", lists.status);
    const tasks: RemoteTask[] = [];
    for (const l of lists.json.items ?? []) {
      let page = "";
      do {
        if (tasks.length >= max) return { tasks: tasks.slice(0, max), more: true };
        const r = await api(`/lists/${encodeURIComponent(l.id)}/tasks`, { query: { showCompleted: "false", maxResults: "100", ...(page ? { pageToken: page } : {}) } });
        if (r.status !== 200) throw fail("读取待办", r.status);
        // 空标题是 Google 里点了「添加」还没写字的
        tasks.push(...(r.json.items ?? []).filter((t: any) => String(t.title || "").trim()).map((t: any) => toTask(t, l.id)));
        page = r.json.nextPageToken || "";
      } while (page);
    }
    return { tasks: tasks.slice(0, max), more: tasks.length > max };
  },
  async get(ref) {
    const r = await api(pathOf(ref));
    if (r.status === 404 || r.json.deleted) return null;
    if (r.status !== 200) throw fail("读取待办", r.status);
    return toTask(r.json, ref.container ?? "@default");
  },
  setDone: (ref, done) => patch("改完成状态", ref, done ? { status: "completed" } : { status: "needsAction", completed: null }),
  async setDue(ref, due) {
    const day = due && dayOnly(due);
    await patch("改日期", ref, { due: day && `${day}T00:00:00.000Z` });
    return day;
  },
};
