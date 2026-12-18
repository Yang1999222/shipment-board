/* eslint-disable @typescript-eslint/no-explicit-any */
/** v2.44.0 转运标签：常用预设、关键词自动识别、手动去掉后不再自动打、新订单 / 添加包裹时识别、备份带上来源。 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { createMemoryDb, type AppDb } from "../../server/db/client.ts";
import { applyMigrations } from "../../server/db/migrate.ts";
import { exportLedgerBackup } from "../../server/services/ledgerBackup.ts";
import { call } from "./googleFake.ts";

describe("转运标签", () => {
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
  async function makeOrder(name: string) {
    seq += 1;
    const r = await call(db, "POST", "/api/orders", {
      platform: "Demo Shop",
      orderNo: `DEMO-ST-${seq}`,
      items: [{ name, quantity: 1 }],
      package: { carrier: "Demo Express", trackingNo: `DEMO-ST-${seq}` },
    });
    expect(r.status).toBe(201);
    return r.json.order as any;
  }
  const tagsNow = async () => (await call(db, "GET", "/api/tags")).json.tags as any[];
  const tagIdsOf = async (orderId: string) => (await call(db, "GET", `/api/orders/${orderId}`)).json.order.tagIds as string[];

  it("presets: adds the six, links an existing same-name tag, and tags matching orders", async () => {
    const power = await makeOrder("Acme 充电宝 10000mAh");
    const perfume = await makeOrder("Demo 香水 50ml");
    const own = await call(db, "POST", "/api/tags", { name: "易碎", color: "red" });
    expect(own.status).toBe(201);

    const r = await call(db, "POST", "/api/tags/presets");
    expect(r.status).toBe(200);
    expect(r.json).toMatchObject({ ok: true, added: 5, linked: 1 });
    expect(r.json.tagged).toBeGreaterThanOrEqual(2);

    const list = await tagsNow();
    const battery = list.find((t) => t.preset === "battery");
    const fragile = list.find((t) => t.preset === "fragile");
    expect(battery).toMatchObject({ name: "带电", icon: "⚡", auto: true });
    expect(battery.keywords).toContain("充电宝");
    expect(fragile).toMatchObject({ id: own.json.tag.id, color: "red", icon: "✧", auto: true });
    expect(list.find((t) => t.preset === "insured")).toMatchObject({ auto: false, keywords: [] });

    expect(await tagIdsOf(power.id)).toContain(battery.id);
    expect(await tagIdsOf(perfume.id)).toContain(list.find((t) => t.preset === "liquid").id);

    const again = await call(db, "POST", "/api/tags/presets");
    expect(again.json).toMatchObject({ added: 0, linked: 0, tagged: 0 });
  });

  it("new orders are tagged on create; a removed auto tag stays removed", async () => {
    const battery = (await tagsNow()).find((t) => t.preset === "battery");
    const o = await makeOrder("Acme 蓝牙耳机 Pro");
    expect(await tagIdsOf(o.id)).toEqual([battery.id]);

    const off = await call(db, "PUT", `/api/orders/${o.id}/tags`, { tagIds: [] });
    expect(off.json.tagIds).toEqual([]);
    const rerun = await call(db, "POST", "/api/tags/auto-apply");
    expect(rerun.json.ok).toBe(true);
    expect(await tagIdsOf(o.id)).toEqual([]);
    expect((await tagsNow()).find((t) => t.id === battery.id).count).toBe(1); // 去掉的那单不算

    // putting it back by hand makes it a manual tag again
    await call(db, "POST", `/api/tags/${battery.id}/orders`, { orderIds: [o.id], on: true });
    expect(await tagIdsOf(o.id)).toEqual([battery.id]);
    // removing it again (even though it is manual now) still keeps auto-tagging away
    await call(db, "POST", `/api/tags/${battery.id}/orders`, { orderIds: [o.id], on: false });
    expect(await tagIdsOf(o.id)).toEqual([]);
    await call(db, "POST", "/api/tags/auto-apply");
    expect(await tagIdsOf(o.id)).toEqual([]);
  });

  it("add-package with a product name is tagged too", async () => {
    const r = await call(db, "POST", "/api/forwarding/add-package", { trackingNo: "DEMO-ST-PKG-1", productName: "Demo 陶瓷杯" });
    expect(r.status).toBe(201);
    const fragile = (await tagsNow()).find((t) => t.preset === "fragile");
    expect(await tagIdsOf(r.json.orderId)).toEqual([fragile.id]);
  });

  it("saving keywords with auto on tags existing orders; auto without keywords stays off", async () => {
    const o = await makeOrder("Acme 木箱 定制");
    const reinforce = (await tagsNow()).find((t) => t.preset === "reinforce");
    const none = await call(db, "PUT", `/api/tags/${reinforce.id}`, { auto: true });
    expect(none.json.tag.auto).toBe(false);
    const r = await call(db, "PUT", `/api/tags/${reinforce.id}`, { keywords: "木箱，  木箱、 定制家具", auto: true });
    expect(r.status).toBe(200);
    expect(r.json.tag).toMatchObject({ auto: true, keywords: ["木箱", "定制家具"] });
    expect(r.json.tagged).toBe(1);
    expect(await tagIdsOf(o.id)).toContain(reinforce.id);
  });

  it("backup keeps the tag rules and the source of each order tag", async () => {
    const b = (await exportLedgerBackup(db)) as any;
    const t = b.tags.find((x: any) => x.preset === "battery");
    expect(t.keywords.length).toBeGreaterThan(0);
    expect(t.autoTag).toBe(true);
    const sources = new Set(b.orderTags.map((x: any) => x.source));
    expect(sources.has("auto")).toBe(true);
    expect(sources.has("dismissed")).toBe(true);
  });
});
