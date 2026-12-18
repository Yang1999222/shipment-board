/* eslint-disable @typescript-eslint/no-explicit-any */
/** v2.35.0 入仓信息（合箱预览）：重量、入仓时间（手填 / 按轨迹）、校验、备份、删除后恢复。 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { eq } from "drizzle-orm";
import { createMemoryDb, type AppDb } from "../../server/db/client.ts";
import { applyMigrations } from "../../server/db/migrate.ts";
import { auditLogs, events, packageInbound } from "../../server/db/schema.ts";
import { exportLedgerBackup, importLedgerBackup } from "../../server/services/ledgerBackup.ts";
import { parseInboundInput } from "../../server/services/packageInbound.ts";
import { call } from "./googleFake.ts";

describe("入仓信息", () => {
  let db: AppDb;
  let client: PGlite;
  beforeAll(async () => {
    process.env.FX_REFRESH = "0";
    const mem = await createMemoryDb();
    db = mem.db;
    client = mem.client;
    await applyMigrations(db);
  });
  afterAll(async () => {
    await client?.close();
  });

  let seq = 0;
  async function makePackage(name: string, tracking: string) {
    seq += 1;
    const r = await call(db, "POST", "/api/orders", {
      platform: "Demo Shop",
      orderNo: `DEMO-INB-${seq}`,
      currency: "JPY",
      amount: "1000",
      items: [{ name, quantity: 1 }],
      package: { carrier: "Demo Express", trackingNo: tracking },
    });
    expect(r.status).toBe(201);
    return { orderId: r.json.order.id as string, packageId: r.json.order.packages[0].id as string };
  }
  const get = async (ids: string[]) => (await call(db, "GET", `/api/forwarding/inbound?ids=${ids.join(",")}`)).json;
  const put = (id: string, body: unknown) => call(db, "PUT", `/api/forwarding/${id}/inbound`, body);

  it("checks the input", () => {
    const now = Date.parse("2026-12-14T00:00:00Z");
    expect(parseInboundInput({ weightKg: "0.42" }, now)).toEqual({ ok: true, value: { weightKg: "0.420" } });
    expect(parseInboundInput({ weightKg: 1.23456 }, now)).toEqual({ ok: true, value: { weightKg: "1.235" } });
    expect(parseInboundInput({ weightKg: "" }, now)).toEqual({ ok: true, value: { weightKg: null } });
    expect(parseInboundInput({ weightKg: 0 }, now)).toMatchObject({ ok: false, field: "weightKg" });
    expect(parseInboundInput({ weightKg: "abc" }, now)).toMatchObject({ ok: false, field: "weightKg" });
    expect(parseInboundInput({ weightKg: 1000 }, now)).toMatchObject({ ok: false, field: "weightKg" });
    expect(parseInboundInput({ inboundAt: "2026-12-10T12:00:00+08:00" }, now)).toMatchObject({ ok: true });
    expect(parseInboundInput({ inboundAt: "2027-01-10T12:00:00+08:00" }, now)).toMatchObject({ ok: false, field: "inboundAt" });
    expect(parseInboundInput({ inboundAt: "oops" }, now)).toMatchObject({ ok: false, field: "inboundAt" });
    expect(parseInboundInput({}, now)).toEqual({ ok: true, value: {} });
  });

  it("takes the inbound time from the track until one is typed, and keeps the weight", async () => {
    const a = await makePackage("Acme 手环替换表带", "DEMO-INT-7730");
    await db.insert(events).values([
      { objectType: "package", objectId: a.packageId, occurredAt: new Date("2026-12-08T03:00:00Z"), summary: "已揽收" },
      { objectType: "package", objectId: a.packageId, occurredAt: new Date("2026-12-10T02:00:00Z"), summary: "已到达东京仓库，入库完成" },
      { objectType: "package", objectId: a.packageId, occurredAt: new Date("2026-12-11T02:00:00Z"), summary: "仓库已入库（复核）" },
    ]);
    let r = await get([a.packageId]);
    expect(r.inbound[a.packageId]).toEqual({ weightKg: null, inboundAt: "2026-12-10T02:00:00.000Z", inboundFrom: "events" });

    let w = await put(a.packageId, { weightKg: "0.18" });
    expect(w.status).toBe(200);
    expect(w.json.inbound).toEqual({ weightKg: 0.18, inboundAt: "2026-12-10T02:00:00.000Z", inboundFrom: "events" });

    w = await put(a.packageId, { inboundAt: "2026-12-09T12:00:00+08:00" });
    expect(w.json.inbound).toMatchObject({ weightKg: 0.18, inboundAt: "2026-12-09T04:00:00.000Z", inboundFrom: "manual" });

    // 改回按轨迹；重量还在。
    w = await put(a.packageId, { inboundAt: null });
    expect(w.json.inbound).toMatchObject({ weightKg: 0.18, inboundFrom: "events" });
    // 都清空就没有这一行。
    await put(a.packageId, { weightKg: null });
    expect(await db.select().from(packageInbound).where(eq(packageInbound.packageId, a.packageId))).toHaveLength(0);
    await put(a.packageId, { weightKg: 0.18 });

    const logs = await db.select().from(auditLogs).where(eq(auditLogs.action, "package.inbound_set"));
    expect(logs.some((l) => l.summary.includes("重量 0.18 kg"))).toBe(true);

    r = await get([a.packageId, "00000000-0000-0000-0000-000000000000", "not-a-uuid"]);
    expect(Object.keys(r.inbound)).toHaveLength(2);
  });

  it("refuses bad values and unknown packages", async () => {
    const b = await makePackage("Acme 阅读器", "DEMO-INT-5519");
    expect((await put(b.packageId, { weightKg: -1 })).status).toBe(400);
    expect((await put(b.packageId, { weightKg: -1 })).json.message).toContain("重量");
    expect((await put("00000000-0000-0000-0000-000000000000", { weightKg: 1 })).status).toBe(404);
    expect((await put("nope", { weightKg: 1 })).status).toBe(404);
    const many = Array.from({ length: 201 }, (_, i) => `00000000-0000-0000-0000-${String(i).padStart(12, "0")}`);
    expect((await call(db, "GET", `/api/forwarding/inbound?ids=${many.join(",")}`)).status).toBe(400);
  });

  it("goes into the backup and comes back after delete + restore", async () => {
    const c = await makePackage("Acme 充电器", "DEMO-INT-3305");
    await put(c.packageId, { weightKg: "0.34", inboundAt: "2026-12-12T12:00:00+08:00" });

    const dump = JSON.parse(JSON.stringify(await exportLedgerBackup(db)));
    expect(dump.packageInbound.some((r: any) => r.packageId === c.packageId && Number(r.weightKg) === 0.34)).toBe(true);
    const mem = await createMemoryDb();
    await applyMigrations(mem.db);
    await importLedgerBackup(mem.db, dump);
    const back = (await call(mem.db, "GET", `/api/forwarding/inbound?ids=${c.packageId}`)).json;
    expect(back.inbound[c.packageId]).toMatchObject({ weightKg: 0.34, inboundFrom: "manual" });
    await mem.client.close();

    const del = await call(db, "POST", "/api/shipments/delete", { items: [{ orderId: c.orderId, packageId: c.packageId }] });
    expect(del.status).toBe(200);
    expect(await db.select().from(packageInbound).where(eq(packageInbound.packageId, c.packageId))).toHaveLength(0);
    const entry = (await call(db, "GET", "/api/trash")).json.items[0];
    const res = await call(db, "POST", "/api/trash/restore", { ids: [entry.id] });
    expect(res.json.failed).toEqual([]);
    expect((await get([c.packageId])).inbound[c.packageId]).toMatchObject({ weightKg: 0.34, inboundAt: "2026-12-12T04:00:00.000Z" });
  });
});
