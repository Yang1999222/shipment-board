/** Clamp page into 1..totalPages. */
export function clampPage(page: number, totalPages: number) {
  if (!Number.isFinite(page) || page < 1) return 1;
  return Math.min(page, Math.max(1, totalPages));
}

export function pageCount(totalItems: number, pageSize: number) {
  const size = Math.max(1, pageSize);
  return Math.max(1, Math.ceil(Math.max(0, totalItems) / size));
}

export function slicePage<T>(items: T[], page: number, pageSize: number) {
  const totalPages = pageCount(items.length, pageSize);
  const safe = clampPage(page, totalPages);
  const start = (safe - 1) * pageSize;
  return {
    page: safe,
    totalPages,
    slice: items.slice(start, start + pageSize),
    start,
    end: Math.min(items.length, start + pageSize),
  };
}
