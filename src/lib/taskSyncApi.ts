import type { TaskProvider, TaskSyncResult, TaskSyncStatus } from "../../shared/contracts/taskSync.ts";
import { boardFetch } from "./boardFetch.ts";

/** 待办对接（server/routes/taskSync.ts）。密钥只往上送，从不返回。 */
type Reply = { ok: boolean; message?: string; status?: TaskSyncStatus };

async function send<T = Reply>(method: string, path: string, body?: object): Promise<T> {
  try {
    const res = await boardFetch(`/api/task-sync/${path}`, {
      method,
      ...(method === "GET" ? {} : { headers: { "content-type": "application/json" }, body: JSON.stringify(body ?? {}) }),
    });
    const json = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    return { ok: res.ok, ...json, message: json.message ?? (res.ok ? undefined : `服务端返回 ${res.status}`) } as T;
  } catch {
    return { ok: false, message: "连不上看板，稍后再试" } as T;
  }
}

export const fetchTaskSync = () => send("GET", "status");
export const saveFeishuApp = (appId: string, appSecret: string) => send("PUT", "feishu/app", { appId, appSecret });
export const connectFeishu = () => send<Reply & { url?: string }>("POST", "feishu/connect");
export const saveNotion = (token: string, database: string) =>
  send<Reply & { fields?: { done: string; due: string | null } }>("PUT", "notion", { token, database });
export const setTaskSyncEnabled = (p: TaskProvider, enabled: boolean) => send("PUT", `${p}/enabled`, { enabled });
export const syncTasksNow = (p: TaskProvider) => send<Reply & TaskSyncResult>("POST", `${p}/sync`);
export const disconnectTasks = (p: TaskProvider, removeTasks: boolean) => send<Reply & { removed?: number }>("POST", `${p}/disconnect`, { removeTasks });

export function syncSummary(r: TaskSyncResult): string {
  if (!r.ok) return r.message || "同步失败";
  const parts = [r.added && `新增 ${r.added} 条`, r.pulled && `更新 ${r.pulled} 条`, r.pushed && `写回 ${r.pushed} 条`].filter(Boolean);
  return `${parts.length ? `已同步：${parts.join("，")}` : "已同步，没有变化"}${r.pending ? `；还有 ${r.pending} 条下次接着做` : ""}${r.message ? `。${r.message}` : ""}`;
}
