import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { createMemoryDb, type AppDb } from "../../server/db/client.ts";
import { applyMigrations } from "../../server/db/migrate.ts";
import { createOrder, getOrder } from "../../server/services/orders.ts";
import { listAuditLogs } from "../../server/services/auditLogs.ts";
import {
  ingestTrackWebhook,
  refreshPackageTrack,
} from "../../server/services/trackRefresh.ts";
import { normalizeTrackWebhookBody } from "../../server/services/trackWebhookNormalize.ts";

describe("track refresh + webhook", () => {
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

  it("refreshPackageTrack inserts mock events and updates summary", async () => {
    const created = await createOrder(db, {
      platform: "Amazon.co.jp",
      orderNo: "250-TRACK-REFRESH-1",
      package: {
        carrier: "DHL",
        trackingNo: "MOCKREFRESH001",
        stage: "pending_ship",
      },
    });
    const pkgId = created.order!.packages![0]!.id;
    const first = await refreshPackageTrack(db, pkgId, {
      actor: "test",
      force: true,
    });
    expect(first.ok).toBe(true);
    expect(first.inserted).toBeGreaterThan(0);

    // force bypasses cooldown so we can assert event dedupe
    const again = await refreshPackageTrack(db, pkgId, {
      actor: "test",
      force: true,
    });
    expect(again.ok).toBe(true);
    expect(again.skippedProvider).toBeFalsy();
    expect(again.inserted).toBe(0);
    expect(again.skipped).toBeGreaterThan(0);

    const full = await getOrder(db, created.order!.id);
    expect(full?.packages[0]?.latestSummary).toBeTruthy();
    expect(full?.packageEvents?.[0]?.events.length).toBeGreaterThan(0);
  });

  it("skips provider for delivered packages unless force=true", async () => {
    process.env.TRACK_PROVIDER = "mock";
    const created = await createOrder(db, {
      platform: "Amazon.com",
      orderNo: "112-TRACK-CACHE-1",
      package: {
        carrier: "DHL",
        trackingNo: "MOCKDELIVERED001",
        stage: "delivered",
      },
    });
    const pkgId = created.order!.packages![0]!.id;

    const cached = await refreshPackageTrack(db, pkgId, { actor: "test" });
    expect(cached.ok).toBe(true);
    expect(cached.skippedProvider).toBe(true);
    expect(cached.reason).toBe("terminal_stage");
    expect(cached.inserted).toBe(0);

    const forced = await refreshPackageTrack(db, pkgId, {
      actor: "test",
      force: true,
    });
    expect(forced.ok).toBe(true);
    expect(forced.skippedProvider).toBeFalsy();
    expect((forced.inserted || 0) + (forced.skipped || 0)).toBeGreaterThan(0);
  });

  it("cooldowns repeat refreshes without force", async () => {
    process.env.TRACK_PROVIDER = "mock";
    const created = await createOrder(db, {
      platform: "Amazon.co.jp",
      orderNo: "250-TRACK-COOLDOWN-1",
      package: {
        carrier: "ECMS",
        trackingNo: "MOCKCOOLDOWN001",
        stage: "in_transit",
      },
    });
    const pkgId = created.order!.packages![0]!.id;
    const first = await refreshPackageTrack(db, pkgId, { actor: "test" });
    expect(first.ok).toBe(true);
    expect(first.skippedProvider).toBeFalsy();

    const second = await refreshPackageTrack(db, pkgId, {
      actor: "test",
      cooldownMs: 60 * 60_000,
    });
    expect(second.ok).toBe(true);
    expect(second.skippedProvider).toBe(true);
    expect(second.reason).toBe("cooldown");
  });

  it("T05: poll then webhook same fact inserts once (cross-channel dedupe)", async () => {
    process.env.TRACK_PROVIDER = "mock";
    const created = await createOrder(db, {
      platform: "Amazon.co.jp",
      orderNo: "250-T05-CROSS-1",
      package: {
        carrier: "DHL",
        trackingNo: "MOCKT05CROSS001",
        stage: "in_transit",
      },
    });
    const pkgId = created.order!.packages![0]!.id;

    const polled = await refreshPackageTrack(db, pkgId, {
      actor: "test",
      force: true,
    });
    expect(polled.ok).toBe(true);

    const fullAfterPoll = await getOrder(db, created.order!.id);
    const pollEvents =
      fullAfterPoll?.packageEvents?.find((p) => p.packageId === pkgId)
        ?.events || [];
    expect(pollEvents.length).toBeGreaterThan(0);
    const sample = pollEvents[0]!;
    const occurredIso = new Date(sample.occurredAt).toISOString();

    const webhook = await ingestTrackWebhook(db, {
      trackingNo: "MOCKT05CROSS001",
      carrier: "DHL",
      status: "运输中",
      events: [
        {
          time: occurredIso,
          // Match stored summary exactly so fingerprint equals poll path.
          description: sample.summary,
        },
      ],
    });
    expect(webhook.ok).toBe(true);
    expect(webhook.packages?.[0]?.inserted).toBe(0);
    expect(webhook.packages?.[0]?.skipped).toBeGreaterThanOrEqual(1);

    const after = await getOrder(db, created.order!.id);
    const events =
      after?.packageEvents?.find((p) => p.packageId === pkgId)?.events || [];
    expect(events.length).toBe(pollEvents.length);
  });

  it("ingestTrackWebhook writes matching package and dedupes", async () => {
    const created = await createOrder(db, {
      platform: "Buy&Ship",
      orderNo: "BS-WEBHOOK-1",
      package: {
        carrier: "SF",
        trackingNo: "SFWEBHOOK001",
        stage: "in_transit",
      },
    });
    const pkgId = created.order!.packages![0]!.id;
    const payload = {
      trackingNo: "SFWEBHOOK001",
      carrier: "SF",
      status: "运输中",
      events: [
        {
          time: "2026-11-25T02:00:00.000Z",
          description: "Webhook 测试节点",
          location: "HK",
        },
      ],
    };
    const first = await ingestTrackWebhook(db, payload);
    expect(first.ok).toBe(true);
    expect(first.matched).toBe(1);
    expect(first.packages?.[0]?.inserted).toBe(1);

    const second = await ingestTrackWebhook(db, payload);
    expect(second.ok).toBe(true);
    expect(second.packages?.[0]?.inserted).toBe(0);

    const full = await getOrder(db, created.order!.id);
    expect(full?.packages.some((p) => p.id === pkgId)).toBe(true);
    const events = full?.packageEvents?.find((p) => p.packageId === pkgId)?.events;
    expect(events?.some((e) => e.summary.includes("Webhook 测试节点"))).toBe(
      true,
    );
  });

  it("ingests Ship24 trackings[] after normalize", async () => {
    const created = await createOrder(db, {
      platform: "Amazon.com",
      orderNo: "112-SHIP24-WH-1",
      package: {
        carrier: "us-post",
        trackingNo: "9400115901047177598206",
        stage: "in_transit",
      },
    });
    const payloads = normalizeTrackWebhookBody({
      trackings: [
        {
          tracker: {
            trackerId: "tid-wh",
            trackingNumber: "9400115901047177598206",
          },
          shipment: { statusMilestone: "delivered" },
          events: [
            {
              status: "Delivered to the addressee",
              occurrenceDatetime: "2025-03-04T17:12:57.000Z",
              location: "SAN RAFAEL, CA 94901",
              courierCode: "us-post",
            },
          ],
        },
      ],
    });
    expect(payloads).toHaveLength(1);
    const result = await ingestTrackWebhook(db, payloads[0]!);
    expect(result.ok).toBe(true);
    expect(result.matched).toBe(1);
    const full = await getOrder(db, created.order!.id);
    expect(full?.packages[0]?.stage).toBe("delivered");
  });

  it("T07: warehouse webhook completes segment only — order stays 待集运", async () => {
    const created = await createOrder(db, {
      platform: "Amazon.co.jp",
      orderNo: "250-T07-WH-1",
      items: [{ name: "Watch", quantity: 1 }],
      package: {
        carrier: "Buy&Ship",
        trackingNo: "T07WAREHOUSE001",
        stage: "in_transit",
      },
      actor: "test",
    });
    const pkgId = created.order!.packages![0]!.id;

    const wh = await ingestTrackWebhook(db, {
      trackingNo: "T07WAREHOUSE001",
      carrier: "Buy&Ship",
      status: "货件已到达香港仓库",
      events: [
        {
          time: "2026-12-01T04:00:00.000Z",
          description: "货件已到达香港仓库，可进行集运操作",
          location: "HK Warehouse",
        },
      ],
    });
    expect(wh.ok).toBe(true);
    expect(wh.packages?.[0]?.inserted).toBe(1);

    const full = await getOrder(db, created.order!.id);
    expect(full?.packages.find((p) => p.id === pkgId)?.stage).toBe(
      "at_warehouse",
    );
    expect(full?.status).toBe("待集运");
    expect(full?.status).not.toBe("已签收");
  });

  it("T10: late in_transit after delivered does not regress; webhook audited", async () => {
    const created = await createOrder(db, {
      platform: "Amazon.com",
      orderNo: "112-T10-REGRESS-1",
      package: {
        carrier: "DHL",
        trackingNo: "T10DELIVERED001",
        stage: "delivered",
      },
      actor: "test",
    });
    const pkgId = created.order!.packages![0]!.id;

    const late = await ingestTrackWebhook(db, {
      trackingNo: "T10DELIVERED001",
      carrier: "DHL",
      status: "运输中",
      events: [
        {
          time: "2026-11-01T08:00:00.000Z",
          description: "旧轨迹：离开分拨中心",
          location: "Transit",
        },
      ],
    });
    expect(late.ok).toBe(true);
    expect(late.packages?.[0]?.inserted).toBe(1);

    const full = await getOrder(db, created.order!.id);
    expect(full?.packages.find((p) => p.id === pkgId)?.stage).toBe("delivered");
    const events =
      full?.packageEvents?.find((p) => p.packageId === pkgId)?.events || [];
    expect(events.some((e) => e.summary.includes("旧轨迹"))).toBe(true);

    const audits = await listAuditLogs(db, {
      action: "package.track_webhook",
      limit: 20,
    });
    expect(
      audits.some(
        (a) =>
          a.objectId === pkgId ||
          String(a.summary || "").includes("T10DELIVERED001"),
      ),
    ).toBe(true);
  });

  it("T10: at_warehouse does not regress to in_transit", async () => {
    const created = await createOrder(db, {
      platform: "Buy&Ship",
      orderNo: "BS-T10-WH-HOLD-1",
      package: {
        carrier: "SF",
        trackingNo: "T10WAREHOUSEHOLD001",
        stage: "at_warehouse",
      },
      actor: "test",
    });
    const pkgId = created.order!.packages![0]!.id;

    await ingestTrackWebhook(db, {
      trackingNo: "T10WAREHOUSEHOLD001",
      carrier: "SF",
      status: "运输中",
      events: [
        {
          time: "2026-12-02T01:00:00.000Z",
          description: "迟到的在途扫描",
        },
      ],
    });

    const full = await getOrder(db, created.order!.id);
    expect(full?.packages.find((p) => p.id === pkgId)?.stage).toBe(
      "at_warehouse",
    );
    expect(full?.status).toBe("待集运");
  });

  /** 两张单各一个包裹，单号一样，各写各的快递 */
  const pair = async (no: string, a: string, b: string) => {
    const made = [];
    for (const [i, carrier] of [a, b].entries()) made.push((await createOrder(db, { platform: "Amazon.co.jp", orderNo: `250-${no}-${i}`, package: { carrier, trackingNo: no, stage: "in_transit" }, actor: "test" })).order!);
    const [x, y] = made.map((o) => ({ orderId: o.id, id: o.packages![0]!.id, carrier: o.packages![0]!.carrier }));
    const seen = async (orderId: string) => (await getOrder(db, orderId))!;
    return { x: x!, y: y!, seen };
  };

  it.each<[string, string, string, boolean]>([
    ["SFSAMENO001", "顺丰速运", "顺丰国际", true],
    ["SFSAMENO002", "SF International", "顺丰", true],
    ["SFSAMENO003", "顺丰速运", "顺丰速运", true],
    ["SFSAMENO004", "顺丰国际", "中通快递", false],
    ["SFSAMENO005", "DHL", "DHL 转运部", false],
    ["SFSAMENO006", "UPS", "UPS（USPS 派送）", false],
  ])("单号 %s 记在两个包裹上，一个写「%s」、一个写「%s」：查一次两个都更新 = %s，写着的快递不改", async (no, a, b, same) => {
    const { x, y, seen } = await pair(no, a, b);
    const r = await refreshPackageTrack(db, x.id, { actor: "test", force: true });
    expect(r).toMatchObject({ ok: true, siblingIds: same ? [y.id] : [] });
    const [one, two] = [await seen(x.orderId), await seen(y.orderId)];
    expect(one.packageEvents![0]!.events.length).toBeGreaterThan(0);
    expect(two.packageEvents?.[0]?.events.length ?? 0).toBe(same ? one.packageEvents![0]!.events.length : 0);
    expect([one.packages[0]!.carrier, two.packages[0]!.carrier]).toEqual([x.carrier, y.carrier]);
  });

  it("推送过来写的是顺丰国际：写着「顺丰速运」的也收；别的快递的不收", async () => {
    const { x, y, seen } = await pair("SFSAMENO007", "顺丰速运", "中通快递");
    const r = await ingestTrackWebhook(db, { trackingNo: "SFSAMENO007", carrier: "sfb2c", status: "运输中", events: [{ time: "2026-12-02T01:00:00.000Z", description: "DEMO 已揽收" }] });
    expect(r).toMatchObject({ ok: true, matched: 1, packages: [{ packageId: x.id, inserted: 1 }] });
    expect((await seen(x.orderId)).packages[0]!.carrier).toBe("顺丰速运");
    expect((await seen(y.orderId)).packageEvents?.[0]?.events.length ?? 0).toBe(0);
  });
});
