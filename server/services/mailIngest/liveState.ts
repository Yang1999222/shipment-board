/**
 * v2.20.0 邮件接入状态: what the mail pull is doing right now (in memory,
 * one process), the 「停止拉取」 request, and the pause on scheduled pulls
 * after a mailbox refused the login.
 *
 * v3.4.0: each mailbox pauses on its own (by mailbox id); the others go on.
 *
 * The pause lives in memory on purpose: a restart, a successful manual pull
 * or saving the mailbox again is exactly when trying again makes sense.
 * Retrying a refused login every few minutes only gets the mailbox locked by
 * the provider.
 */

export type MailLive = {
  runId: string;
  startedAt: string;
  done: number;
  total: number | null;
  stopRequested: boolean;
  /** v3.4.0 正在读第几个邮箱；只有一个时为 null */
  mailbox: { id: string; label: string; index: number; count: number } | null;
};

let live: MailLive | null = null;
const authPauses = new Map<string, { since: string; message: string }>();

export function mailLive(): MailLive | null {
  return live ? { ...live } : null;
}

export function beginMailLive(runId: string, startedAt = new Date()) {
  live = { runId, startedAt: startedAt.toISOString(), done: 0, total: null, stopRequested: false, mailbox: null };
}

/** 换到下一个邮箱：进度从头算。 */
export function setMailLiveMailbox(mailbox: MailLive["mailbox"]) {
  if (!live) return;
  live.mailbox = mailbox;
  live.done = 0;
  live.total = null;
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

export function mailAuthPause(mailboxId: string) {
  const p = authPauses.get(mailboxId);
  return p ? { ...p } : null;
}

/** message = null 解除暂停 */
export function setMailAuthPause(mailboxId: string, message: string | null, at = new Date()) {
  if (message) authPauses.set(mailboxId, { since: at.toISOString(), message });
  else authPauses.delete(mailboxId);
}

export type MailErrorKind = "auth" | "network" | "config" | "stopped" | "other";

export const MAIL_STOPPED_MESSAGE = "已手动停止，剩下的邮件下次拉取";

/** 好几个邮箱时，每条错误前面带着是哪个邮箱：「ab***yz@qq.com：登录失败…」 */
const LABEL_PREFIX = /^(?=[^\s：]*?@[^\s：])[^\s：]+：/;

/** Kind of a stored run error (texts come from explainMailError / syncMailInbox). */
export function mailErrorKind(message: string | null | undefined): MailErrorKind | null {
  const m = String(message || "").replace(LABEL_PREFIX, "");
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
  authPauses.clear();
}
