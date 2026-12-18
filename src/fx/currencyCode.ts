/** Shared by the server (order → CNY) and the page (bill display). */
/** Normalise free-text currency to an ISO code (orders from mail say "円", "¥", "RMB" …). */
export function normalizeCurrency(raw: string | null | undefined): string | null {
  const s = String(raw || "").trim();
  if (!s) return null;
  const up = s.toUpperCase();
  if (/^[A-Z]{3}$/.test(up)) return up === "RMB" ? "CNY" : up;
  const map: [RegExp, string][] = [
    [/^(人民币|元|RMB|CN¥|￥)$/i, "CNY"],
    [/^(日元|日币|円|JP¥)$/i, "JPY"],
    [/^(美元|美金|US\$|\$)$/i, "USD"],
    [/^(欧元|€)$/i, "EUR"],
    [/^(港币|港元|HK\$)$/i, "HKD"],
    [/^(韩元|₩)$/i, "KRW"],
    [/^(英镑|£)$/i, "GBP"],
    [/^(新台币|台币|NT\$)$/i, "TWD"],
  ];
  for (const [re, code] of map) if (re.test(s)) return code;
  return null;
}
