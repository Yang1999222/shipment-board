/** mailIngest · 发件人白名单（MAIL_TRUSTED_SENDERS，不设就都信）。 */
function trustedSenders(): string[] {
  return String(process.env.MAIL_TRUSTED_SENDERS || "")
    .split(",")
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
}

function extractSenderAddress(from?: string | null): string {
  if (!from) return "";
  const angle = /(?<!<[^>]*?)<([^>]+)>/.exec(from);
  return (angle ? angle[1]! : from).trim().toLowerCase();
}

export function isTrustedSender(from?: string | null): boolean {
  const allow = trustedSenders();
  if (!allow.length) return true;
  const addr = extractSenderAddress(from);
  if (!addr) return false;
  const at = addr.lastIndexOf("@");
  const domain = at >= 0 ? addr.slice(at + 1) : "";
  return allow.some((entry) => {
    if (entry.includes("@")) return addr === entry;
    const clean = entry.replace(/^@/, "").replace(/^\./, "");
    return domain === clean || domain.endsWith(`.${clean}`);
  });
}
