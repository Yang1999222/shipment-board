/** v2.10.0 待办事情清单：新建时按单号关联包裹；已完成的可以恢复。 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { createMemoryDb, type AppDb } from "../../server/db/client.ts";
import { applyMigrations } from "../../server/db/migrate.ts";
import { packageLegs, packages } from "../../server/db/schema.ts";
import { call } from "./googleFake.ts";

describe("待办：关联单号与恢复", () => {
  let db: AppDb;
  let client: PGlite;
  let pkgId = "";
  let legPkgId = "";

  beforeAll(async () => {
    const mem = await createMemoryDb();
    db = mem.db;
    client = mem.client;
    await applyMigrations(db);
    const [p] = await db.insert(packages).values({ trackingNo: "DEMO-INT-6083", stage: "in_transit" }).returning();
    pkgId = p!.id;
    const [q] = await db.insert(packages).values({ trackingNo: "DEMO-INT-1047", stage: "in_transit" }).returning();
    legPkgId = q!.id;
    await db.insert(packageLegs).values({ packageId: legPkgId, seq: 2, trackingNo: "SF 1234 5678 90" });
  });
  afterAll(async () => {
    await client.close();
  });

  it("links a new task to the parcel by tracking number (main or leg, case and spaces ignored)", async () => {
    const a = await call(db, "POST", "/api/tasks", { title: "联系转运商，确认尾号 6083 的清关进度", trackingNo: " demo-int-6083 " });
    expect(a.status).toBe(201);
    expect(a.json.task).toMatchObject({ objectType: "package", objectId: pkgId, type: "manual" });
    const b = await call(db, "POST", "/api/tasks", { title: "核对国内段", trackingNo: "SF1234567890" });
    expect(b.json.task.objectId).toBe(legPkgId);
    const c = await call(db, "POST", "/api/tasks", { title: "x", trackingNo: "DEMO-NOPE-1" });
    expect(c.status).toBe(400);
    expect(c.json.code).toBe("tracking_not_found");
    // no tracking number: a free task as before
    const d = await call(db, "POST", "/api/tasks", { title: "个人自由待办" });
    expect(d.json.task.objectType).toBeNull();
  });

  it("reopens a completed task; ignored ones stay closed", async () => {
    const t = (await call(db, "POST", "/api/tasks", { title: "核实回传单号" })).json.task;
    await call(db, "POST", `/api/tasks/${t.id}/complete`);
    const r = await call(db, "POST", `/api/tasks/${t.id}/reopen`);
    expect(r.status).toBe(200);
    expect(r.json.task).toMatchObject({ status: "open", completedAt: null });
    expect((await call(db, "POST", `/api/tasks/${t.id}/reopen`)).json.already).toBe(true);
    const open = (await call(db, "GET", "/api/tasks")).json.tasks.map((x: { id: string }) => x.id);
    expect(open).toContain(t.id);

    await call(db, "POST", `/api/tasks/${t.id}/ignore`);
    expect((await call(db, "POST", `/api/tasks/${t.id}/reopen`)).status).toBe(409);
    expect((await call(db, "POST", "/api/tasks/00000000-0000-4000-8000-000000000000/reopen")).status).toBe(404);
    expect((await call(db, "POST", "/api/tasks/nope/reopen")).status).toBe(404);
  });
});
