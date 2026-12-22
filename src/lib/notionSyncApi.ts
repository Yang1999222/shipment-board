/**
 * v3（R1.8）已撤下入口：Notion 不再使用。文件先留着，下一个大版本连同服务端代码和表一起删。
 */
import { boardFetch } from "./boardFetch.ts";
export type NotionSyncStatus = {
  ok: boolean;
  configured: boolean;
  mirrors?: {
    id: string;
    orderId: string;
    notionPageId?: string | null;
    notionUrl?: string | null;
    status: string;
    attempts: number;
    lastError?: string | null;
  }[];
  runs?: {
    id: string;
    mode: string;
    status: string;
    total: number;
    synced: number;
    failed: number;
    skipped: number;
    startedAt?: string;
    finishedAt?: string | null;
    error?: string | null;
  }[];
  summary?: {
    failedMirrors: number;
    lastRun?: {
      id: string;
      mode: string;
      status: string;
      total: number;
      synced: number;
      failed: number;
      skipped: number;
      startedAt?: string;
      finishedAt?: string | null;
      error?: string | null;
    } | null;
    lastError?: string | null;
  };
  latest?: {
    mail_sync?: {
      id: string;
      mode: string;
      status: string;
      total: number;
      synced: number;
      failed: number;
      skipped: number;
      startedAt?: string;
      finishedAt?: string | null;
      error?: string | null;
    } | null;
    track_poll?: {
      id: string;
      mode: string;
      status: string;
      total: number;
      synced: number;
      failed: number;
      skipped: number;
      startedAt?: string;
      finishedAt?: string | null;
      error?: string | null;
    } | null;
    notion_mirror?: {
      id: string;
      mode: string;
      status: string;
      total: number;
      synced: number;
      failed: number;
      skipped: number;
      startedAt?: string;
      finishedAt?: string | null;
      error?: string | null;
    } | null;
  };
  /** Server-side daily sync (方案 14). */
  daily?: {
    latest?: {
      id: string;
      mode: string;
      status: string;
      startedAt?: string;
      finishedAt?: string | null;
      error?: string | null;
    } | null;
    lastOkAt?: string | null;
    schedule?: {
      enabled: boolean;
      everyMinutes: number;
      nextAt: string | null;
      /** v2.4.0: 「每天 08:00、20:00」「每 6 小时」 */
      label?: string;
      mode?: "interval" | "times" | "off";
    };
  };
  mailConfigured?: boolean;
  message?: string;
};

export type NotionSyncResult = {
  ok: boolean;
  configured?: boolean;
  message?: string;
  runId?: string;
  mode?: string;
  total?: number;
  synced?: number;
  failed?: number;
  skipped?: number;
  status?: string;
};

async function parseJson<T>(res: Response): Promise<T> {
  return (await res.json()) as T;
}

export async function fetchNotionSyncStatus(): Promise<NotionSyncStatus> {
  try {
    const res = await boardFetch("/api/sync/notion");
    return await parseJson<NotionSyncStatus>(res);
  } catch {
    return { ok: false, configured: false, message: "无法连接同步接口" };
  }
}

export async function runNotionSync(input?: {
  mode?: "all" | "retry" | "due" | "order";
  orderId?: string;
  limit?: number;
}): Promise<NotionSyncResult> {
  const res = await boardFetch("/api/sync/notion", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input || { mode: "all" }),
  });
  return parseJson<NotionSyncResult>(res);
}

export type NotionImportCounts = {
  staged: number;
  applied: number;
  ignored: number;
  review?: number;
  total: number;
};

export type NotionImportResult = {
  ok: boolean;
  action?: string;
  message?: string;
  staged?: number;
  updated?: number;
  total?: number;
  created?: number;
  reviewed?: number;
  skipped?: number;
  ignored?: number;
  counts?: NotionImportCounts;
};

export async function fetchNotionImportStatus(): Promise<{
  ok: boolean;
  counts?: NotionImportCounts;
  message?: string;
}> {
  try {
    const res = await boardFetch("/api/sync/notion/import");
    return await parseJson(res);
  } catch {
    return { ok: false, message: "无法连接导入接口" };
  }
}

export async function stageNotionSnapshot(): Promise<NotionImportResult> {
  const res = await boardFetch("/api/sync/notion/import", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ action: "stage_snapshot" }),
  });
  return parseJson(res);
}

export async function applyNotionImport(input?: {
  ids?: string[];
  limit?: number;
}): Promise<NotionImportResult> {
  const res = await boardFetch("/api/sync/notion/import", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ action: "apply", ...input }),
  });
  return parseJson(res);
}
