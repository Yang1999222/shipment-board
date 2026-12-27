export function lockHolder(pgliteDir: string): number | null;
export function restoreSnapshotInto(
  pgliteDir: string,
  file: string,
  opts?: { password?: string | null },
): Promise<
  | { ok: true; orders: number; previous: string | null }
  | { ok: false; message: string; code?: "password_needed" | "wrong_password" }
>;
export function snapshotOffline(
  pgliteDir: string,
  outDir: string,
  label: string,
  opts?: { password?: string | null },
): Promise<string>;
export function restoreFolderInto(
  pgliteDir: string,
  from: string,
): Promise<{ ok: true; orders: number; previous: string | null } | { ok: false; message: string }>;
