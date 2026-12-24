/** 处理过的转运费记在来信上的记号：「包裹编号,包裹编号|金额|币种」。同一笔的另一封信靠它认，所以包裹编号都排好序再拼。 */
export const feeKey = (packageIds: readonly string[], amount: number | string, currency: string | null) => `${[...packageIds].sort().join(",")}|${amount}|${currency}`;

/** 合并订单时包裹换了编号，记号里的跟着换；别的文字原样返回。 */
export function swapFeeKey(text: string, map: ReadonlyMap<string, string | null>): string {
  const [packages = "", amount, currency, ...rest] = text.split("|");
  const ids = packages.split(",");
  if (amount === undefined || currency === undefined || rest.length || !ids.some((id) => map.has(id))) return text;
  const now = [...new Set(ids.flatMap((id) => (map.has(id) ? (map.get(id) ?? []) : id)))];
  return now.length ? feeKey(now, amount, currency) : text;
}
