/* eslint-disable @typescript-eslint/no-explicit-any */
/** v2.46.0 GET /api/customs/ports：按口岸统计近 30 票清关用时。 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { createMemoryDb, type AppDb } from "../../server/db/client.ts";
import { applyMigrations } from "../../server/db/migrate.ts";
import { call } from "./googleFake.ts";

describe("口岸清关统计", () => {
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

  const H = 3_600_000;
  async function pkg(no: string, events: [number, string][]) {
    const r = await call(db, "POST", "/api/forwarding/add-package", { trackingNo: no, productName: "Acme 手环", platform: "Demo Shop", forwarder: "myus" });
    expect(r.status).toBeLessThan(300);
    const id = r.json.packageId as string;
    const t0 = Date.now() - 30 * 24 * H;
    for (const [h, summary] of events) {
      const e = await call(db, "POST", `/api/packages/${id}/events`, { occurredAt: new Date(t0 + h * H).toISOString(), summary });
      expect(e.status).toBeLessThan(300);
    }
    return id;
  }

  it("needs 5 cleared packages per port, then gives the median", async () => {
    // 从到口岸那条算起，和状态灯一样
    for (let i = 0; i < 4; i++) await pkg(`DEMO-CP-${i}`, [[0, "宁波 口岸货站 到达"], [2, "宁波 海关清关中"], [2 + 24 * (i + 1), "海关放行"]]);
    // 还在清关的不算样本
    await pkg("DEMO-CP-OPEN", [[0, "宁波 海关清关中"]]);
    let r = await call(db, "GET", "/api/customs/ports");
    expect(r.status).toBe(200);
    expect(r.json.samples).toBe(4);
    expect(r.json.ports.ningbo).toBeUndefined();

    await pkg("DEMO-CP-4", [[0, "宁波 海关清关中"], [120, "宁波 鄞州 营业点 派送中"]]);
    r = await call(db, "GET", "/api/customs/ports");
    expect(r.json.samples).toBe(5);
    expect(r.json.ports.ningbo).toMatchObject({ key: "ningbo", label: "宁波", n: 5, p50Hours: 74, p75Hours: 98 });
    expect(Array.isArray(r.json.customPlaces)).toBe(true);
  });
});
