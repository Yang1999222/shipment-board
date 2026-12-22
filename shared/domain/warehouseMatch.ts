const norm = (s: string) => s.trim().toLowerCase();

/** 包裹记的仓库文字（编码或名称）对应哪个仓库；对不上 null。编码优先。 */
export function matchWarehouse<T extends { code: string; name: string }>(text: string | null | undefined, list: readonly T[] | undefined): T | null {
  if (!text || !list?.length) return null;
  const t = norm(text);
  return list.find((w) => norm(w.code) === t) || list.find((w) => norm(w.name) === t) || null;
}
