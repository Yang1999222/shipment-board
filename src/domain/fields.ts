import type { FieldPatch } from "./types.ts";

function isEmpty(value: unknown): boolean {
  if (value === null || value === undefined) return true;
  if (typeof value === "string") return value.trim() === "";
  return false;
}

function sameValue(a: unknown, b: unknown): boolean {
  if (isEmpty(a) && isEmpty(b)) return true;
  return String(a ?? "").trim() === String(b ?? "").trim();
}

/** Per-field human lock metadata (ARCHITECTURE_PLAN §5.4 / T11). */
export type FieldLockMeta = {
  locked: true;
  lockedAt: string;
  lockedBy: string;
  /** Optional reason / source of the lock. */
  reason?: string;
};

export type FieldLocks = Record<string, FieldLockMeta>;

export type FieldConflict = {
  field: string;
  current: unknown;
  incoming: unknown;
  reason: "locked";
};

export type MergeFieldsResult<T extends FieldPatch> = {
  merged: T;
  applied: string[];
  skippedLocked: string[];
  conflicts: FieldConflict[];
};

/**
 * Empty / missing incoming values must not overwrite existing valid fields.
 * Non-empty incoming values replace existing ones.
 */
export function mergeFields<T extends FieldPatch>(
  existing: T,
  incoming: FieldPatch,
): T {
  return mergeFieldsWithLocks(existing, incoming).merged;
}

/**
 * Merge with field-level human locks. Locked fields keep current values;
 * differing auto incoming values are reported as conflicts (candidates).
 */
export function mergeFieldsWithLocks<T extends FieldPatch>(
  existing: T,
  incoming: FieldPatch,
  locks: FieldLocks = {},
): MergeFieldsResult<T> {
  const out: FieldPatch = { ...existing };
  const applied: string[] = [];
  const skippedLocked: string[] = [];
  const conflicts: FieldConflict[] = [];

  for (const [key, value] of Object.entries(incoming)) {
    if (isEmpty(value)) continue;
    const lock = locks[key];
    if (lock?.locked) {
      skippedLocked.push(key);
      if (!sameValue(existing[key], value)) {
        conflicts.push({
          field: key,
          current: existing[key],
          incoming: value,
          reason: "locked",
        });
      }
      continue;
    }
    out[key] = value;
    applied.push(key);
  }

  return {
    merged: out as T,
    applied,
    skippedLocked,
    conflicts,
  };
}

export function isFieldLocked(
  locks: FieldLocks | null | undefined,
  field: string,
): boolean {
  return Boolean(locks?.[field]?.locked);
}

/** Mark listed fields as human-locked (does not change values). */
export function lockFields(
  locks: FieldLocks | null | undefined,
  fields: string[],
  meta: { lockedBy: string; lockedAt?: string; reason?: string },
): FieldLocks {
  const next: FieldLocks = { ...(locks || {}) };
  const lockedAt = meta.lockedAt || new Date().toISOString();
  for (const field of fields) {
    if (!field) continue;
    next[field] = {
      locked: true,
      lockedAt,
      lockedBy: meta.lockedBy,
      reason: meta.reason,
    };
  }
  return next;
}

/** Remove locks for listed fields (auditable unlock). */
export function unlockFields(
  locks: FieldLocks | null | undefined,
  fields: string[],
): FieldLocks {
  const next: FieldLocks = { ...(locks || {}) };
  for (const field of fields) {
    delete next[field];
  }
  return next;
}
