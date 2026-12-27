import { boardFetch, boardSend } from "./boardFetch.ts";
import type { CalKind } from "./calendarItems.ts";

/** GET /api/google/status（v2.7.0）。凭据和令牌从不返回。 */
export type GoogleStatus = {
  configured: boolean;
  clientSource: "env" | "page" | null;
  redirectUri: string;
  connected: boolean;
  email: string | null;
  expired: boolean;
  calendar: { enabled: boolean; direction: "push" | "two_way"; kinds: CalKind[] };
  calendarName: string;
  calendarCreated: boolean;
  lastSyncAt: string | null;
  lastError: string | null;
  syncing: boolean;
  /** v2.8.0：允许读云端硬盘文件名 */
  driveAccess?: boolean;
};

export type GoogleSyncResult = {
  ok: boolean;
  created: number;
  updated: number;
  deleted: number;
  pulled: number;
  pending: number;
  message?: string;
  google?: GoogleStatus;
};

async function readJson(res: Response) {
  const json = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok && !json.message) json.message = `服务端返回 ${res.status}`;
  return json;
}

export async function fetchGoogleStatus(): Promise<GoogleStatus | null> {
  const res = await boardFetch("/api/google/status");
  if (!res.ok) return null;
  return ((await res.json()) as { google: GoogleStatus }).google;
}

type Result = { ok: boolean; message?: string; google?: GoogleStatus };

export async function saveGoogleClient(clientId: string, clientSecret: string): Promise<Result> {
  const res = await boardSend("/api/google/client", {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ clientId, clientSecret }),
  });
  return (await readJson(res)) as Result;
}

export async function startGoogleConnect(scopes: ("drive" | "tasks")[] = []): Promise<{ ok: boolean; url?: string; message?: string }> {
  const res = await boardSend("/api/google/connect", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ scopes }),
  });
  return (await readJson(res)) as { ok: boolean; url?: string; message?: string };
}

export async function disconnectGoogle(): Promise<Result> {
  return (await readJson(await boardSend("/api/google/disconnect", { method: "POST" }))) as Result;
}

export async function saveGoogleCalendar(patch: Partial<GoogleStatus["calendar"]>): Promise<Result> {
  const res = await boardSend("/api/google/calendar", {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(patch),
  });
  return (await readJson(res)) as Result;
}

export async function syncGoogleCalendar(): Promise<GoogleSyncResult> {
  return (await readJson(await boardSend("/api/google/calendar/sync", { method: "POST" }))) as GoogleSyncResult;
}

export function googleSyncSummary(r: GoogleSyncResult): string {
  if (!r.ok) return r.message || "同步失败";
  const parts = [
    r.created ? `新增 ${r.created}` : "",
    r.updated ? `更新 ${r.updated}` : "",
    r.deleted ? `删除 ${r.deleted}` : "",
    r.pulled ? `从 Google 改回 ${r.pulled} 个待办时间` : "",
  ].filter(Boolean);
  const head = parts.length ? `已同步：${parts.join("，")}` : "已同步，没有变化";
  return r.pending ? `${head}；还有 ${r.pending} 项一分钟后接着同步` : head;
}
