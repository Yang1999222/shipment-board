/**
 * Google 云端硬盘（v2.8.0）：给待办关联文档时搜文件、读文件名。
 * 只读文件名和类型（drive.metadata.readonly），看不到文件内容。
 */
import { GoogleError, googleJson } from "./googleApi.ts";
import { readGoogleFile } from "./googleStore.ts";

export const DRIVE_SCOPE = "https://www.googleapis.com/auth/drive.metadata.readonly";

export type DriveFile = {
  id: string;
  name: string;
  mimeType: string;
  modifiedTime: string | null;
  webViewLink: string;
};

export function hasDriveAccess(): boolean {
  const f = readGoogleFile();
  return Boolean(f.tokens && !f.expired && f.account?.scopes.includes(DRIVE_SCOPE));
}

const FIELDS = "files(id,name,mimeType,modifiedTime,webViewLink)";

function toFile(raw: Record<string, unknown>): DriveFile | null {
  if (typeof raw.id !== "string" || typeof raw.name !== "string") return null;
  return {
    id: raw.id,
    name: raw.name,
    mimeType: typeof raw.mimeType === "string" ? raw.mimeType : "",
    modifiedTime: typeof raw.modifiedTime === "string" ? raw.modifiedTime : null,
    webViewLink: typeof raw.webViewLink === "string" ? raw.webViewLink : `https://drive.google.com/file/d/${raw.id}/view`,
  };
}

function need() {
  if (!hasDriveAccess()) throw new GoogleError("还没允许看板读取云端硬盘的文件名", "not_connected");
}

/** 名字里含 q 的文件；q 为空 = 最近打开过的。不含回收站、文件夹。 */
export async function searchDrive(q: string): Promise<DriveFile[]> {
  need();
  const words = q.trim().split(/\s+/).filter(Boolean).slice(0, 5);
  const clauses = ["trashed = false", "mimeType != 'application/vnd.google-apps.folder'"];
  for (const w of words) clauses.push(`name contains '${w.replace(/\\/g, "\\\\").replace(/'/g, "\\'")}'`);
  const { status, json } = await googleJson<{ files?: Record<string, unknown>[] }>("/drive/v3/files", {
    query: {
      q: clauses.join(" and "),
      orderBy: words.length ? "modifiedTime desc" : "viewedByMeTime desc",
      pageSize: "12",
      fields: FIELDS,
      supportsAllDrives: "true",
      includeItemsFromAllDrives: "true",
    },
  });
  if (status !== 200) throw new GoogleError(`搜索云端硬盘失败（${status}）`, "http", status);
  return (json.files || []).map(toFile).filter((f): f is DriveFile => f !== null);
}

/** 一个文件的名字和类型；没权限 / 不存在时 null。 */
export async function driveFileMeta(fileId: string): Promise<DriveFile | null> {
  if (!hasDriveAccess()) return null;
  const { status, json } = await googleJson<Record<string, unknown>>(`/drive/v3/files/${encodeURIComponent(fileId)}`, {
    query: { fields: "id,name,mimeType,modifiedTime,webViewLink", supportsAllDrives: "true" },
  });
  return status === 200 ? toFile(json) : null;
}
