/**
 * 翻页按钮上的页码（v2.2.0，设计稿「上一页 1 2 … 下一页」）：
 * 总是有第一页和最后一页，当前页前后各 `around` 页，中间断开的地方放 "…"。
 */
export function pageWindow(page: number, total: number, around = 1): (number | "…")[] {
  if (total <= 1) return total === 1 ? [1] : [];
  const want = new Set<number>([1, total]);
  for (let p = page - around; p <= page + around; p++) if (p >= 1 && p <= total) want.add(p);
  // 只缺一页时直接补上，不放 "…"
  const sorted = [...want].sort((a, b) => a - b);
  const out: (number | "…")[] = [];
  for (let i = 0; i < sorted.length; i++) {
    const p = sorted[i]!;
    const prev = sorted[i - 1];
    if (prev !== undefined && p - prev === 2) out.push(prev + 1);
    else if (prev !== undefined && p - prev > 2) out.push("…");
    out.push(p);
  }
  return out;
}
