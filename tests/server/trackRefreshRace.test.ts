/**
 * v2.62.1: a refresh that was already asking the provider when the person
 * saved a new carrier / number must not write the old values back (the open
 * leg kept showing the old carrier).
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { PGlite } from "@electric-sql/pglite";

const hook: { during?: () => Promise<void> } = {};
vi.mock("../../scripts/providers/index.mjs", async (orig) => {
  const real = (await orig()) as Record<string, unknown>;
  return {
    ...real,
    queryWithActiveProvider: async (trackingNo: string) => {
      await hook.during?.();
      return {
        ok: true,
        provider: "mock",
        carrier: "fedex",
        status: "InTransit",
        events: [{ time: "2026-12-01T08:00:00Z", description: "Demo scan", location: "Demo City" }],
        trackingNo,
      };
    },
  };
});

const { createMemoryDb } = await import("../../server/db/client.ts");
const { applyMigrations } = await import("../../server/db/migrate.ts");
const { createOrder } = await import("../../server/services/orders.ts");
const { refreshPackageTrack } = await import("../../server/services/trackRefresh.ts");
const { listPackageLegs, setPackageTracking } = await import("../../server/services/packageLegs.ts");
const { listAuditLogs } = await import("../../server/services/auditLogs.ts");

describe("refresh racing a carrier / number change", () => {
  let db: Awaited<ReturnType<typeof createMemoryDb>>["db"];
  let client: PGlite;

  beforeAll(async () => {
    const mem = await createMemoryDb();
    db = mem.db;
    client = mem.client;
    await applyMigrations(db);
  });

  afterAll(async () => {
    hook.during = undefined;
    await client.close();
  });

  async function makePackage(orderNo: string, trackingNo: string) {
    const created = await createOrder(db, {
      platform: "Demo Shop JP",
      orderNo,
      package: { carrier: "FedEx", trackingNo, stage: "in_transit" },
    });
    return created.order!.packages![0]!.id;
  }

  it("keeps the carrier saved while the provider was answering", async () => {
    const id = await makePackage("DEMO-RACE-1", "123456789012");
    hook.during = async () => {
      await setPackageTracking(db, id, { trackingNo: "123456789012", carrier: "黑猫" });
    };
    const r = await refreshPackageTrack(db, id, { force: true });
    hook.during = undefined;
    expect(r.ok).toBe(true);
    const legs = await listPackageLegs(db, id);
    expect(legs).toHaveLength(1);
    expect(legs[0]!.carrier).toBe("黑猫（Yamato）");
    expect(legs[0]!.stage).toBe("in_transit");
  });

  it("drops results for a number replaced during the query", async () => {
    const id = await makePackage("DEMO-RACE-2", "1Z999AA10123456784");
    hook.during = async () => {
      await setPackageTracking(db, id, { trackingNo: "1234567890", carrier: "DHL" });
    };
    const r = await refreshPackageTrack(db, id, { force: true });
    hook.during = undefined;
    expect(r.inserted).toBe(0);
    const legs = await listPackageLegs(db, id);
    expect(legs[0]).toMatchObject({ carrier: "DHL", trackingNo: "1234567890" });
    const audits = await listAuditLogs(db, { objectType: "package", objectId: id, limit: 10 });
    const rows = (Array.isArray(audits) ? audits : (audits as { audits: { summary: string }[] }).audits) as { summary: string }[];
    expect(rows.some((a) => a.summary.includes("结果作废"))).toBe(true);
  });
});
