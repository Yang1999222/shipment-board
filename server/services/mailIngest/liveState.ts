/**
 * v2.20.0 邮件接入状态: what the mail pull is doing right now (in memory,
 * one process), the 「停止拉取」 request, and the pause on scheduled pulls
 * after the mailbox refused the login.
 *
 * The pause lives in memory on purpose: mail settings come from .env, which
 * only changes with a restart, so a restart (or a successful manual pull)
 * is exactly when trying again makes sense. Retrying a refused login every
 * few minutes only gets the mailbox locked by the provider.
 */

export type MailLive = {
  runId: string;
  startedAt: string;
  done: number;
  total: number | null;
  stopRequested: boolean;
};

let live: MailLive | null = null;
let authPause: { since: string; message: string } | null = null;

export function mailLive(): MailLive | null {
  return live ? { ...live } : null;
}

export function beginMailLive(runId: string, startedAt = new Date()) {
  live = { runId, startedAt: startedAt.toISOString(), done: 0, total: null, stopRequested: false };
}

export function setMailLiveTotal(total: number) {
  if (live) live.total = total;
}

export function tickMailLive() {
  if (live) live.done += 1;
}

export function mailStopRequested(): boolean {
  return Boolean(live?.stopRequested);
}

export function endMailLive() {
  live = null;
}

/** 「停止拉取」: the run stops after the batch it is reading. false = nothing running. */
export function requestMailStop(): boolean {
  if (!live) return false;
  live.stopRequested = true;
  return true;
}

export function mailAuthPause() {
  return authPause ? { ...authPause } : null;
}

export function setMailAuthPause(message: string | null, at = new Date()) {
  authPause = message ? { since: at.toISOString(), message } : null;
}

export type MailErrorKind = "auth" | "network" | "config" | "stopped" | "other";

export const MAIL_STOPPED_MESSAGE = "已手动停止，剩下的邮件下次拉取";

/** Kind of a stored run error (texts come from explainMailError / syncMailInbox). */
export function mailErrorKind(message: string | null | undefined): MailErrorKind | null {
  const m = String(message || "");
  if (!m) return null;
  if (m.startsWith("登录失败")) return "auth";
  if (m.startsWith("找不到邮件服务器") || m.startsWith("连不上邮件服务器")) return "network";
  if (m.startsWith("还没设置邮箱")) return "config";
  if (m === MAIL_STOPPED_MESSAGE) return "stopped";
  return "other";
}

/** Test hook. */
export function resetMailLiveState() {
  live = null;
  authPause = null;
}
