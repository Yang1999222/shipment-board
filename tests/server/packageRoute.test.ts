/* eslint-disable @typescript-eslint/no-explicit-any */
/** v3 R1.3：每个包裹标直邮 / 转运，自动判断、可手改。 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { createMemoryDb, type AppDb } from "../../server/db/client.ts";
import { applyMigrations } from "../../server/db/migrate.ts";
import { consolidationPackages, consolidations, events, packageInbound, packages } from "../../server/db/schema.ts";
import { exportLedgerBackup } from "../../server/services/ledgerBackup.ts";
import { call } from "./googleFake.ts";

describe("直邮 / 转运", () => {
  let db: AppDb;
  let client: PGlite;
  const pkg = async (fields: Partial<typeof packages.$inferInsert> = {}) =>
    (await db.insert(packages).values({ stage: "in_transit", ...fields }).returning())[0]!.id;
  const routes = async () => (await call(db, "GET", "/api/forwarding")).json.routes as Record<string, any>;
  const event = (id: string, summary: string) =>
    db.insert(events).values({ objectType: "package", objectId: id, summary, occurredAt: new Date("2026-12-01T00:00:00Z") });

  beforeAll(async () => {
    const mem = await createMemoryDb();
    db = mem.db;
    client = mem.client;
    await applyMigrations(db);
  });
  afterAll(async () => {
    await client.close();
  });

  it("按合箱、转运商、到过仓判断；都没有就是直邮", async () => {
    const direct = await pkg({ carrier: "Acme Express" });
    await event(direct, "Arrived at sorting center");
    const byName = await pkg({ carrier: "MyUS" });
    const inWarehouse = await pkg({ stage: "at_warehouse" });
    const passed = await pkg({ stage: "delivered" });
    await event(passed, "包裹已到仓");
    const typed = await pkg();
    await db.insert(packageInbound).values({ packageId: typed, inboundAt: new Date("2026-12-01T00:00:00Z") });
    const boxed = await pkg();
    const [c] = await db.insert(consolidations).values({}).returning();
    await db.insert(consolidationPackages).values({ consolidationId: c!.id, packageId: boxed, role: "outbound" });

    const got = await routes();
    expect(got[direct]).toBeUndefined();
    expect(got[byName]).toEqual({ route: "forwarding", how: "forwarder" });
    expect(got[inWarehouse]).toEqual({ route: "forwarding", how: "warehouse" });
    expect(got[passed]).toEqual({ route: "forwarding", how: "warehouse" });
    expect(got[typed]).toEqual({ route: "forwarding", how: "warehouse" });
    expect(got[boxed]).toEqual({ route: "forwarding", how: "consolidation" });
  });

  it("亚马逊直邮专线（ECMS）轨迹里的「仓库」是承运商站点，算直邮", async () => {
    const ecms = await pkg({ carrier: "ECMS", trackingNo: "ESECMJ0000000001", stage: "at_warehouse" });
    await event(ecms, "Shipment arrived at origin facility. 货物已到达始发站（仓库）");
    const other = await pkg({ carrier: "Acme Express" });
    await event(other, "Arrived at origin facility warehouse");
    let got = await routes();
    expect(got[ecms]).toBeUndefined();
    expect(got[other]).toBeUndefined();
    // 手填过入仓的仍算转运
    await db.insert(packageInbound).values({ packageId: ecms, inboundAt: new Date("2026-12-01T00:00:00Z") });
    got = await routes();
    expect(got[ecms]).toEqual({ route: "forwarding", how: "warehouse" });
  });

  it("手动选的优先，可以改回自动，进 JSON 备份", async () => {
    const id = await pkg({ carrier: "MyUS" });
    expect((await call(db, "PUT", `/api/forwarding/${id}/route`, { route: "direct" })).status).toBe(200);
    expect((await routes())[id]).toEqual({ route: "direct", how: "manual" });
    expect((await exportLedgerBackup(db)).packages.find((p) => p.id === id)?.route).toBe("direct");
    expect((await call(db, "PUT", `/api/forwarding/${id}/route`, { route: null })).status).toBe(200);
    expect((await routes())[id]).toEqual({ route: "forwarding", how: "forwarder" });
  });

  it("不认识的值和不存在的包裹不接受", async () => {
    const id = await pkg();
    expect((await call(db, "PUT", `/api/forwarding/${id}/route`, { route: "air" })).status).toBe(400);
    expect((await call(db, "PUT", `/api/forwarding/${id}/route`, {})).status).toBe(400);
    expect((await call(db, "PUT", "/api/forwarding/00000000-0000-4000-8000-000000000000/route", { route: "direct" })).status).toBe(404);
  });
});
