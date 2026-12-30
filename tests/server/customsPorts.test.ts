/* eslint-disable @typescript-eslint/no-explicit-any */
/** v2.46.0 GET /api/customs/ports：按口岸统计近 30 票清关用时。 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import type { PGlite } from "@electric-sql/pglite";
import { createMemoryDb, type AppDb } from "../../server/db/client.ts";
import { applyMigrations } from "../../server/db/migrate.ts";
import { forwardingWarehouses, packages } from "../../server/db/schema.ts";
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
  async function pkg(no: string, events: [number, string][], warehouse?: string) {
    const r = await call(db, "POST", "/api/forwarding/add-package", { trackingNo: no, productName: "Acme 手环", platform: "Demo Shop", forwarder: "myus", warehouse });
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

  const ports = async () => (await call(db, "GET", "/api/customs/ports")).json;

  it("认不出口岸的不算样本：不记到起飞的机场，也不记到派送的城市", async () => {
    const was = (await ports()).samples;
    for (let i = 0; i < 5; i++) await pkg(`DEMO-CP-NGO-${i}`, [[0, "航班已起飞（名古屋）"], [10, "进口清关处理中"], [40, "海关放行"], [60, "派送中（杭州）"]]);
    for (let i = 0; i < 5; i++) await pkg(`DEMO-CP-HGH-${i}`, [[0, "航班已起飞（名古屋）"], [10, "进口清关处理中"], [60, "派送中（杭州）"]]);
    const v = await ports();
    expect(v.samples).toBe(was);
    expect(Object.keys(v.ports)).toEqual(["ningbo"]);
  });

  it("寄去国外转运仓的：清关在仓库那头，照旧算那边的口岸；到了仓、选了直邮的不算", async () => {
    for (const [code, name, country, city] of [["WH-DEMO-JP", "Demo 大阪仓", "日本", "大阪"], ["WH-DEMO-DE", "Demo 莱比锡仓", "德国", "莱比锡"], ["WH-DEMO-NB", "Demo 宁波仓", "中国大陆", "宁波"]])
      await db.insert(forwardingWarehouses).values({ code: code!, name: name!, country: country!, city: city!, address: "1 Demo Rd", recipient: "Demo", phone: "000" });
    const track: [number, string][] = [[0, "已揽收（法兰克福）"], [30, "到达（成田）"], [40, "进口清关处理中"]];
    const id: Record<string, string> = {};
    let n = 0;
    for (const [k, w] of Object.entries({ 按编码: "WH-DEMO-JP", 按名字: "Demo 大阪仓", 只写了字: "日本仓", 德国: "WH-DEMO-DE", 国内: "WH-DEMO-NB", 到了: "WH-DEMO-JP", 直邮: "WH-DEMO-JP", 签收: "WH-DEMO-JP" })) id[k] = await pkg(`DEMO-CP-T-${++n}`, track, w);
    id.没写仓 = await pkg("DEMO-CP-T-NONE", track);
    expect((await call(db, "PUT", `/api/forwarding/${id.直邮}/route`, { route: "direct" })).status).toBe(200);
    const day = new Date(Date.now() - 20 * 24 * H).toISOString().slice(0, 10);
    expect((await call(db, "PUT", `/api/forwarding/${id.到了}/inbound`, { inboundAt: `${day}T10:00:00+08:00` })).status).toBe(200);
    await db.update(packages).set({ stage: "delivered" }).where(eq(packages.id, id.签收!));
    const toJapan = { country: "JP", until: null };
    const v = await ports();
    expect(v.trips).toEqual({ [id.按编码!]: toJapan, [id.按名字!]: toJapan, [id.只写了字!]: toJapan, [id.德国!]: { country: "DE", until: null }, [id.到了!]: { country: "JP", until: Date.parse(`${day}T23:59:59+08:00`) } });

    // 五票在成田放行：算成田的
    for (let i = 0; i < 5; i++) await pkg(`DEMO-CP-NRT-${i}`, [...track, [50, "海关放行"]], "WH-DEMO-JP");
    expect((await ports()).ports.narita).toMatchObject({ label: "成田", n: 5, p50Hours: 10 });
    // 改了仓库，马上照新的算
    await call(db, "PUT", `/api/forwarding/${id.按编码}`, { forwarder: "myus", warehouse: "WH-DEMO-NB" });
    expect((await ports()).trips[id.按编码!]).toBeUndefined();
  });
});
