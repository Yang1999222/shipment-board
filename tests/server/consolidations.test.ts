import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { createMemoryDb, type AppDb } from "../../server/db/client.ts";
import { applyMigrations } from "../../server/db/migrate.ts";
import {
  createSplit,
} from "../../server/services/consolidations.ts";
import { createConsolidation } from "./helpers/legacyConsolidation.ts";
import {
  createOrder,
  getOrder,
  linkPackage,
} from "../../server/services/orders.ts";
import { packages } from "../../server/db/schema.ts";
import { eq } from "drizzle-orm";

describe("T09 consolidations service", () => {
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

  it("合箱后入库仓签收不挡最终交付；outbound delivered → 已签收", async () => {
    const created = await createOrder(db, {
      platform: "Amazon.co.jp",
      orderNo: "250-T09-CONSOL-1",
      items: [
        { name: "A", quantity: 1 },
        { name: "B", quantity: 1 },
      ],
      package: {
        carrier: "Buy&Ship",
        trackingNo: "T09IN001",
        stage: "at_warehouse",
      },
      actor: "test",
    });
    const orderId = created.order!.id;
    const inbound1 = created.order!.packages![0]!.id;

    const linked = await linkPackage(db, orderId, {
      carrier: "Buy&Ship",
      trackingNo: "T09IN002",
      stage: "at_warehouse",
    });
    expect(linked?.id).toBeTruthy();
    const inbound2 = linked!.id;

    // Two warehouse packages, two item units → still open (待集运), not 已签收.
    let mid = await getOrder(db, orderId);
    expect(mid?.status).toBe("待集运");

    const consol = await createConsolidation(db, {
      inboundPackageIds: [inbound1, inbound2],
      outbound: {
        carrier: "SF",
        trackingNo: "T09OUT001",
        stage: "delivered",
      },
      forwarder: "Buy&Ship",
      consolidationNo: "BS-T09-1",
      actor: "test",
    });
    expect(consol.ok).toBe(true);
    if (!consol.ok) return;

    const full = await getOrder(db, orderId);
    expect(full?.status).toBe("已签收");
    expect(full?.packages.length).toBe(3);

    const out = full?.packages.find((p) => p.id === consol.outboundPackageId);
    expect(out?.stage).toBe("delivered");
    const stillWh = full?.packages.filter((p) =>
      [inbound1, inbound2].includes(p.id),
    );
    expect(stillWh?.every((p) => p.stage === "at_warehouse")).toBe(true);
  });

  it("多单合箱：不等件数时共享 outbound 槽位按全图 inbound 计", async () => {
    const heavy = await createOrder(db, {
      platform: "Amazon.co.jp",
      orderNo: "250-T09-HEAVY-1",
      items: [
        { name: "H1", quantity: 1 },
        { name: "H2", quantity: 1 },
      ],
      package: {
        carrier: "BS",
        trackingNo: "T09HEAVY001",
        stage: "at_warehouse",
      },
      actor: "test",
    });
    const light = await createOrder(db, {
      platform: "Amazon.com",
      orderNo: "112-T09-LIGHT-1",
      items: [{ name: "L1", quantity: 1 }],
      package: {
        carrier: "BS",
        trackingNo: "T09LIGHT001",
        stage: "at_warehouse",
      },
      actor: "test",
    });
    const consol = await createConsolidation(db, {
      inboundPackageIds: [
        heavy.order!.packages![0]!.id,
        light.order!.packages![0]!.id,
      ],
      outbound: {
        carrier: "SF",
        trackingNo: "T09HEAVYOUT",
        stage: "delivered",
      },
      actor: "test",
    });
    expect(consol.ok).toBe(true);
    expect((await getOrder(db, heavy.order!.id))?.status).toBe("已签收");
    expect((await getOrder(db, light.order!.id))?.status).toBe("已签收");
  });

  it("多单合箱：两单入库 + 一出库，各单按 outbound 覆盖", async () => {
    const a = await createOrder(db, {
      platform: "Amazon.co.jp",
      orderNo: "250-T09-A-1",
      items: [{ name: "A", quantity: 1 }],
      package: {
        carrier: "BS",
        trackingNo: "T09MA001",
        stage: "at_warehouse",
      },
      actor: "test",
    });
    const b = await createOrder(db, {
      platform: "Amazon.com",
      orderNo: "112-T09-B-1",
      items: [{ name: "B", quantity: 1 }],
      package: {
        carrier: "BS",
        trackingNo: "T09MB001",
        stage: "at_warehouse",
      },
      actor: "test",
    });
    const inA = a.order!.packages![0]!.id;
    const inB = b.order!.packages![0]!.id;

    const consol = await createConsolidation(db, {
      inboundPackageIds: [inA, inB],
      outbound: {
        carrier: "SF",
        trackingNo: "T09MOUT001",
        stage: "delivered",
      },
      actor: "test",
    });
    expect(consol.ok).toBe(true);
    if (!consol.ok) return;
    expect(consol.orderIds.sort()).toEqual(
      [a.order!.id, b.order!.id].sort(),
    );

    expect((await getOrder(db, a.order!.id))?.status).toBe("已签收");
    expect((await getOrder(db, b.order!.id))?.status).toBe("已签收");

    const [outRow] = await db
      .select()
      .from(packages)
      .where(eq(packages.id, consol.outboundPackageId));
    expect(outRow?.trackingNo).toBe("T09MOUT001");
  });

  it("拆箱后母件不挡最终交付；两出库件全签收 → 已签收", async () => {
    const created = await createOrder(db, {
      platform: "Amazon.co.jp",
      orderNo: "250-T09-SPLIT-1",
      items: [
        { name: "A", quantity: 1 },
        { name: "B", quantity: 1 },
      ],
      package: {
        carrier: "Amazon",
        trackingNo: "T09PARENT001",
        stage: "at_warehouse",
      },
      actor: "test",
    });
    const orderId = created.order!.id;
    const parentId = created.order!.packages![0]!.id;

    expect((await getOrder(db, orderId))?.status).toBe("待集运");

    const split = await createSplit(db, {
      parentPackageId: parentId,
      parts: [
        { carrier: "SF", trackingNo: "T09SA001", stage: "delivered" },
        { carrier: "SF", trackingNo: "T09SB001", stage: "delivered" },
      ],
      actor: "test",
    });
    expect(split.ok).toBe(true);
    if (!split.ok) return;
    expect(split.outboundPackageIds.length).toBe(2);

    const full = await getOrder(db, orderId);
    expect(full?.status).toBe("已签收");
    expect(full?.packages.length).toBe(3);
    const parent = full?.packages.find((p) => p.id === parentId);
    expect(parent?.stage).toBe("at_warehouse");
  });
});
