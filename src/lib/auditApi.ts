import { boardFetch } from "./boardFetch.ts";

export type AuditLogRow = {
  id: string;
  actor: string;
  /** 谁做的: member name, 管理员, 本机, 系统… (v1.7.0) */
  actorName?: string;
  action: string;
  objectType?: string | null;
  objectId?: string | null;
  summary: string;
  createdAt?: string | null;
};

export async function fetchRecentAudits(limit = 12): Promise<AuditLogRow[]> {
  try {
    const res = await boardFetch(`/api/audit?limit=${limit}`, {
      cache: "no-store",
    });
    if (!res.ok) return [];
    const data = (await res.json()) as { ok?: boolean; audits?: AuditLogRow[] };
    return Array.isArray(data.audits) ? data.audits : [];
  } catch {
    return [];
  }
}
