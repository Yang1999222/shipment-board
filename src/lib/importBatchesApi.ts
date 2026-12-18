import { boardFetch } from "./boardFetch.ts";

export type ImportBatchProvenance = {
  id: string;
  sourceKind: string;
  status: string;
  createdAt?: string;
  committedAt?: string | null;
  updatedAt?: string;
  reconciledAt: string | null;
  reconciledBy: string | null;
  releasedAt: string | null;
  releasedBy: string | null;
};

/** T13: list import batches with cutover markers (releasedAt / reconciledAt). */
export async function listImportBatchesProvenance(limit = 20): Promise<{
  ok: boolean;
  batches: ImportBatchProvenance[];
  latestReleased: ImportBatchProvenance | null;
  message?: string;
}> {
  const res = await boardFetch(
    `/api/import/batches?limit=${encodeURIComponent(String(limit))}`,
    { cache: "no-store" },
  );
  const data = (await res.json()) as {
    ok?: boolean;
    batches?: ImportBatchProvenance[];
    latestReleased?: ImportBatchProvenance | null;
    message?: string;
  };
  return {
    ok: Boolean(data.ok),
    batches: Array.isArray(data.batches) ? data.batches : [],
    latestReleased: data.latestReleased || null,
    message: data.message,
  };
}

export async function previewSnapshotImportBatch(): Promise<{
  ok: boolean;
  message?: string;
  batch?: { id: string; ledgerDigest: string; status: string };
  summary?: { create: number; matched: number; conflict: number };
  ledgerDigest?: string;
}> {
  const res = await boardFetch("/api/import/preview", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ source: "notion_snapshot" }),
  });
  return (await res.json()) as {
    ok: boolean;
    message?: string;
    batch?: { id: string; ledgerDigest: string; status: string };
    summary?: { create: number; matched: number; conflict: number };
    ledgerDigest?: string;
  };
}

export async function previewLocalPackagesImportBatch(
  packages: Array<{
    id: string;
    platform?: string;
    orderNo?: string;
    trackingNo?: string;
    carrier?: string;
    itemNote?: string;
    status?: string;
    currency?: string;
    amount?: string;
    orderedAt?: string;
    eta?: string;
  }>,
) {
  const res = await boardFetch("/api/import/preview", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ source: "local_packages", packages }),
  });
  return (await res.json()) as {
    ok: boolean;
    message?: string;
    batch?: { id: string; ledgerDigest: string; status: string };
    summary?: { create: number; matched: number; conflict: number };
    ledgerDigest?: string;
  };
}

export async function commitImportBatch(
  batchId: string,
  input?: {
    expectedLedgerDigest?: string;
    idempotencyKey?: string;
    limit?: number;
  },
): Promise<{
  ok: boolean;
  message?: string;
  conflict?: string;
  complete?: boolean;
  created?: number;
  skipped?: number;
  failed?: number;
  remaining?: number;
  idempotent?: boolean;
}> {
  const res = await boardFetch(
    `/api/import/batches/${encodeURIComponent(batchId)}/commit`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input || {}),
    },
  );
  return (await res.json()) as {
    ok: boolean;
    message?: string;
    conflict?: string;
    complete?: boolean;
    created?: number;
    skipped?: number;
    failed?: number;
    remaining?: number;
    idempotent?: boolean;
  };
}

export async function getImportReconcile(batchId: string) {
  const res = await boardFetch(
    `/api/import/batches/${encodeURIComponent(batchId)}/reconcile`,
    { cache: "no-store" },
  );
  return (await res.json()) as {
    ok: boolean;
    message?: string;
    report?: {
      readyToRelease: boolean;
      blockers: string[];
      inputCoverage: {
        total: number;
        committed: number;
        skipped: number;
        failed: number;
      };
      reconciledAt: string | null;
      releasedAt: string | null;
    };
  };
}

export async function approveImportReconcile(
  batchId: string,
  input?: { force?: boolean },
) {
  const res = await boardFetch(
    `/api/import/batches/${encodeURIComponent(batchId)}/reconcile`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input || {}),
    },
  );
  return (await res.json()) as {
    ok: boolean;
    message?: string;
    conflict?: string;
    report?: { reconciledAt: string | null; blockers: string[] };
  };
}

export async function releaseImportCutover(
  batchId: string,
  input?: { unfreeze?: boolean; force?: boolean },
) {
  const res = await boardFetch(
    `/api/import/batches/${encodeURIComponent(batchId)}/release`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ unfreeze: true, ...input }),
    },
  );
  return (await res.json()) as {
    ok: boolean;
    message?: string;
    conflict?: string;
    unfroze?: boolean;
    report?: { releasedAt: string | null };
  };
}
