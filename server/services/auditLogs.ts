import { and, desc, eq, sql, type SQL } from "drizzle-orm";
import type { AppDb } from "../db/client.ts";
import { auditLogs } from "../db/schema.ts";
import { actorName } from "../identity.ts";

export type ListAuditOpts = {
  limit?: number;
  action?: string;
  objectType?: string;
  objectId?: string;
  actor?: string;
};

export async function listAuditLogs(db: AppDb, opts: ListAuditOpts = {}) {
  const limit = Math.min(Math.max(Number(opts.limit) || 30, 1), 100);
  const filters: SQL[] = [];
  if (opts.action?.trim()) {
    filters.push(eq(auditLogs.action, opts.action.trim()));
  }
  if (opts.objectType?.trim()) {
    filters.push(eq(auditLogs.objectType, opts.objectType.trim()));
  }
  if (opts.objectId?.trim()) {
    filters.push(eq(auditLogs.objectId, opts.objectId.trim()));
  }
  if (opts.actor?.trim()) {
    filters.push(eq(auditLogs.actor, opts.actor.trim()));
  }

  const rows = await db
    .select({
      id: auditLogs.id,
      actor: auditLogs.actor,
      action: auditLogs.action,
      objectType: auditLogs.objectType,
      objectId: auditLogs.objectId,
      summary: auditLogs.summary,
      createdAt: auditLogs.createdAt,
    })
    .from(auditLogs)
    .where(filters.length ? and(...filters) : undefined)
    .orderBy(desc(auditLogs.createdAt))
    .limit(limit);

  return rows.map((r) => ({
    ...r,
    /** Readable 「谁做的」: member name (current), 管理员, 本机, 系统… */
    actorName: actorName(r.actor),
    createdAt: r.createdAt ? r.createdAt.toISOString() : null,
  }));
}

export async function countAuditLogs(db: AppDb) {
  const [row] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(auditLogs);
  return Number(row?.n || 0);
}
