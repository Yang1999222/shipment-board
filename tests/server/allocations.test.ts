import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { createMemoryDb, type AppDb } from "../../server/db/client.ts";
import { applyMigrations } from "../../server/db/migrate.ts";
import { replaceOrderAllocations } from "../../server/services/allocations.ts";
import {
  createOrder,
  getOrder,
  linkPackage,
} from "../../server/services/orders.ts";
import { packages } from "../../server/db/schema.ts";
import { eq } from "drizzle-orm";
import { fetchOrderAllocations, itemOptions, putOrderAllocations, startRows } from "../../src/lib/allocationsApi.ts";
import { fetchServerOrderDetail } from "../../src/lib/ordersApi.ts";
import { call } from "./googleFake.ts";

describe("item ↔ package allocations", () => {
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

  it("allocated quantities gate 已签收 without package-slot heuristic", async () => {
    const created = await createOrder(db, {
      platform: "Amazon.co.jp",
      orderNo: "250-ALLOC-1",
      items: [
        { name: "A", quantity: 1 },
        { name: "B", quantity: 1 },
      ],
      package: {
        carrier: "DHL",
        trackingNo: "ALLOCIN001",
        stage: "delivered",
      },
      actor: "mail_job",
    });
    const orderId = created.order!.id;
    const pkg1 = created.order!.packages![0]!.id;
    // Built from a mail: one delivered package + two items → 部分签收 without allocation/confirm.
    expect((await getOrder(db, orderId))?.status).toBe("部分签收");

    const itemIds = (await getOrder(db, orderId))!.items!.map((it) => it.id);
    expect(itemIds.length).toBe(2);

    const linked = await linkPackage(db, orderId, {
      carrier: "DHL",
      trackingNo: "ALLOCOUT001",
      stage: "delivered",
    });
    const pkg2 = linked!.id;

    // Two delivered packages cover 2 slots → 已签收 via heuristic.
    expect((await getOrder(db, orderId))?.status).toBe("已签收");

    // Force under-allocation scenario: only 1 unit allocated despite 2 pkgs.
    await db
      .update(packages)
      .set({ stage: "in_transit" })
      .where(eq(packages.id, pkg2));

    const mid = await replaceOrderAllocations(db, orderId, {
      allocations: [{ orderItemId: itemIds[0]!, packageId: pkg1, quantity: 1 }],
      actor: "test",
    });
    expect(mid.ok).toBe(true);
    // Only 1 unit allocated to delivered pkg; expected 2 → 部分签收
    expect((await getOrder(db, orderId))?.status).toBe("部分签收");

    const full = await replaceOrderAllocations(db, orderId, {
      allocations: [
        { orderItemId: itemIds[0]!, packageId: pkg1, quantity: 1 },
        { orderItemId: itemIds[1]!, packageId: pkg1, quantity: 1 },
      ],
      actor: "test",
    });
    expect(full.ok).toBe(true);
    // Both units allocated to the single delivered package → covered.
    expect((await getOrder(db, orderId))?.status).toBe("已签收");

    const over = await replaceOrderAllocations(db, orderId, {
      allocations: [
        { orderItemId: itemIds[0]!, packageId: pkg1, quantity: 2 },
      ],
      actor: "test",
    });
    expect(over.ok).toBe(false);
  });

  it("「商品分配」一载入就点保存（页面用的那几个请求）：几样商品存过的都还在；没读到就说没读到", async () => {
    const made = await createOrder(db, {
      platform: "Amazon.co.jp", orderNo: "250-ALLOC-2", actor: "test",
      items: [{ name: "DEMO 保温杯", quantity: 2 }, { name: "DEMO 台灯", quantity: 1 }, { name: "DEMO 收纳盒", quantity: 2 }],
      package: { carrier: "京东", trackingNo: "JD970000000011", stage: "in_transit" },
    });
    const [id, a] = [made.order!.id, made.order!.packages![0]!.id];
    const b = (await linkPackage(db, id, { carrier: "京东", trackingNo: "JD970000000022", stage: "in_transit" }))!.id;
    const [cup, lamp, box] = ["DEMO 保温杯", "DEMO 台灯", "DEMO 收纳盒"].map((name) => made.order!.items!.find((i) => i.name === name)!.id);
    const saved = [[cup, a, 1], [cup, b, 1], [lamp, b, 1], [box, a, 2]].map(([orderItemId, packageId, quantity]) => ({ orderItemId, packageId, quantity }) as { orderItemId: string; packageId: string; quantity: number });
    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
      const res = await call(db, init?.method ?? "GET", String(url), init?.body ? JSON.parse(String(init.body)) : undefined);
      return new Response(res.text, { status: res.status, headers: { "Content-Type": "application/json" } });
    });
    try {
      expect((await putOrderAllocations(id, saved)).ok).toBe(true);
      const load = async () => {
        const [detail, now] = await Promise.all([fetchServerOrderDetail(id), fetchOrderAllocations(id)]);
        return { now, rows: startRows(now.allocations, itemOptions(detail!.items!), detail!.packages!) };
      };
      const sort = (l: { orderItemId: string; packageId: string; quantity: number }[]) => l.map((x) => `${x.orderItemId} ${x.packageId} ${x.quantity}`).sort();
      const { rows } = await load();
      expect(sort(rows)).toEqual(sort(saved));
      expect((await putOrderAllocations(id, rows)).ok).toBe(true);
      expect(sort((await load()).now.allocations)).toEqual(sort(saved));
      vi.stubGlobal("fetch", async () => new Response("{}", { status: 500 }));
      expect(await fetchOrderAllocations(id)).toEqual({ ok: false, allocations: [] });
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
