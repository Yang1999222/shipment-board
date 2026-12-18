/**
 * v2.3.0：订单锁定汇率（汇率换算页「写入该订单账单」）。
 * 锁定后账单和看板列表都按它折算并标 manual；清除后恢复自动；人民币订单、无效汇率拒绝。
 */
import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import { createMemoryDb, type AppDb } from "../../server/db/client.ts";
import { applyMigrations } from "../../server/db/migrate.ts";
import { auditLogs } from "../../server/db/schema.ts";
import { buildBill, cachedBill } from "../../server/services/bill.ts";
import { createOrder, getOrder, listOrders, setOrderFxRate } from "../../server/services/orders.ts";

process.env.FX_REFRESH = "0";

async function newOrder(db: AppDb, n: number, currency = "USD", amount: number | null = 18) {
  const res = (await createOrder(db, {
    platform: "Acme Shop",
    orderNo: `ACME-FX-${n}`,
    orderedAt: "2026-11-01T00:00:00.000Z",
    ...(amount == null ? {} : { amount }),
    currency,
    items: [{ name: `Acme 商品 ${n}`, quantity: 1 }],
    actor: "test",
  } as never)) as { order?: { id: string }; id?: string };
  return (res.order || res) as { id: string };
}

describe("setOrderFxRate", () => {
  let db: AppDb;
  beforeEach(async () => {
    ({ db } = await createMemoryDb());
    await applyMigrations(db);
  });

  it("locks a rate the bill and the board list use, then clears it", async () => {
    const o = await newOrder(db, 1);
    const before = await buildBill(db, { year: 2026, fetchHistory: false });
    expect(before.orders[0]!.cny?.rateSource).toBe("builtin");

    const res = await setOrderFxRate(db, o.id, "7.0000");
    expect(res).toMatchObject({ ok: true, fxRate: "7.0000" });

    const bill = await cachedBill(db, { year: 2026 });
    expect(bill.orders[0]!.cny).toMatchObject({ cny: "126", rate: "7", rateSource: "manual", exact: true });
    expect(bill.total.manual).toBe(1);

    const list = await listOrders(db, {}, "board");
    const row = (list as { id: string; fxRate: string | null; amountCny: { rateSource: string } | null }[]).find(
      (r) => r.id === o.id,
    )!;
    expect(Number(row.fxRate)).toBe(7);
    expect(row.amountCny?.rateSource).toBe("manual");
    const full = (await getOrder(db, o.id)) as { amountCny: { cny: string } | null };
    expect(full.amountCny?.cny).toBe("126");

    const logs = await db.select().from(auditLogs).where(eq(auditLogs.action, "order.fx_rate"));
    expect(logs).toHaveLength(1);
    expect(logs[0]!.summary).toContain("1 USD = 7.0000 CNY");

    expect(await setOrderFxRate(db, o.id, "7")).toMatchObject({ ok: true, unchanged: true });

    expect(await setOrderFxRate(db, o.id, null)).toMatchObject({ ok: true, fxRate: null });
    const after = await cachedBill(db, { year: 2026 });
    expect(after.orders[0]!.cny?.rateSource).toBe("builtin");
    expect(after.total.manual).toBe(0);
  });

  it("rejects bad input", async () => {
    const usd = await newOrder(db, 1);
    const cny = await newOrder(db, 2, "CNY", 100);
    const none = await newOrder(db, 3, "USD", null);
    for (const bad of ["0", "-1", "abc", "1e3", "7.123456789", 7.5 as unknown as string]) {
      const r = await setOrderFxRate(db, usd.id, bad);
      if (bad === (7.5 as unknown as string)) expect(r.ok).toBe(true);
      else expect(r).toMatchObject({ ok: false, code: "invalid_rate" });
    }
    expect(await setOrderFxRate(db, cny.id, "1")).toMatchObject({ ok: false, code: "cny_order" });
    expect(await setOrderFxRate(db, none.id, "7")).toMatchObject({ ok: false, code: "no_amount" });
    expect(await setOrderFxRate(db, "00000000-0000-0000-0000-000000000000", "7")).toMatchObject({
      ok: false,
      message: "订单不存在",
    });
  });
});
