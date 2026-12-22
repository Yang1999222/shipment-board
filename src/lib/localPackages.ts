/**
 * Old browser-only drafts (localStorage "wuliu-local-packages-v1").
 *
 * Since 方案 13 the board writes only to the server ledger. Drafts made before
 * that are a read-only archive: LocalDraftsBar (录入与运维) imports them into the server
 * once and marks them imported here. Nothing creates or edits drafts anymore.
 */
import type { FilterTag, Tone } from "../types.ts";

const STORAGE_KEY = "wuliu-local-packages-v1";

export type LocalPackage = {
  id: string;
  trackingNo: string;
  /** Extra waybills on the same package (MVP: stored, primary is trackingNo). */
  altTrackingNos?: string[];
  itemNote: string;
  carrier: string;
  status: string;
  tone: Tone;
  filterTag: FilterTag;
  pct: number;
  latest: string;
  events: { time: string; description: string }[];
  platform?: string;
  orderNo?: string;
  orderedAt?: string;
  currency?: string;
  amount?: string;
  eta?: string;
  sourcePasteId?: string;
  lastQueriedAt?: string;
  lastQueryMessage?: string;
  lastQueryProvider?: string;
  createdAt: string;
  updatedAt: string;
  /** Set once the draft is in the server ledger (created or already there). */
  importedAt?: string;
};

function readAll(): LocalPackage[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as LocalPackage[];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

/** Every archived draft, newest first (imported ones included). */
export function listLocalPackages(): LocalPackage[] {
  return readAll().sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : -1));
}

/** Drafts not yet in the server ledger. */
export function listPendingLocalPackages(): LocalPackage[] {
  return listLocalPackages().filter((p) => !p.importedAt);
}

/** The only write left: record which drafts are now in the server ledger. */
export function markLocalPackagesImported(
  ids: Iterable<string>,
  at = new Date().toISOString(),
): number {
  const wanted = new Set(ids);
  if (!wanted.size) return 0;
  const list = readAll();
  let changed = 0;
  for (const p of list) {
    if (wanted.has(p.id) && !p.importedAt) {
      p.importedAt = at;
      changed++;
    }
  }
  if (changed) {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(list));
    } catch {
      /* quota: the import itself already succeeded on the server */
    }
  }
  return changed;
}
