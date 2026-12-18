import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { createMemoryDb, type AppDb } from "../../server/db/client.ts";
import { applyMigrations } from "../../server/db/migrate.ts";
import {
  commitImportBatch,
  extractImportBatchMarkers,
  latestReleasedImportBatch,
  listImportBatchesWithProvenance,
  previewSnapshotImport,
} from "../../server/services/importBatches.ts";
import {
  approveImportReconcile,
  buildImportReconcileReport,
  releaseImportCutover,
} from "../../server/services/importReconcile.ts";

describe("T13 import batch provenance", () => {
  let db: AppDb;
  let client: PGlite;

  beforeAll(async () => {
    const mem = await createMemoryDb();
    db = mem.db;
    client = mem.client;
    await applyMigrations(db);
  });

  afterAll(async () => {
    await client.close();
  });

  it("extracts cutover markers from summary JSON", () => {
    expect(
      extractImportBatchMarkers({
        releasedAt: "2026-12-03T10:00:00.000Z",
        releasedBy: "ops",
        reconciledAt: "2026-12-03T09:00:00.000Z",
      }),
    ).toEqual({
      reconciledAt: "2026-12-03T09:00:00.000Z",
      reconciledBy: null,
      releasedAt: "2026-12-03T10:00:00.000Z",
      releasedBy: "ops",
    });
    expect(extractImportBatchMarkers(null).releasedAt).toBeNull();
  });

  it("lists provenance and latestReleased after cutover", async () => {
    const preview = await previewSnapshotImport(db, { actor: "test" });
    if (!preview.ok) {
      expect(preview.message).toMatch(/快照|snapshot/i);
      return;
    }

    const committed = await commitImportBatch(db, preview.batch.id, {
      force: true,
      idempotencyKey: `t13-prov-${preview.batch.id}`,
      actor: "test",
    });
    expect(committed.ok).toBe(true);
    if (!committed.ok) return;

    const report = await buildImportReconcileReport(db, preview.batch.id);
    expect(report.ok).toBe(true);
    if (!report.ok) return;

    await approveImportReconcile(db, preview.batch.id, {
      actor: "t13",
      force: !report.report.readyToRelease,
    });
    const released = await releaseImportCutover(db, preview.batch.id, {
      actor: "t13",
      unfreeze: false,
    });
    expect(released.ok).toBe(true);
    if (!released.ok) return;

    const listed = await listImportBatchesWithProvenance(db, 20);
    const row = listed.find((b) => b.id === preview.batch.id);
    expect(row?.releasedAt).toBeTruthy();
    expect(row?.releasedBy).toBe("t13");
    expect(row?.reconciledAt).toBeTruthy();

    const latest = await latestReleasedImportBatch(db);
    expect(latest?.id).toBe(preview.batch.id);
    expect(latest?.releasedAt).toBeTruthy();
  });
});
