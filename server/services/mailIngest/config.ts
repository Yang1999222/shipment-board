/** mailIngest · config (split from server/services/mailIngest.ts). */
import { classifyMail } from "../../../src/domain/classify.ts";
import type { MailClassification } from "../../../src/domain/types.ts";
import { effectiveMailConfig } from "../appSettings.ts";

export type MailPublicStatus = {
  configured: boolean;
  provider: string | null;
  userMasked: string | null;
  host: string | null;
  syncLimit: number;
  hasAuthCode: boolean;
  /** Where the mail settings come from: 设置页, .env, or nowhere. */
  source: "settings" | "env" | null;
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

export function mailPublicStatus(): MailPublicStatus {
  const cfg = effectiveMailConfig();
  return {
    configured: Boolean(cfg.provider && cfg.user && cfg.authCode && cfg.host),
    provider: cfg.provider,
    userMasked: maskMailUser(cfg.user),
    host: cfg.host,
    syncLimit: Number(process.env.MAIL_SYNC_LIMIT || 30) || 30,
    hasAuthCode: Boolean(cfg.authCode),
    source: cfg.source,
  };
}

export function classifySourceMail(input: {
  subject?: string | null;
  from?: string | null;
  bodyText?: string | null;
}): MailClassification {
  return classifyMail(input);
}
