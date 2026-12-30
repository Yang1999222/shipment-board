/** 「收到的邮件」（v3.15.0）接口，约定在 shared/contracts/mailInbox.ts。key 以 TRADE_KEY 开头：单子、核实队列一变就跟着重读。 */
import type { MailCoverage, MailInbox, MailInboxQuery, MailMarkDone, MailMarkInput, MailMarkUndo, MailMoved, MailSenderRule, MailSenders, MailUseful } from "../../shared/contracts/mailInbox.ts";
import { call, TRADE_KEY } from "./stockApi.ts";

/** 「收到的邮件」读过的都在这下面：让它作废，回到那一页就重读 */
export const MAIL_LIST_KEY = [...TRADE_KEY, "mail-inbox"] as const;
export const mailInboxKey = (q: MailInboxQuery) => [...MAIL_LIST_KEY, "list", q] as const;
export const MAIL_COVERAGE_KEY = [...MAIL_LIST_KEY, "coverage"] as const;
export const MAIL_SENDERS_KEY = [...MAIL_LIST_KEY, "senders"] as const;

/** said = 做完给人看的一句 */
type Said = { ok: true; said: string };
const source = (id: string) => `/api/mail/sources/${encodeURIComponent(id)}`;

export function fetchMailInbox(q: MailInboxQuery): Promise<MailInbox> {
  const p = new URLSearchParams(Object.entries(q).flatMap(([k, v]) => (v === undefined || v === "" ? [] : [[k, String(v)]])));
  return call(`/api/mail/inbox${p.size ? `?${p}` : ""}`);
}
export const fetchMailCoverage = () => call<MailCoverage>("/api/mail/coverage").then((r) => r.mailboxes);
export const markMails = (body: MailMarkInput) => call<MailMarkDone>("/api/mail/marks", "POST", body);
export const undoMailMarks = (undo: MailMarkUndo) => call<Said>("/api/mail/marks/undo", "POST", undo);

/** 「这封有用」「再读一次」：回邮箱把这一封重读一遍。邮箱里没有了（gone）、登不上邮箱（mailbox）都是正常的回答，不抛错。 */
export async function readMailAgain(id: string): Promise<MailUseful> {
  try {
    return await call<Extract<MailUseful, { ok: true }>>(`${source(id)}/useful`, "POST");
  } catch (e) {
    const told = (e as { body?: Partial<Extract<MailUseful, { ok: false }>> | null }).body;
    if (told?.code && told.message) return { ok: false, code: told.code, message: told.message };
    throw e;
  }
}
/** 「认错了」：把信归到 orderId 那一单 */
export const moveMail = (id: string, orderId: string) => call<MailMoved>(`${source(id)}/move`, "POST", { orderId });

export const fetchMailSenders = () => call<MailSenders>("/api/mail/senders").then((r) => r.senders);
export const rememberMailSender = (mailId: string, rule: MailSenderRule["rule"]) => call<Said>("/api/mail/senders", "POST", { mailId, rule });
export const forgetMailSender = (address: string) => call<Said>("/api/mail/senders", "DELETE", { address });
