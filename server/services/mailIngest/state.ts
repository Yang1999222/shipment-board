/**
 * v2.20.0 「录入与运维 · 邮件接入状态」: one read for the mail card —
 * configured or not, pulling now (with progress), the last pull and its
 * error kind, and the last pull that worked (with what it found).
 */
import { and, desc, eq, ne } from "drizzle-orm";
import { pageMailbox } from "../appSettings.ts";
import type { AppDb } from "../../db/client.ts";
import { auditLogs, syncRuns } from "../../db/schema.ts";
import { mailPublicStatus, type MailPublicStatus } from "./config.ts";
import { mailAuthPause, mailErrorKind, mailLive, type MailErrorKind } from "./liveState.ts";

export type MailCardState = "not_configured" | "running" | "auth_failed" | "failed" | "ok" | "idle";

export type MailStateView = {
  ok: true;
  mail: MailPublicStatus;
  state: MailCardState;
  running: { startedAt: string; done: number; total: number | null; stopRequested: boolean } | null;
  autoPaused: { since: string } | null;
  lastRun: {
    id: string;
    status: string;
    mode: string;
    startedAt: string;
    finishedAt: string | null;
    error: string | null;
    errorKind: MailErrorKind | null;
  } | null;
  lastSuccess: {
    startedAt: string;
    finishedAt: string | null;
    fetched: number;
    inserted: number;
    recognized: number | null;
    review: number | null;
  } | null;
};

const iso = (d: Date | string | null | undefined) => (d ? new Date(d).toISOString() : null);

export function deriveMailCardState(input: {
  configured: boolean;
  running: boolean;
  lastRun: { status: string; errorKind: MailErrorKind | null } | null;
}): MailCardState {
  if (input.running) return "running";
  if (!input.configured) return "not_configured";
  const last = input.lastRun;
  if (!last) return "idle";
  if (last.status === "failed") {
    if (last.errorKind === "auth") return "auth_failed";
    if (last.errorKind === "config") return "idle";
    return "failed";
  }
  return "ok";
}

/** 设置页的邮箱在这个时间之后保存过 */
function changedSince(at: string): boolean {
  const saved = pageMailbox()?.savedAt;
  return Boolean(saved && Date.parse(saved) > Date.parse(at));
}

export async function mailState(db: AppDb): Promise<MailStateView> {
  const mail = mailPublicStatus();
  const live = mailLive();
  // A row still "running" with nothing live is a crash leftover: skip it.
  const [last] = await db
    .select()
    .from(syncRuns)
    .where(and(eq(syncRuns.kind, "mail_sync"), ne(syncRuns.status, "running")))
    .orderBy(desc(syncRuns.startedAt))
    .limit(1);
  const [good] = await db
    .select()
    .from(syncRuns)
    .where(and(eq(syncRuns.kind, "mail_sync"), ne(syncRuns.status, "running"), ne(syncRuns.status, "failed")))
    .orderBy(desc(syncRuns.startedAt))
    .limit(1);
  let found: { recognized: number | null; review: number | null } = { recognized: null, review: null };
  if (good) {
    const [log] = await db
      .select({ diff: auditLogs.diff })
      .from(auditLogs)
      .where(and(eq(auditLogs.action, "mail.sync"), eq(auditLogs.objectId, good.id)))
      .limit(1);
    const diff = (log?.diff || {}) as { recognized?: unknown; review?: unknown };
    found = {
      recognized: typeof diff.recognized === "number" ? diff.recognized : null,
      review: typeof diff.review === "number" ? diff.review : null,
    };
  }
  const lastRun = last
    ? {
        id: last.id,
        status: last.status,
        mode: last.mode,
        startedAt: iso(last.startedAt)!,
        finishedAt: iso(last.finishedAt),
        error: last.error,
        errorKind: mailErrorKind(last.error),
      }
    : null;
  const pause = mailAuthPause();
  return {
    ok: true,
    mail,
    // v2.27.0：上次失败之后在设置页改过邮箱 / 授权码，就不再显示那次的失败
    state: deriveMailCardState({
      configured: mail.configured,
      running: Boolean(live),
      lastRun: lastRun && lastRun.status === "failed" && changedSince(lastRun.startedAt) ? null : lastRun,
    }),
    running: live
      ? { startedAt: live.startedAt, done: live.done, total: live.total, stopRequested: live.stopRequested }
      : null,
    autoPaused: pause ? { since: pause.since } : null,
    lastRun,
    lastSuccess: good
      ? {
          startedAt: iso(good.startedAt)!,
          finishedAt: iso(good.finishedAt),
          fetched: good.total,
          inserted: good.synced,
          ...found,
        }
      : null,
  };
}
