/** mailIngest · 发件人白名单（MAIL_TRUSTED_SENDERS，不设就都信）。 */
import { senderAddresses } from "../../../shared/domain/mailCompanies.ts";

function trustedSenders(): string[] {
  return String(process.env.MAIL_TRUSTED_SENDERS || "")
    .split(",")
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
}

/** 按真正的发件地址认：写了几个地址的，每一个都要在名单里。名单可以写整个地址，也可以写域名（连子域名一起算）。 */
export function isTrustedSender(from?: string | null): boolean {
  const allow = trustedSenders();
  if (!allow.length) return true;
  const sent = senderAddresses(from);
  return sent.length > 0 && sent.every(({ address, domain }) => allow.some((entry) => {
    if (entry.lastIndexOf("@") > 0) return address === entry;
    const clean = entry.replace(/^[@.]+/, "");
    return clean !== "" && (domain === clean || domain.endsWith(`.${clean}`));
  }));
}
