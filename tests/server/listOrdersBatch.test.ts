/**
 * listOrders loads packages and items for all orders in batched queries
 * (no per-order round trips). It must return exactly what getOrder returns
 * per order, keep the updatedAt-desc order, and honour status/platform filters.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { createMemoryDb, type AppDb } from "../../server/db/client.ts";
import { applyMigrations } from "../../server/db/migrate.ts";
import {
  appendPackageEvent,
  createOrder,
  getOrder,
  linkPackage,
  listOrders,
} from "../../server/services/orders.ts";

const byId = <T extends { id: string }>(rows: T[]) =>
  [...rows].sort((a, b) => a.id.localeCompare(b.id));

describe("listOrders batching", () => {
  let db: AppDb;
  let client: PGlite;
  const ids: string[] = [];

  beforeAll(async () => {
    const mem = await createMemoryDb();
    db = mem.db;
    client = mem.client;
    await applyMigrations(db);
    for (let i = 0; i < 6; i++) {
      const res = await createOrder(db, {
        platform: i % 2 ? "Mercari" : "Amazon.co.jp",
        orderNo: `BATCH-${i}`,
        items: Array.from({ length: (i % 3) + 1 }, (_, k) => ({ name: `item ${i}-${k}` })),
        package: i === 5 ? undefined : { carrier: "JP", trackingNo: `BATCHTRK${i}`, stage: "in_transit" },
      });
      const order = res.order!;
      ids.push(order.id);
      if (i % 2 === 0) {
        await linkPackage(db, order.id, { carrier: "UPS", trackingNo: `BATCHTRK${i}-2`, stage: "delivered" });
      }
    }
  });

  afterAll(async () => {
    await client.close();
  });

  it("matches getOrder for every order (items, packages)", async () => {
    const rows = await listOrders(db);
    expect(rows).toHaveLength(6);
    for (const row of rows) {
      const one = await getOrder(db, row.id);
      expect(byId(row.items)).toEqual(byId(one!.items));
      expect(byId(row.packages).map((p) => p.id)).toEqual(
        byId(one!.packages).map((p) => p.id),
      );
    }
    const noPkg = rows.find((r) => r.orderNo === "BATCH-5")!;
    expect(noPkg.packages).toEqual([]);
    expect(rows.find((r) => r.orderNo === "BATCH-2")!.packages).toHaveLength(2);
    expect(rows.find((r) => r.orderNo === "BATCH-2")!.items).toHaveLength(3);
  });

  it("keeps updatedAt-desc order", async () => {
    const rows = await listOrders(db);
    const times = rows.map((r) => new Date(r.updatedAt).getTime());
    expect([...times].sort((a, b) => b - a)).toEqual(times);
  });

  it("lastEventAt is the max occurredAt, not the last written", async () => {
    const order = (await listOrders(db)).find((r) => r.orderNo === "BATCH-1")!;
    const pkgId = order.packages[0]!.id;
    await appendPackageEvent(db, pkgId, { occurredAt: "2026-11-20T00:00:00.000Z", summary: "新" });
    await appendPackageEvent(db, pkgId, { occurredAt: "2026-11-01T00:00:00.000Z", summary: "补录旧节点" });
    const again = (await listOrders(db)).find((r) => r.id === order.id)!;
    expect(again.packages[0]!.lastEventAt).toBe("2026-11-20T00:00:00.000Z");
  });

  it("filters scope packages and items to the matching orders", async () => {
    const rows = await listOrders(db, { platform: "Mercari" });
    expect(rows.map((r) => r.orderNo).sort()).toEqual(["BATCH-1", "BATCH-3", "BATCH-5"]);
    for (const row of rows) {
      for (const item of row.items) expect(item.orderId).toBe(row.id);
    }
    expect(await listOrders(db, { platform: "nope" })).toEqual([]);
  });

  it("board view (v1.9.2; fxRate since v2.3.0): same orders, only the columns the page declares", async () => {
    const full = byId(await listOrders(db));
    const board = byId(await listOrders(db, undefined, "board"));
    expect(board.map((o) => o.id)).toEqual(full.map((o) => o.id));
    const ORDER_KEYS = [
      "accountKey", "amount", "amountCny", "categoryId", "createdAt", "currency", "expectedDeliveryDate", "fieldLocks",
      "fulfillmentConfirmedAt", "fulfillmentConfirmedBy", "fxRate", "id", "items", "latestSummary", "mergeKey", "notes",
      "orderNo", "orderedAt", "packages", "platform", "remark", "rowVersion", "status", "tagIds", "updatedAt",
    ];
    const PACKAGE_KEYS = ["carrier", "expectedDeliveryDate", "id", "lastEventAt", "latestSummary", "stage", "trackingNo", "trackingSince"];
    for (let i = 0; i < full.length; i++) {
      const b = board[i] as Record<string, unknown>;
      const f = full[i] as Record<string, unknown>;
      expect(Object.keys(b).sort()).toEqual(ORDER_KEYS);
      // every kept field has exactly the full view's value
      for (const k of ORDER_KEYS) if (k !== "items" && k !== "packages") expect(b[k]).toEqual(f[k]);
      expect(byId(board[i].items)).toEqual(byId(full[i].items).map((it) => ({ id: it.id, name: it.name, quantity: it.quantity })));
      const bp = byId(board[i].packages) as Record<string, unknown>[];
      const fp = byId(full[i].packages) as Record<string, unknown>[];
      expect(bp.map((p) => Object.keys(p).sort())).toEqual(bp.map(() => PACKAGE_KEYS));
      bp.forEach((p, j) => PACKAGE_KEYS.forEach((k) => expect(p[k]).toEqual(fp[j][k])));
    }
    // filters work the same
    expect((await listOrders(db, { platform: "Mercari" }, "board")).map((o) => o.id).sort()).toEqual(
      (await listOrders(db, { platform: "Mercari" })).map((o) => o.id).sort(),
    );
  });
});
