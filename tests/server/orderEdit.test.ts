/**
 * v2.5.0: 详情页「编辑」— 平台、订单号、下单时间、商品名称经 PATCH 修改，
 * 改过的字段加锁，邮件再来不会改回去；平台 + 单号撞上另一笔订单时拒绝。
 */
import { beforeEach, describe, expect, it } from "vitest";
import { createMemoryDb, type AppDb } from "../../server/db/client.ts";
import { applyMigrations } from "../../server/db/migrate.ts";
import {
  applyMailExtractUpdate,
  createOrder,
  getOrder,
  patchOrderFields,
} from "../../server/services/orders.ts";

async function newOrder(db: AppDb, orderNo: string, itemName = "Acme 耳机") {
  const res = (await createOrder(db, {
    platform: "Acme Shop",
    orderNo,
    orderedAt: "2026-11-01T00:00:00.000Z",
    items: [{ name: itemName, quantity: 1 }],
    package: { carrier: "UPS", trackingNo: "1Z999AA10123456784" },
    actor: "test",
  } as never)) as { order: { id: string } };
  return res.order.id;
}

describe("detail page edit", () => {
  let db: AppDb;
  beforeEach(async () => {
    ({ db } = await createMemoryDb());
    await applyMigrations(db);
  });

  it("changes platform, order no, date and item name, and locks them", async () => {
    const id = await newOrder(db, "ACME-1001");
    const r = await patchOrderFields(db, id, {
      platform: "Acme Mall",
      orderNo: "ACME-2002",
      orderedAt: "2026-12-05T00:00:00+08:00",
      itemName: "Acme 降噪耳机 Pro",
      actor: "test",
    });
    expect(r.ok).toBe(true);
    const o = (await getOrder(db, id))!;
    expect(o).toMatchObject({ platform: "Acme Mall", orderNo: "ACME-2002", mergeKey: "Acme Mall｜ACME-2002" });
    expect(new Date(o.orderedAt!).toISOString()).toBe("2026-12-04T16:00:00.000Z");
    expect(o.items.map((i) => i.name)).toEqual(["Acme 降噪耳机 Pro"]);
    const locks = o.fieldLocks as Record<string, { locked?: boolean }>;
    for (const k of ["platform", "orderNo", "orderedAt", "itemName"]) expect(locks[k]?.locked).toBe(true);

    // mail comes again with the old values: nothing edited is undone
    await applyMailExtractUpdate(db, id, {
      orderedAt: "2026-11-01T00:00:00.000Z",
      items: [{ name: "Acme 耳机（旧邮件里更长的商品名称）" }],
      actor: "mail",
    });
    const after = (await getOrder(db, id))!;
    expect(new Date(after.orderedAt!).toISOString()).toBe("2026-12-04T16:00:00.000Z");
    expect(after.items[0]!.name).toBe("Acme 降噪耳机 Pro");
  });

  it("refuses a platform + order no that another order already has", async () => {
    await newOrder(db, "ACME-1001");
    const id = await newOrder(db, "ACME-1002");
    const r = await patchOrderFields(db, id, { orderNo: "ACME-1001", actor: "test" });
    expect(r).toMatchObject({ ok: false, conflict: "duplicate_merge_key" });
    expect((await getOrder(db, id))!.orderNo).toBe("ACME-1002");
  });

  it("refuses an empty platform or item name, and adds an item when there was none", async () => {
    const id = await newOrder(db, "ACME-1003");
    expect(await patchOrderFields(db, id, { platform: "  " })).toMatchObject({ ok: false, field: "platform" });
    expect(await patchOrderFields(db, id, { itemName: "" })).toMatchObject({ ok: false, field: "itemName" });

    const bare = (await createOrder(db, { platform: "Acme Shop", orderNo: "ACME-1004", actor: "test" } as never)) as {
      order: { id: string };
    };
    expect((await patchOrderFields(db, bare.order.id, { itemName: "Acme 手环" })).ok).toBe(true);
    expect((await getOrder(db, bare.order.id))!.items.map((i) => i.name)).toEqual(["Acme 手环"]);
  });
});
