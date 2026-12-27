import { boardFetch, boardSend } from "./boardFetch.ts";

/** 待办关联的文档（v2.8.0）。 */
export type TaskLink = {
  id: string;
  taskId: string;
  url: string;
  fileId: string | null;
  title: string;
  mimeType: string | null;
  modifiedAt: string | null;
  createdAt: string;
};

export type DriveFile = {
  id: string;
  name: string;
  mimeType: string;
  modifiedTime: string | null;
  webViewLink: string;
};

/**
 * 所有待办的关联文档（不多：只有手动关联的）。按 id 取在逾期待办很多的那天会有几百个 id，
 * 地址太长，也碰到服务端一次 500 个的上限。
 */
export async function fetchAllTaskLinks(): Promise<TaskLink[]> {
  const res = await boardFetch("/api/task-links");
  if (!res.ok) return [];
  return ((await res.json()) as { links: TaskLink[] }).links;
}

export async function addTaskLinks(
  taskId: string,
  input: { urls?: string[]; files?: DriveFile[] },
): Promise<{ ok: boolean; links?: TaskLink[]; message?: string }> {
  const res = await boardSend(`/api/tasks/${encodeURIComponent(taskId)}/links`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(input),
  });
  const json = (await res.json().catch(() => ({}))) as { ok?: boolean; links?: TaskLink[]; message?: string };
  return { ok: res.ok && json.ok !== false, links: json.links, message: json.message || (res.ok ? undefined : `服务端返回 ${res.status}`) };
}

export async function removeTaskLink(id: string): Promise<boolean> {
  const res = await boardSend(`/api/task-links/${encodeURIComponent(id)}`, { method: "DELETE" });
  return res.ok;
}

export async function searchDriveFiles(q: string): Promise<{ ok: boolean; files: DriveFile[]; code?: string; message?: string }> {
  const res = await boardFetch(`/api/google/drive/search?q=${encodeURIComponent(q)}`);
  const json = (await res.json().catch(() => ({}))) as { files?: DriveFile[]; code?: string; message?: string };
  return { ok: res.ok, files: json.files || [], code: json.code, message: json.message };
}

/** 文档 / 表格 / 幻灯片 / PDF / 图片 / 链接 */
export function linkKind(mime: string | null, url = ""): { label: string; icon: string } {
  const m = mime || guessMime(url);
  if (m.endsWith(".document") || m.includes("wordprocessing")) return { label: "文档", icon: "📄" };
  if (m.endsWith(".spreadsheet") || m.includes("spreadsheetml") || m === "text/csv") return { label: "表格", icon: "📊" };
  if (m.endsWith(".presentation") || m.includes("presentationml")) return { label: "幻灯片", icon: "📽" };
  if (m === "application/pdf") return { label: "PDF", icon: "📕" };
  if (m.startsWith("image/")) return { label: "图片", icon: "🖼" };
  if (m) return { label: "文件", icon: "📎" };
  return /drive\.google\.com|docs\.google\.com/.test(url) ? { label: "云端硬盘", icon: "📎" } : { label: "链接", icon: "🔗" };
}

/** 看起来是粘贴的网址 */
export const looksLikeUrl = (s: string) => /^https?:\/\/\S+$/i.test(s.trim());

/** 只有链接时，按 docs.google.com 的路径猜类型。 */
function guessMime(url: string): string {
  const m = /docs\.google\.com\/(document|spreadsheets|presentation)\//.exec(url);
  if (!m) return /\.pdf(?:$|[?#])/i.test(url) ? "application/pdf" : "";
  return { document: "application/vnd.google-apps.document", spreadsheets: "application/vnd.google-apps.spreadsheet", presentation: "application/vnd.google-apps.presentation" }[m[1] as "document"];
}
