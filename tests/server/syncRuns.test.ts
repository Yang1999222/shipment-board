import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { createMemoryDb, type AppDb } from "../../server/db/client.ts";
import { applyMigrations } from "../../server/db/migrate.ts";
import { createOrder } from "../../server/services/orders.ts";
import { pollActivePackages } from "../../server/services/trackRefresh.ts";
import {
  deriveRunStatus,
  latestSyncRun,
  withSyncLock,
} from "../../server/services/syncRuns.ts";
import { syncRuns } from "../../server/db/schema.ts";
import { eq } from "drizzle-orm";

describe("syncRuns helpers", () => {
  it("derives ok / partial / failed", () => {
    expect(deriveRunStatus({ synced: 2, failed: 0 })).toBe("ok");
    expect(deriveRunStatus({ synced: 1, failed: 1 })).toBe("partial");
    expect(deriveRunStatus({ synced: 0, failed: 2 })).toBe("failed");
  });

  it("serializes overlapping locks", async () => {
    const order: number[] = [];
    await Promise.all([
      withSyncLock("t", async () => {
        order.push(1);
        await new Promise((r) => setTimeout(r, 30));
        order.push(2);
      }),
      withSyncLock("t", async () => {
        order.push(3);
      }),
    ]);
    expect(order).toEqual([1, 2, 3]);
  });
});

describe("track poll writes sync_runs", () => {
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

  it("records a finished track_poll run", async () => {
    await createOrder(db, {
      platform: "Mock",
      orderNo: "POLL-RUN-1",
      status: "运输中",
      items: [{ name: "Poll Run" }],
      package: { carrier: "mock", trackingNo: "MOCKPOLL001" },
      actor: "test",
    });

    const summary = await pollActivePackages(db, {
      mode: "manual",
      actor: "test",
    });
    expect(summary.runId).toBeTruthy();
    expect(["ok", "partial", "failed"]).toContain(summary.runStatus);

    const [row] = await db
      .select()
      .from(syncRuns)
      .where(eq(syncRuns.id, summary.runId!));
    expect(row?.kind).toBe("track_poll");
    expect(row?.status).not.toBe("running");
    expect(row?.finishedAt).toBeTruthy();

    const latest = await latestSyncRun(db, "track_poll");
    expect(latest?.id).toBe(summary.runId);
  });
});
