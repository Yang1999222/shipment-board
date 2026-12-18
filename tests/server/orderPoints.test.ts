/* eslint-disable @typescript-eslint/no-explicit-any */
/** v2.17.0 订单积分：保存 / 清空 / 校验 / 审计 / 备份带上 / 实付金额不受影响。 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { createMemoryDb, type AppDb } from "../../server/db/client.ts";
import { applyMigrations } from "../../server/db/migrate.ts";
import { auditLogs } from "../../server/db/schema.ts";
import { checkPoints } from "../../server/services/orderPoints.ts";
import { exportLedgerBackup, importLedgerBackup } from "../../server/services/ledgerBackup.ts";
import { call } from "./googleFake.ts";

describe("checkPoints", () => {
  it("空着就是没记；数字可以带逗号 / pt", () => {
    expect(checkPoints({})).toEqual({ ok: true, value: { pointsUsed: null, pointsEarned: null, pointsStatus: null, preDiscountAmount: null } });
    expect(checkPoints({ pointsUsed: "1,000", pointsEarned: "120pt", pointsStatus: "pending", preDiscountAmount: "12,000" })).toEqual({
      ok: true,
      value: { pointsUsed: 1000, pointsEarned: 120, pointsStatus: "pending", preDiscountAmount: "12000" },
    });
  });
  it("拒绝小数、负数、不认识的状态", () => {
    expect(checkPoints({ pointsUsed: 1.5 })).toMatchObject({ ok: false, field: "pointsUsed" });
    expect(checkPoints({ pointsEarned: -1 })).toMatchObject({ ok: false, field: "pointsEarned" });
    expect(checkPoints({ pointsStatus: "maybe" })).toMatchObject({ ok: false, field: "pointsStatus" });
    expect(checkPoints({ preDiscountAmount: "abc" })).toMatchObject({ ok: false, field: "preDiscountAmount" });
  });
});

describe("PUT /api/orders/:id/points", () => {
  let db: AppDb;
  let client: PGlite;
  let orderId = "";
  beforeAll(async () => {
    const mem = await createMemoryDb();
    db = mem.db;
    client = mem.client;
    await applyMigrations(db);
    const r = await call(db, "POST", "/api/orders", {
      platform: "日本亚马逊",
      orderNo: "DEMO-JP-20261208-003",
      currency: "JPY",
      amount: "11000",
      items: [{ name: "Acme 降噪耳机", quantity: 1, unitPrice: "12000" }],
    });
    orderId = r.json.order.id;
  });
  afterAll(async () => {
    await client?.close();
  });

  it("保存后订单详情带上积分，实付金额不变，记审计", async () => {
    const r = await call(db, "PUT", `/api/orders/${orderId}/points`, {
      pointsUsed: 1000,
      pointsEarned: 120,
      pointsStatus: "pending",
      preDiscountAmount: "12000",
    });
    expect(r.status).toBe(200);
    const order = (await call(db, "GET", `/api/orders/${orderId}`)).json.order;
    expect(order).toMatchObject({ pointsUsed: 1000, pointsEarned: 120, pointsStatus: "pending", amount: "11000.0000" });
    expect(Number(order.preDiscountAmount)).toBe(12000);
    const logs = await db.select().from(auditLogs);
    expect(logs.find((l) => l.action === "order.points_set")?.summary).toBe("积分：使用 1000 pt，获得 120 pt（待到账），抵扣前应付 12000");
  });

  it("备份里带上积分，恢复后还在", async () => {
    const dump = await exportLedgerBackup(db);
    const fresh = await createMemoryDb();
    await applyMigrations(fresh.db);
    await importLedgerBackup(fresh.db, JSON.parse(JSON.stringify(dump)));
    const order = (await call(fresh.db, "GET", `/api/orders/${orderId}`)).json.order;
    expect(order).toMatchObject({ pointsUsed: 1000, pointsEarned: 120, pointsStatus: "pending" });
    await fresh.client.close();
  });

  it("全部留空 = 清空", async () => {
    expect((await call(db, "PUT", `/api/orders/${orderId}/points`, { pointsUsed: "", pointsEarned: null, pointsStatus: "" })).status).toBe(200);
    const order = (await call(db, "GET", `/api/orders/${orderId}`)).json.order;
    expect(order).toMatchObject({ pointsUsed: null, pointsEarned: null, pointsStatus: null, preDiscountAmount: null });
  });

  it("坏输入 400，订单不存在 404", async () => {
    expect((await call(db, "PUT", `/api/orders/${orderId}/points`, { pointsUsed: "很多" })).status).toBe(400);
    expect((await call(db, "PUT", "/api/orders/3b2a8e4e-9221-4356-bd2b-7c94f72d5d7f/points", {})).status).toBe(404);
    expect((await call(db, "PUT", "/api/orders/nope/points", {})).status).toBe(404);
  });
});
