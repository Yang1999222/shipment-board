/** v2.50.0 转运仓库的合箱计费规则：存、改、清空、校验、备份（编造的价格）。 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { createMemoryDb, type AppDb } from "../../server/db/client.ts";
import { applyMigrations } from "../../server/db/migrate.ts";
import { exportLedgerBackup, importLedgerBackup } from "../../server/services/ledgerBackup.ts";
import { call } from "./googleFake.ts";

const demo = {
  code: "WH-DEMO-R01",
  name: "Acme 演示仓",
  country: "日本",
  city: "示例市",
  address: "示例区演示路 1 号",
  recipient: "Demo",
  phone: "000-0000-0000",
  freeDays: 30,
  overdueFee: 0,
  overdueCurrency: "JPY",
};
const rate = { currency: "JPY", firstKg: 0.5, firstFee: 1200, stepKg: 0.5, stepFee: 400, serviceFee: 300 };

describe("转运仓库 · 计费规则", () => {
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

  it("stores no rule by default, and a rule when given", async () => {
    const plain = await call(db, "POST", "/api/warehouses", { ...demo, code: "WH-DEMO-R00" });
    expect(plain.json.warehouse.rate).toBeNull();
    const r = await call(db, "POST", "/api/warehouses", { ...demo, rate });
    expect(r.status).toBe(201);
    id = r.json.warehouse.id;
    expect(r.json.warehouse.rate).toEqual(rate);
  });

  it("names the bad field and keeps the old rule", async () => {
    const bad = await call(db, "PATCH", `/api/warehouses/${id}`, { rate: { ...rate, stepKg: 0 } });
    expect(bad.status).toBe(400);
    expect(bad.json.field).toBe("rate.stepKg");
    expect((await call(db, "PATCH", `/api/warehouses/${id}`, { rate: { ...rate, currency: "XYZ" } })).json.field).toBe("rate.currency");
    const list = await call(db, "GET", "/api/warehouses");
    expect(list.json.warehouses.find((w: { id: string }) => w.id === id).rate).toEqual(rate);
  });

  it("updates, keeps it through other edits, and clears with null", async () => {
    const up = await call(db, "PATCH", `/api/warehouses/${id}`, { rate: { ...rate, stepFee: "450" } });
    expect(up.json.warehouse.rate.stepFee).toBe(450);
    const other = await call(db, "PATCH", `/api/warehouses/${id}`, { freeDays: 20 });
    expect(other.json.warehouse.rate.stepFee).toBe(450);
    const cleared = await call(db, "PATCH", `/api/warehouses/${id}`, { rate: null });
    expect(cleared.json.warehouse.rate).toBeNull();
    await call(db, "PATCH", `/api/warehouses/${id}`, { rate });
  });

  it("survives a backup round trip", async () => {
    const backup = await exportLedgerBackup(db);
    const fresh = await createMemoryDb();
    await applyMigrations(fresh.db);
    await importLedgerBackup(fresh.db, JSON.parse(JSON.stringify(backup)));
    const list = await call(fresh.db, "GET", "/api/warehouses");
    expect(list.json.warehouses.find((w: { code: string }) => w.code === "WH-DEMO-R01").rate).toEqual(rate);
    await fresh.client.close();
  });
});
