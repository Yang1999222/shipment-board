/**
 * 待办关联文档（v2.8.0，Stitch「日历 · 事项关联文档」）。
 *
 * 可以关联 Google 云端硬盘里的文件（搜出来选，或粘贴链接），也可以是任意 https 链接。
 * 能认出云端硬盘文件 id 的链接，有权限时会读出文件名和类型；同步到 Google 日历时作为
 * 日程附件，别的链接写进日程说明。
 */
import { and, asc, eq, inArray } from "drizzle-orm";
import type { AppDb } from "../db/client.ts";
import { auditLogs, taskLinks, tasks } from "../db/schema.ts";
import { currentActor } from "../identity.ts";
import { driveFileMeta, type DriveFile } from "./google/drive.ts";

export type TaskLink = typeof taskLinks.$inferSelect;

const MAX_LINKS_PER_TASK = 20;

const MIME_BY_KIND: Record<string, string> = {
  document: "application/vnd.google-apps.document",
  spreadsheets: "application/vnd.google-apps.spreadsheet",
  presentation: "application/vnd.google-apps.presentation",
  forms: "application/vnd.google-apps.form",
};

/** 认 Google 文档 / 表格 / 幻灯片 / 云端硬盘文件链接，取出文件 id。 */
export function parseDriveUrl(raw: string): { fileId: string; mimeType: string | null } | null {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return null;
  }
  if (!/^(docs|drive)\.google\.com$/.test(u.hostname)) return null;
  const m = /^\/(document|spreadsheets|presentation|forms|file)\/(?:u\/\d+\/)?d\/([A-Za-z0-9_-]{10,})/.exec(u.pathname);
  if (m) return { fileId: m[2]!, mimeType: MIME_BY_KIND[m[1]!] ?? null };
  const id = u.searchParams.get("id");
  if (u.hostname === "drive.google.com" && /^\/(open|uc)$/.test(u.pathname) && id && /^[A-Za-z0-9_-]{10,}$/.test(id)) {
    return { fileId: id, mimeType: null };
  }
  return null;
}

export function cleanUrl(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const s = raw.trim();
  if (s.length > 2000 || /[\s\p{Cc}]/u.test(s)) return null;
  try {
    const u = new URL(s);
    return u.protocol === "https:" ? u.href : null;
  } catch {
    return null;
  }
}

/** 没有文件名时的显示名。 */
function fallbackTitle(url: string, mime: string | null): string {
  if (mime?.endsWith("document")) return "Google 文档";
  if (mime?.endsWith("spreadsheet")) return "Google 表格";
  if (mime?.endsWith("presentation")) return "Google 幻灯片";
  try {
    const u = new URL(url);
    return u.hostname === "drive.google.com" ? "云端硬盘文件" : u.hostname;
  } catch {
    return "链接";
  }
}

export async function listTaskLinks(db: AppDb, taskIds?: string[]): Promise<TaskLink[]> {
  if (taskIds && !taskIds.length) return [];
  const q = db.select().from(taskLinks);
  return taskIds
    ? q.where(inArray(taskLinks.taskId, taskIds)).orderBy(asc(taskLinks.createdAt))
    : q.orderBy(asc(taskLinks.createdAt));
}

export type AddLinkInput =
  | { url: string; file?: undefined }
  | { url?: undefined; file: Pick<DriveFile, "id" | "name" | "mimeType" | "modifiedTime" | "webViewLink"> };

export async function addTaskLinks(
  db: AppDb,
  taskId: string,
  inputs: AddLinkInput[],
): Promise<{ ok: true; links: TaskLink[] } | { ok: false; status: number; code: string; message: string }> {
  const [task] = await db.select({ id: tasks.id, title: tasks.title }).from(tasks).where(eq(tasks.id, taskId));
  if (!task) return { ok: false, status: 404, code: "not_found", message: "待办不存在" };
  const existing = await listTaskLinks(db, [taskId]);
  if (existing.length + inputs.length > MAX_LINKS_PER_TASK) {
    return { ok: false, status: 400, code: "too_many", message: `一个待办最多关联 ${MAX_LINKS_PER_TASK} 个文档` };
  }
  const rows: (typeof taskLinks.$inferInsert)[] = [];
  for (const input of inputs) {
    if (input.file) {
      const url = cleanUrl(input.file.webViewLink);
      if (!url || !input.file.id || !input.file.name) {
        return { ok: false, status: 400, code: "invalid_field", message: "文件信息不完整" };
      }
      rows.push({
        taskId,
        url,
        fileId: String(input.file.id).slice(0, 200),
        title: String(input.file.name).slice(0, 300),
        mimeType: input.file.mimeType ? String(input.file.mimeType).slice(0, 200) : null,
        modifiedAt: input.file.modifiedTime && !Number.isNaN(Date.parse(input.file.modifiedTime)) ? new Date(input.file.modifiedTime) : null,
      });
      continue;
    }
    const url = cleanUrl(input.url);
    if (!url) return { ok: false, status: 400, code: "invalid_url", message: "链接不对：要以 https:// 开头的完整地址" };
    const drive = parseDriveUrl(url);
    // 有权限时读出真正的文件名；没有也照样存（显示「Google 文档」之类）。
    const meta = drive ? await driveFileMeta(drive.fileId).catch(() => null) : null;
    rows.push({
      taskId,
      url: meta?.webViewLink || url,
      fileId: drive?.fileId ?? null,
      title: (meta?.name || fallbackTitle(url, drive?.mimeType ?? null)).slice(0, 300),
      mimeType: meta?.mimeType || drive?.mimeType || null,
      modifiedAt: meta?.modifiedTime ? new Date(meta.modifiedTime) : null,
    });
  }
  // 同一个文件 / 链接不重复关联。
  const seen = new Set(existing.map((l) => l.fileId || l.url));
  const fresh = rows.filter((r) => {
    const key = r.fileId || r.url;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  if (!fresh.length) return { ok: true, links: existing };
  await db.insert(taskLinks).values(fresh);
  await db.insert(auditLogs).values({
    actor: currentActor(),
    action: "task.link_add",
    objectType: "task",
    objectId: taskId,
    summary: `关联文档：${fresh.map((r) => r.title).join("、")}`.slice(0, 500),
    diff: { titles: fresh.map((r) => r.title) },
  });
  return { ok: true, links: await listTaskLinks(db, [taskId]) };
}

export async function removeTaskLink(db: AppDb, linkId: string): Promise<boolean> {
  const [row] = await db.delete(taskLinks).where(and(eq(taskLinks.id, linkId))).returning();
  if (!row) return false;
  await db.insert(auditLogs).values({
    actor: currentActor(),
    action: "task.link_remove",
    objectType: "task",
    objectId: row.taskId,
    summary: `取消关联文档：${row.title}`.slice(0, 500),
    diff: { title: row.title },
  });
  return true;
}
