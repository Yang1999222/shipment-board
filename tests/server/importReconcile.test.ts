import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { createMemoryDb, type AppDb } from "../../server/db/client.ts";
import { applyMigrations } from "../../server/db/migrate.ts";
import {
  commitImportBatch,
  previewSnapshotImport,
} from "../../server/services/importBatches.ts";
import {
  approveImportReconcile,
  buildImportReconcileReport,
  isImportFreezeExemptPath,
  releaseImportCutover,
} from "../../server/services/importReconcile.ts";
import { isFreezeExemptPath } from "../../server/services/writeFreeze.ts";

describe("G3 import reconcile / freeze exempt", () => {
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

  it("freeze exempts import preview/commit/reconcile/release but not orders", () => {
    expect(isFreezeExemptPath("/api/import/preview", "POST")).toBe(true);
    expect(
      isFreezeExemptPath("/api/import/batches/abc/commit", "POST"),
    ).toBe(true);
    expect(
      isFreezeExemptPath("/api/import/batches/abc/reconcile", "POST"),
    ).toBe(true);
    expect(
      isFreezeExemptPath("/api/import/batches/abc/release", "POST"),
    ).toBe(true);
    expect(isFreezeExemptPath("/api/orders", "POST")).toBe(false);
    expect(isImportFreezeExemptPath("/api/import/preview", "POST")).toBe(true);
  });

  it("commit → reconcile → release records cutover markers", async () => {
    const preview = await previewSnapshotImport(db, { actor: "test" });
    if (!preview.ok) {
      expect(preview.message).toMatch(/快照|snapshot/i);
      return;
    }

    const committed = await commitImportBatch(db, preview.batch.id, {
      force: true,
      idempotencyKey: `g3-recon-${preview.batch.id}`,
      actor: "test",
    });
    expect(committed.ok).toBe(true);
    if (!committed.ok) return;

    const report = await buildImportReconcileReport(db, preview.batch.id);
    expect(report.ok).toBe(true);
    if (!report.ok) return;
    expect(report.report.inputCoverage.total).toBeGreaterThan(0);
    expect(report.report.quantityExplained).toBe(true);

    const approved = await approveImportReconcile(db, preview.batch.id, {
      actor: "test",
      force: !report.report.readyToRelease,
    });
    expect(approved.ok).toBe(true);
    if (!approved.ok) return;
    expect(approved.report.reconciledAt).toBeTruthy();

    const blocked = await releaseImportCutover(db, preview.batch.id, {
      actor: "test",
      unfreeze: false,
    });
    // Already reconciled — release should succeed.
    expect(blocked.ok).toBe(true);
    if (!blocked.ok) return;
    expect(blocked.report.releasedAt).toBeTruthy();
    expect(blocked.unfroze).toBe(false);

    const again = await buildImportReconcileReport(db, preview.batch.id);
    expect(again.ok).toBe(true);
    if (!again.ok) return;
    expect(again.report.releasedAt).toBeTruthy();
    expect(again.report.reconciledBy).toBe("test");
  });

  it("release without reconcile is blocked", async () => {
    const preview = await previewSnapshotImport(db, { actor: "test" });
    if (!preview.ok) {
      expect(preview.message).toMatch(/快照|snapshot/i);
      return;
    }
    await commitImportBatch(db, preview.batch.id, {
      force: true,
      idempotencyKey: `g3-norecon-${preview.batch.id}`,
      actor: "test",
    });
    const denied = await releaseImportCutover(db, preview.batch.id, {
      actor: "test",
      unfreeze: false,
    });
    expect(denied.ok).toBe(false);
    if (denied.ok) return;
    expect(denied.conflict).toBe("not_reconciled");
  });
});
