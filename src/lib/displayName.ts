/** Reject email-body fragments wrongly captured as product titles. */
export function isPlausibleItemName(name: string): boolean {
  const n = name.trim();
  // Amazon JP / long marketplace titles can exceed 200 chars
  if (n.length < 2 || n.length > 320) return false;
  if (/^[，。,.、；;!！?？\s]/.test(n)) return false;
  // Mid-sentence Chinese fragments (parser cut the real subject).
  if (/^(后|因此|所以|另外|此外|在这种情况下)[，,]/.test(n)) return false;
  if (
    /拒收包裹|退回仓库|退款金额|欢迎随时联系|如有其他问题|个人原因退货|更改付款方式|合作伙伴积分|不足以支付该订单/.test(
      n,
    )
  ) {
    return false;
  }
  // 「Ordered 3 items」：只写了几件
  if (/^\d{1,3} items?$/i.test(n)) return false;
  // 退货、退款信里「商品」「item(s)」后面的半句话，以前当成商品名存下来过：不认，来了真的名字就能换掉
  if (/^(?:\(s\)\s*|s\s+)?(?:(?:listed )?(?:below|above)\s*(?:[,.;:]|$)|within \d+ days)|\b(?:issue|process) (?:you )?(?:a|an|the|your) (?:full |partial )?refund\b|^を|^の到着後|^(?:签收|收到|退回)后/i.test(n)) return false;
  // Common Amazon notification subjects mistaken for item names.
  if (
    /^(Did your recent Amazon|Payment declined|Update your payment|Your Amazon\.com order)/i.test(
      n,
    )
  ) {
    return false;
  }
  // Multiple *sentence* terminators → body prose, not a product name.
  // Ignore mid-token dots (Acme.Net, Wi-Fi 6, 2.5G Ports).
  const sentenceEnds = n.match(/[。！？!?]|[.]\s+|[.]$/g);
  if (sentenceEnds && sentenceEnds.length >= 2) return false;
  return true;
}

export function sanitizeDisplayName(
  name: string | null | undefined,
  fallback: string,
): string {
  const raw = (name || "").trim();
  if (raw && isPlausibleItemName(raw)) return raw;
  return fallback;
}
