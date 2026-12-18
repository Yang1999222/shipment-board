/**
 * v2.2.1：账单按订单数据版本缓存。订单、商品、汇率变了要重算；
 * 任务这类和账单无关的写入不应让它失效。
 */
import { sql } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import { createMemoryDb, type AppDb } from "../../server/db/client.ts";
import { applyMigrations } from "../../server/db/migrate.ts";
import { cachedBill } from "../../server/services/bill.ts";
import { saveLiveRates } from "../../server/services/fxRates.ts";
import { createOrder, setOrderRemark } from "../../server/services/orders.ts";
import { orderDataVersion } from "../../server/services/orders/listSnapshot.ts";
import { createTask } from "../../server/services/tasks.ts";

process.env.FX_REFRESH = "0";

async function newOrder(db: AppDb, n: number, amount = 1000) {
  const res = (await createOrder(db, {
    platform: "Acme Shop",
    orderNo: `ACME-${n}`,
    orderedAt: "2026-11-01T00:00:00.000Z",
    amount,
    currency: "JPY",
    items: [{ name: `Acme 商品 ${n}`, quantity: 1 }],
    actor: "test",
  } as never)) as { order?: { id: string }; id?: string };
  return (res.order || res) as { id: string };
}

describe("cachedBill", () => {
  let db: AppDb;
  beforeEach(async () => {
    ({ db } = await createMemoryDb());
    await applyMigrations(db);
  });

  it("returns the same result until order data changes", async () => {
    const o = await newOrder(db, 1);
    const a = await cachedBill(db, { year: 2026 });
    expect(await cachedBill(db, { year: 2026 })).toBe(a);

    await createTask(db, { type: "manual", title: "Acme 待办" });
    expect(await cachedBill(db, { year: 2026 })).toBe(a);

    await setOrderRemark(db, o.id, "Acme 备注");
    const b = await cachedBill(db, { year: 2026 });
    expect(b).not.toBe(a);

    await newOrder(db, 2, 5000);
    const c = await cachedBill(db, { year: 2026 });
    expect(c.orders).toHaveLength(2);
  });

  it("recomputes when exchange rates change", async () => {
    await newOrder(db, 1);
    const a = await cachedBill(db, { year: 2026 });
    await saveLiveRates(db, { USD: "1", CNY: "7.1", JPY: "150" }, new Date("2026-12-09T00:00:00Z"), "2026-11-01");
    const b = await cachedBill(db, { year: 2026 });
    expect(b).not.toBe(a);
    expect(b.orders[0]!.cny?.rateSource).not.toBe("builtin");
  });

  it("data version never goes back when used change rows are deleted", async () => {
    await newOrder(db, 1);
    const v1 = await orderDataVersion(db);
    await db.execute(sql`DELETE FROM order_list_changes`);
    const v2 = await orderDataVersion(db);
    expect(v2).toBe(v1);
    await newOrder(db, 2);
    expect(await orderDataVersion(db)).not.toBe(v1);
  });
});
