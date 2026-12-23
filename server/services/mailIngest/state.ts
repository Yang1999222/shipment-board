/**
 * v2.20.0 「录入与运维 · 邮件接入状态」: one read for the mail card —
 * configured or not, pulling now (with progress), the last pull and its
 * error kind, and the last pull that worked (with what it found).
 */
import { and, desc, eq, ne } from "drizzle-orm";
import { isReadyMailAccount, mailAccounts, type MailAccount } from "../appSettings.ts";
import { mailProvider } from "../../../shared/domain/mailProviders.ts";
import type { AppDb } from "../../db/client.ts";
import { auditLogs, syncRuns } from "../../db/schema.ts";
import { mailAccountLabels, mailPublicStatus, type MailPublicStatus } from "./config.ts";
import type { MailboxOutcome } from "./imapSync.ts";
import { mailAuthPause, mailErrorKind, mailLive, type MailErrorKind } from "./liveState.ts";

export type MailCardState = "not_configured" | "running" | "auth_failed" | "failed" | "some_failed" | "ok" | "idle";

/** v3.4.0 一个邮箱现在的样子。授权码和完整地址都不在里面。 */
export type MailboxStateView = {
  id: string;
  /** 打码后的地址 */
  label: string;
  /** 服务商名字 */
  service: string;
  enabled: boolean;
  /** no_auth = 没填授权码，或授权码在这台电脑上解不开 */
  state: "disabled" | "no_auth" | "idle" | "ok" | "auth_failed" | "failed";
  /** 登录失败后，自动拉取暂停中 */
  paused: boolean;
  lastAt: string | null;
  error: string | null;
  errorKind: MailErrorKind | null;
};

export type MailStateView = {
  ok: true;
  mail: MailPublicStatus;
  state: MailCardState;
  /** v3.4.0 设好的每个邮箱，含停用的 */
  mailboxes: MailboxStateView[];
  running: {
    startedAt: string;
    done: number;
    total: number | null;
    stopRequested: boolean;
    /** 正在读第几个；只有一个邮箱时为 null */
    mailbox: { id: string; label: string; index: number; count: number } | null;
  } | null;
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

/** 在这个时间之后保存过（换了授权码等）：之前的失败不算数了 */
function changedSince(account: Pick<MailAccount, "savedAt"> | undefined, at: string): boolean {
  return Boolean(account?.savedAt && Date.parse(account.savedAt) > Date.parse(at));
}

/** 每个邮箱最近一次真的去读的结果，从操作记录里找（重启后还在）。 */
async function lastOutcomes(db: AppDb): Promise<Map<string, MailboxOutcome & { at: string }>> {
  const logs = await db
    .select({ diff: auditLogs.diff, at: auditLogs.createdAt })
    .from(auditLogs)
    .where(eq(auditLogs.action, "mail.sync"))
    .orderBy(desc(auditLogs.createdAt))
    .limit(30);
  const out = new Map<string, MailboxOutcome & { at: string }>();
  for (const log of logs) {
    const list = (log.diff as { mailboxes?: unknown } | null)?.mailboxes;
    if (!Array.isArray(list)) continue;
    for (const o of list as MailboxOutcome[]) {
      if (o.paused || o.skipped || out.has(o.id)) continue;
      out.set(o.id, { ...o, at: iso(log.at)! });
    }
  }
  return out;
}

function mailboxView(a: MailAccount, label: string, last: (MailboxOutcome & { at: string }) | undefined): MailboxStateView {
  const pause = mailAuthPause(a.id);
  const known = last && !changedSince(a, last.at) ? last : undefined;
  const failed = known && !known.ok;
  const state = !a.enabled
    ? ("disabled" as const)
    : !isReadyMailAccount(a)
      ? ("no_auth" as const)
      : pause || (failed && known.errorKind === "auth")
        ? ("auth_failed" as const)
        : failed
          ? ("failed" as const)
          : known
            ? ("ok" as const)
            : ("idle" as const);
  const bad = state === "auth_failed" || state === "failed";
  return {
    id: a.id,
    label,
    service: mailProvider(a.provider)?.name ?? "其他邮箱",
    enabled: a.enabled,
    state,
    paused: Boolean(pause),
    lastAt: known?.at ?? null,
    error: bad ? (known?.message ?? pause?.message ?? null) : null,
    errorKind: bad ? (known?.errorKind ?? "auth") : null,
  };
}

/** 接了几个邮箱时的总状态：都失败才算失败，只有一部分失败是 some_failed。 */
export function deriveSeveralState(active: Pick<MailboxStateView, "state">[]): MailCardState {
  const bad = active.filter((m) => m.state === "auth_failed" || m.state === "failed");
  if (bad.length && bad.length < active.length) return "some_failed";
  if (bad.length) return bad.every((m) => m.state === "auth_failed") ? "auth_failed" : "failed";
  return active.some((m) => m.state === "ok") ? "ok" : "idle";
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
  const accounts = mailAccounts();
  const labels = mailAccountLabels(accounts);
  const outcomes = await lastOutcomes(db);
  const mailboxes = accounts.map((a) => mailboxView(a, labels.get(a.id)!, outcomes.get(a.id)));
  const active = mailboxes.filter((m) => m.enabled && m.state !== "no_auth");
  const single = accounts.find((a) => a.id === active[0]?.id);
  const paused = active.length && active.every((m) => m.paused) ? mailAuthPause(active[0]!.id) : null;
  return {
    ok: true,
    mail,
    state:
      !live && active.length > 1
        ? deriveSeveralState(active)
        : deriveMailCardState({
            configured: mail.configured,
            running: Boolean(live),
            // v2.27.0：上次失败之后在设置页改过邮箱 / 授权码，就不再显示那次的失败
            lastRun: lastRun && lastRun.status === "failed" && changedSince(single, lastRun.startedAt) ? null : lastRun,
          }),
    mailboxes,
    running: live
      ? { startedAt: live.startedAt, done: live.done, total: live.total, stopRequested: live.stopRequested, mailbox: live.mailbox }
      : null,
    autoPaused: paused ? { since: paused.since } : null,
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
