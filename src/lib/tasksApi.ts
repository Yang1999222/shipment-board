import type { ApiReviewItem, ApiReviewSourceMail } from "./reviewApi.ts";
import { boardFetch, boardSend } from "./boardFetch.ts";
import { dateTimeFormat } from "./intlCache.ts";

export type ApiTask = {
  id: string;
  type: string;
  title: string;
  objectType: string | null;
  objectId: string | null;
  /** v3.1 手动选的类别；空的按挂的对象判断 */
  kind?: "work" | "goods" | null;
  dueAt: string | null;
  status: string;
  source: string;
  sourceRecordId: string | null;
  createdAt: string;
  completedAt: string | null;
  /** Joined when objectType=review_item so 今日待办 can show mail subject. */
  review?:
    | (Partial<ApiReviewItem> & { sourceMail?: ApiReviewSourceMail | null })
    | null;
};

export type TaskTypeOption =
  | "customs"
  | "payment"
  | "pickup"
  | "review"
  | "reminder"
  | "manual";

export async function fetchTasks(opts?: {
  status?: string;
  includeClosed?: boolean;
}): Promise<ApiTask[]> {
  const params = new URLSearchParams();
  if (opts?.status) params.set("status", opts.status);
  if (opts?.includeClosed) params.set("includeClosed", "1");
  const q = params.toString();
  const res = await boardFetch(`/api/tasks${q ? `?${q}` : ""}`, {
    cache: "no-store",
  });
  if (!res.ok) throw new Error(`拉取待办失败：HTTP ${res.status}`);
  const data = (await res.json()) as { ok?: boolean; tasks?: ApiTask[] };
  return data.tasks || [];
}

export async function fetchOpenTasks(): Promise<ApiTask[]> {
  return fetchTasks();
}

/** HH:mm in Asia/Shanghai for completed-row timestamps. */
export function formatCompletedClock(iso: string | null | undefined): string {
  if (!iso) return "";
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return "";
  return dateTimeFormat("sv-SE", {
    timeZone: "Asia/Shanghai",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).format(new Date(ms));
}

/** YYYY-MM-DD in Asia/Shanghai. */
export function shanghaiDateKey(ms: number): string {
  return dateTimeFormat("sv-SE", {
    timeZone: "Asia/Shanghai",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date(ms));
}

export async function createTask(input: {
  title: string;
  type?: TaskTypeOption | string;
  dueAt?: string | null;
  objectType?: string;
  objectId?: string;
  /** v2.10.0「关联单号」：服务端按单号找包裹，找不到返回 400 */
  trackingNo?: string;
  kind?: "work" | "goods";
}): Promise<{ ok: boolean; task?: ApiTask; message?: string }> {
  const res = await boardSend("/api/tasks", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      title: input.title,
      type: input.type || "manual",
      dueAt: input.dueAt || null,
      objectType: input.objectType,
      objectId: input.objectId,
      trackingNo: input.trackingNo || undefined,
      kind: input.kind,
      source: "manual",
    }),
  });
  return (await res.json()) as {
    ok: boolean;
    task?: ApiTask;
    message?: string;
  };
}

export async function completeTask(id: string) {
  const res = await boardSend(`/api/tasks/${encodeURIComponent(id)}/complete`, { method: "POST" });
  return (await res.json()) as { ok: boolean; message?: string };
}

export async function setTaskKind(id: string, kind: "work" | "goods") {
  const res = await boardSend(`/api/tasks/${encodeURIComponent(id)}/kind`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ kind }) });
  return (await res.json()) as { ok: boolean; message?: string };
}

/** 已完成的取消勾选 = 恢复成待完成（v2.10.0）。 */
export async function reopenTask(id: string) {
  const res = await boardSend(`/api/tasks/${encodeURIComponent(id)}/reopen`, { method: "POST" });
  return (await res.json().catch(() => ({ ok: false, message: `服务端返回 ${res.status}` }))) as {
    ok: boolean;
    message?: string;
  };
}

export async function ignoreTask(id: string) {
  const res = await boardSend(`/api/tasks/${encodeURIComponent(id)}/ignore`, { method: "POST" });
  return (await res.json()) as { ok: boolean; message?: string };
}

export async function setTaskDue(id: string, dueAt: string | null) {
  const res = await boardSend(`/api/tasks/${encodeURIComponent(id)}/due`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ dueAt }),
  });
  return (await res.json()) as { ok: boolean; message?: string };
}

export const TASK_TYPE_LABEL: Record<string, string> = {
  customs: "待清关",
  payment: "待付款",
  pickup: "待取件",
  review: "待核实",
  reminder: "提醒",
  manual: "手动",
};
