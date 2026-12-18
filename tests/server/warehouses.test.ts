/** v2.18.0 转运仓库：新建、校验、编辑（编码不能改）、停用、审计、备份。 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { createMemoryDb, type AppDb } from "../../server/db/client.ts";
import { applyMigrations } from "../../server/db/migrate.ts";
import { auditLogs } from "../../server/db/schema.ts";
import { exportLedgerBackup, importLedgerBackup } from "../../server/services/ledgerBackup.ts";
import { call } from "./googleFake.ts";

const demo = {
  code: "wh-demo-c01",
  name: "Acme 自用中转仓",
  country: "中国大陆",
  city: "示例市",
  address: "示例区演示路 1 号",
  recipient: "Demo",
  phone: "000-0000-0000",
  freeDays: 14,
  overdueFee: 5,
  overdueCurrency: "CNY",
  noteTemplate: "[转运入仓] 客户：{客户} / 仓码：{仓码} / 运单号：{运单号}",
};

describe("转运仓库", () => {
  let db: AppDb;
  let client: PGlite;
  let id = "";

  beforeAll(async () => {
    const mem = await createMemoryDb();
    db = mem.db;
    client = mem.client;
    await applyMigrations(db);
  });
  afterAll(async () => {
    await client.close();
  });

  it("creates a custom warehouse, storing the code upper-cased", async () => {
    const r = await call(db, "POST", "/api/warehouses", demo);
    expect(r.status).toBe(201);
    const w = r.json.warehouse;
    id = w.id;
    expect(w).toMatchObject({ code: "WH-DEMO-C01", forwarder: null, freeDays: 14, overdueFee: 5, active: true });
    const list = await call(db, "GET", "/api/warehouses");
    expect(list.json.warehouses).toHaveLength(1);
  });

  it("rejects missing fields, bad codes, unknown forwarders and duplicate codes", async () => {
    expect((await call(db, "POST", "/api/warehouses", { ...demo, code: "WH-X", name: " " })).json.field).toBe("name");
    expect((await call(db, "POST", "/api/warehouses", { ...demo, code: "仓库一" })).json.field).toBe("code");
    expect((await call(db, "POST", "/api/warehouses", { ...demo, code: "WH-Y", forwarder: "bogus" })).json.field).toBe("forwarder");
    expect((await call(db, "POST", "/api/warehouses", { ...demo, code: "WH-Z", freeDays: -1 })).json.field).toBe("freeDays");
    expect((await call(db, "POST", "/api/warehouses", { ...demo, code: "WH-Z", overdueFee: "" })).json.field).toBe("overdueFee");
    expect((await call(db, "POST", "/api/warehouses", { ...demo, code: "WH-Z", overdueCurrency: "XYZ" })).json.field).toBe("overdueCurrency");
    const dup = await call(db, "POST", "/api/warehouses", { ...demo, code: "WH-demo-C01" });
    expect(dup.status).toBe(409);
    expect(dup.json.code).toBe("code_taken");
  });

  it("creates a provider warehouse when a forwarder is linked", async () => {
    const r = await call(db, "POST", "/api/warehouses", { ...demo, code: "WH-DE-01", name: "Demo 特拉华仓", forwarder: "buyandship", overdueFee: 0 });
    expect(r.status).toBe(201);
    expect(r.json.warehouse.forwarder).toBe("buyandship");
  });

  it("edits fields but never the code, and records what changed", async () => {
    const r = await call(db, "PATCH", `/api/warehouses/${id}`, { city: "演示市", freeDays: 7, code: "WH-DEMO-C01" });
    expect(r.status).toBe(200);
    expect(r.json.warehouse).toMatchObject({ city: "演示市", freeDays: 7, code: "WH-DEMO-C01", name: demo.name });
    const nope = await call(db, "PATCH", `/api/warehouses/${id}`, { code: "WH-NEW" });
    expect(nope.status).toBe(400);
    expect(nope.json.field).toBe("code");
    expect((await call(db, "PATCH", `/api/warehouses/${id}`, { address: "" })).json.field).toBe("address");
    expect((await call(db, "PATCH", "/api/warehouses/00000000-0000-0000-0000-000000000000", { city: "x" })).status).toBe(404);
    expect((await call(db, "PATCH", "/api/warehouses/not-a-uuid", { city: "x" })).status).toBe(404);
  });

  it("disables and re-enables, with audit entries", async () => {
    expect((await call(db, "PATCH", `/api/warehouses/${id}`, { active: false })).json.warehouse.active).toBe(false);
    expect((await call(db, "PATCH", `/api/warehouses/${id}`, { active: true })).json.warehouse.active).toBe(true);
    const actions = (await db.select().from(auditLogs)).map((a) => a.action);
    expect(actions).toEqual(
      expect.arrayContaining(["warehouse.create", "warehouse.update", "warehouse.disable", "warehouse.enable"]),
    );
  });

  it("is part of the JSON backup and restores into an empty database", async () => {
    const backup = await exportLedgerBackup(db);
    expect(backup.forwardingWarehouses).toHaveLength(2);
    const fresh = await createMemoryDb();
    await applyMigrations(fresh.db);
    await importLedgerBackup(fresh.db, JSON.parse(JSON.stringify(backup)));
    const list = await call(fresh.db, "GET", "/api/warehouses");
    expect(list.json.warehouses.map((w: { code: string }) => w.code).sort()).toEqual(["WH-DE-01", "WH-DEMO-C01"]);
    await fresh.client.close();
  });
});
