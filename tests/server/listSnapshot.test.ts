/**
 * v2.1.0：看板订单列表写入后只重查变了的订单。每一步都和整张重查的结果逐字比对。
 */
import { sql } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import { createMemoryDb, type AppDb } from "../../server/db/client.ts";
import { applyMigrations } from "../../server/db/migrate.ts";
import { saveLiveRates } from "../../server/services/fxRates.ts";
import {
  appendPackageEvent,
  completePackage,
  createOrder,
  linkPackage,
  setOrderRemark,
  unlinkPackageFromOrder,
} from "../../server/services/orders.ts";
import { listOrders } from "../../server/services/orders/queries.ts";
import {
  boardOrderListJson,
  dropListSnapshot,
  listSnapshotStats,
} from "../../server/services/orders/listSnapshot.ts";

type Listed = { id: string; updatedAt: Date; packages: { id: string }[] };

/** 整张重查，按快照的顺序（updatedAt 新的在前，同一毫秒按 id）。 */
async function fullJson(db: AppDb): Promise<string> {
  const rows = (await listOrders(db, {}, "board")) as unknown as Listed[];
  const at = (r: Listed) => new Date(r.updatedAt).getTime();
  rows.sort((a, b) => at(b) - at(a) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  return JSON.stringify({ ok: true, orders: rows });
}

async function newOrder(db: AppDb, n: number) {
  const res = (await createOrder(db, {
    platform: "Acme Shop",
    orderNo: `ACME-${n}`,
    orderedAt: "2026-11-01T00:00:00.000Z",
    amount: 1000 + n,
    currency: "JPY",
    items: [{ name: `Acme 商品 ${n}`, quantity: 1 }],
    package: { carrier: "SF", trackingNo: `123456789${n}`, stage: "in_transit" },
    actor: "test",
  } as never)) as { order?: Listed } & Listed;
  return res.order || res;
}

describe("board list snapshot", () => {
  let db: AppDb;
  beforeEach(async () => {
    ({ db } = await createMemoryDb());
    await applyMigrations(db);
  });

  const same = async () => expect(await boardOrderListJson(db)).toBe(await fullJson(db));

  it("matches a full rebuild after every kind of write, re-reading only the touched orders", async () => {
    const orders = [];
    for (let i = 0; i < 6; i++) orders.push(await newOrder(db, i));
    await same();
    const before = { ...listSnapshotStats };

    // 备注（orders 行）
    await setOrderRemark(db, orders[1]!.id, "Acme 备注");
    await same();
    // 包裹事件（events → order_packages → 订单）
    const pkg = orders[2]!.packages[0]!.id;
    await appendPackageEvent(db, pkg, { occurredAt: "2026-12-01T08:00:00.000Z", summary: "派送中" });
    await same();
    // 包裹完成（packages 行）
    await completePackage(db, pkg, { actor: "test" });
    await same();
    // 再挂一个包裹、再取消（order_packages）
    const linked = (await linkPackage(db, orders[3]!.id, { carrier: "UPS", trackingNo: "1Z999AA10123456784" } as never)) as {
      id?: string;
    };
    await same();
    if (linked?.id) {
      await unlinkPackageFromOrder(db, orders[3]!.id, linked.id);
      await same();
    }
    // 新订单
    await newOrder(db, 99);
    await same();
    // 删除订单（级联删包裹链接、商品）
    await db.execute(sql`DELETE FROM orders WHERE id = ${orders[4]!.id}`);
    await same();

    expect(listSnapshotStats.full).toBe(before.full);
    expect(listSnapshotStats.patched).toBeGreaterThan(before.patched);
    // 每次只重查一两单，不是整张 7 单
    const perPatch =
      (listSnapshotStats.patchedOrders - before.patchedOrders) / (listSnapshotStats.patched - before.patched);
    expect(perPatch).toBeLessThanOrEqual(2);
  });

  it("rebuilds everything when exchange rates change", async () => {
    await newOrder(db, 1);
    await same();
    const fulls = listSnapshotStats.full;
    await saveLiveRates(db, { USD: "1", CNY: "7.1", JPY: "150" }, new Date("2026-12-09T00:00:00Z"), "2026-11-01");
    await same();
    expect(listSnapshotStats.full).toBe(fulls + 1);
  });

  it("nothing written: reuses the snapshot", async () => {
    await newOrder(db, 1);
    await boardOrderListJson(db);
    const n = listSnapshotStats.unchanged;
    await boardOrderListJson(db);
    expect(listSnapshotStats.unchanged).toBe(n + 1);
    dropListSnapshot(db);
    await same();
  });

  it("reads racing a write see the old or the new list, and the next read catches up", async () => {
    const o = await newOrder(db, 1);
    const old = await boardOrderListJson(db);
    const write = setOrderRemark(db, o.id, "并发");
    const racing = await Promise.all([boardOrderListJson(db), boardOrderListJson(db)]);
    await write;
    const now = await fullJson(db);
    for (const r of racing) expect([old, now]).toContain(r);
    await same();
  });
});
