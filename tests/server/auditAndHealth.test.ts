import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { createMemoryDb, type AppDb } from "../../server/db/client.ts";
import { applyMigrations } from "../../server/db/migrate.ts";
import { createOrder } from "../../server/services/orders.ts";
import { listAuditLogs } from "../../server/services/auditLogs.ts";
import {
  getMinimalHealth,
  getOpsHealth,
} from "../../server/services/boardHealth.ts";
import { refreshPackageTrack } from "../../server/services/trackRefresh.ts";

describe("audit list + board health", () => {
  let db: AppDb;
  let client: PGlite;

  beforeAll(async () => {
    process.env.TRACK_PROVIDER = "mock";
    const mem = await createMemoryDb();
    db = mem.db;
    client = mem.client;
    await applyMigrations(db);
  });

  afterAll(async () => {
    await client.close();
  });

  it("lists audit rows after a track refresh", async () => {
    const created = await createOrder(db, {
      platform: "Amazon.co.jp",
      orderNo: "250-AUDIT-1",
      package: {
        carrier: "DHL",
        trackingNo: "MOCKAUDIT001",
        stage: "pending_ship",
      },
    });
    const pkgId = created.order!.packages![0]!.id;
    await refreshPackageTrack(db, pkgId, { actor: "test", force: true });

    const audits = await listAuditLogs(db, {
      action: "package.track_refresh",
      limit: 10,
    });
    expect(audits.length).toBeGreaterThan(0);
    expect(audits[0]!.action).toBe("package.track_refresh");
    expect(audits[0]!.summary).toMatch(/轨迹刷新/);
  });

  it("keeps anonymous health minimal", async () => {
    const health = await getMinimalHealth(db);
    expect(health.ok).toBe(true);
    expect(health).toHaveProperty("authRequired");
    expect(health).not.toHaveProperty("dataDir");
    expect(health).not.toHaveProperty("provider");
    expect(health).not.toHaveProperty("sync");
    expect(health).not.toHaveProperty("auditCount");
  });

  it("returns ops health without secret values", async () => {
    const health = await getOpsHealth(db);
    expect(health.ok).toBe(true);
    expect(health.db).toBe("ok");
    expect(health.provider.activeProvider).toBeTruthy();
    expect(health.sync).toBeTruthy();
    expect(typeof health.auditCount).toBe("number");
    expect(health.auditCount).toBeGreaterThan(0);
    expect(health).not.toHaveProperty("dataDir");
    const env = health.provider.configuredEnv as Record<
      string,
      { present?: boolean } | string
    >;
    for (const v of Object.values(env)) {
      if (v && typeof v === "object") {
        expect(v).toHaveProperty("present");
        expect(v).not.toHaveProperty("hint");
        expect(v).not.toHaveProperty("value");
      }
    }
  });
});
