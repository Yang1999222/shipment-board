/** mailIngest · config (split from server/services/mailIngest.ts). */
import { createHash } from "node:crypto";
import { mailboxKey } from "../mailCheckpoint.ts";
import { classifyMail } from "../../../src/domain/classify.ts";
import type { MailClassification } from "../../../src/domain/types.ts";
import { effectiveMailConfig, isReadyMailAccount, mailAccounts, type MailAccount } from "../appSettings.ts";

export type MailPublicStatus = {
  configured: boolean;
  provider: string | null;
  userMasked: string | null;
  host: string | null;
  syncLimit: number;
  hasAuthCode: boolean;
  /** Where the mail settings come from: 设置页, .env, or nowhere. */
  source: "settings" | "env" | null;
  /** v3.4.0 正在读几个邮箱（启用、授权码可用）；上面几项说的是其中第一个 */
  active: number;
};

export function maskMailUser(user?: string | null) {
  if (!user) return null;
  const at = user.indexOf("@");
  if (at <= 0) return "***";
  const local = user.slice(0, at);
  const domain = user.slice(at);
  if (local.length <= 4) return `***${domain}`;
  return `${local.slice(0, 2)}***${local.slice(-2)}${domain}`;
}

/**
 * 每个邮箱给人看的名字：打码后的地址。几个邮箱打码后一样时，后面加序号
 * （「***@qq.com（2）」），不然分不清是哪个出错。
 */
export function mailAccountLabels(accounts: Pick<MailAccount, "id" | "user">[] = mailAccounts()): Map<string, string> {
  const out = new Map<string, string>();
  const seen = new Map<string, number>();
  for (const a of accounts) {
    const masked = maskMailUser(a.user) ?? "没填地址的邮箱";
    const n = (seen.get(masked) ?? 0) + 1;
    seen.set(masked, n);
    out.set(a.id, n > 1 ? `${masked}（${n}）` : masked);
  }
  return out;
}

/**
 * 哪个邮箱收的、哪个邮箱读过哪几天，记的是这个编号。跟着地址走，不跟着设置里的那一格走：
 * 那一格换了别的地址，以前的信不会算到新地址上；删掉再加回同一个地址，还是同一个。
 */
export const mailBoxId = (a: Pick<MailAccount, "host" | "user">): string => `box-${createHash("sha256").update(mailboxKey(a.host ?? "", (a.user ?? "").trim())).digest("hex").slice(0, 16)}`;

/** 邮箱编号 → 给人看的名字 */
export function mailBoxLabels(accounts: MailAccount[] = mailAccounts()): Map<string, string> {
  const labels = mailAccountLabels(accounts);
  return new Map(accounts.map((a) => [mailBoxId(a), labels.get(a.id)!]));
}

export function mailPublicStatus(): MailPublicStatus {
  const cfg = effectiveMailConfig();
  const active = mailAccounts().filter(isReadyMailAccount).length;
  return {
    configured: active > 0,
    provider: cfg.provider,
    userMasked: maskMailUser(cfg.user),
    host: cfg.host,
    syncLimit: Number(process.env.MAIL_SYNC_LIMIT || 30) || 30,
    hasAuthCode: Boolean(cfg.authCode),
    source: cfg.source,
    active,
  };
}

export function classifySourceMail(input: {
  subject?: string | null;
  from?: string | null;
  bodyText?: string | null;
  sender?: string | null;
}): MailClassification {
  return classifyMail(input);
}
