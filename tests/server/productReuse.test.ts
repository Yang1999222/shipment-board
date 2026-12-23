/* eslint-disable @typescript-eslint/no-explicit-any */
/** v2.28.0 添加包裹 · 复用商品信息：历史商品（同名合并）、常用商品（≤8）、复用商品图、备份。 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { eq } from "drizzle-orm";
import { createMemoryDb, type AppDb } from "../../server/db/client.ts";
import { applyMigrations } from "../../server/db/migrate.ts";
import { mediaImages, productPresets } from "../../server/db/schema.ts";
import { exportLedgerBackup, importLedgerBackup } from "../../server/services/ledgerBackup.ts";
import { MAX_PRESETS, productNameKey } from "../../server/services/productReuse.ts";
import { call } from "./googleFake.ts";

describe("复用商品信息", () => {
  let db: AppDb;
  let client: PGlite;
  beforeAll(async () => {
    const mem = await createMemoryDb();
    db = mem.db;
    client = mem.client;
    await applyMigrations(db);
  });
  afterAll(async () => {
    await client?.close();
  });

  const add = (body: Record<string, unknown>) => call(db, "POST", "/api/forwarding/add-package", body);
  const view = async () => (await call(db, "GET", "/api/product-presets")).json;

  it("同名合并：小写、空白不同也算同一个", () => {
    expect(productNameKey("  Acme  降噪耳机 ")).toBe(productNameKey("acme 降噪耳机"));
  });

  it("空台账：没有常用商品和历史", async () => {
    expect(await view()).toMatchObject({ ok: true, presets: [], history: [], max: MAX_PRESETS });
  });

  it("历史商品：同名合并、记次数、最近的在前，带转运商、仓库和商品图", async () => {
    const a = await add({ trackingNo: "DEMO-RU-0001", productName: "Acme 降噪耳机", platform: "日本亚马逊", forwarder: "buyandship", warehouse: "日本仓" });
    expect(a.status).toBe(201);
    await db.insert(mediaImages).values({
      orderId: a.json.orderId,
      orderItemId: a.json.orderItemId,
      kind: "product",
      isMain: true,
      mimeType: "image/png",
      byteSize: 4,
      data: Buffer.from("demo"),
      thumb: Buffer.from("dm"),
    });
    await new Promise((r) => setTimeout(r, 5));
    await add({ trackingNo: "DEMO-RU-0002", productName: "acme  降噪耳机" });
    await new Promise((r) => setTimeout(r, 5));
    await add({ trackingNo: "DEMO-RU-0003", productName: "Demo 手环", platform: "美国亚马逊", forwarder: "myus" });
    const v = await view();
    expect(v.history.map((h: any) => [h.name, h.uses])).toEqual([
      ["Demo 手环", 1],
      ["acme  降噪耳机", 2],
    ]);
    const ear = v.history[1];
    // 最近那次没填的，用更早的补上
    expect(ear).toMatchObject({ platform: "Amazon.co.jp", forwarder: "buyandship", warehouse: "日本仓" });
    expect(ear.imageId).toBeTruthy();
    expect(v.history[0]).toMatchObject({ platform: "Amazon.com", forwarder: "myus", imageId: null });
  });

  it("复用商品图：新包裹的商品行得到一份图（主图），原图不动；乱填的图编号不报错", async () => {
    const src = (await view()).history.find((h: any) => h.key === productNameKey("Acme 降噪耳机"));
    const r = await add({ trackingNo: "DEMO-RU-0004", productName: "Acme 降噪耳机", reuseImageId: src.imageId });
    expect(r.status).toBe(201);
    expect(r.json.imageId).toBeTruthy();
    expect(r.json.imageId).not.toBe(src.imageId);
    const [copy] = await db.select().from(mediaImages).where(eq(mediaImages.id, r.json.imageId));
    expect(copy).toMatchObject({ orderId: r.json.orderId, orderItemId: r.json.orderItemId, isMain: true, source: "reuse", kind: "product" });
    expect(Buffer.from(copy!.data).toString()).toBe("demo");
    expect(await db.select().from(mediaImages).where(eq(mediaImages.id, src.imageId))).toHaveLength(1);

    const bad = await add({ trackingNo: "DEMO-RU-0005", productName: "Demo 杯子", reuseImageId: "00000000-0000-4000-8000-000000000000" });
    expect(bad.status).toBe(201);
    expect(bad.json.imageId).toBeNull();
    expect((await add({ trackingNo: "DEMO-RU-0006", reuseImageId: 12 })).status).toBe(400);
  });

  it("保存为常用商品：同名只一条、最近用的排前、图和次数取自历史；关联已有订单时不存", async () => {
    const r = await add({ trackingNo: "DEMO-RU-0010", productName: "Acme 降噪耳机", platform: "日本亚马逊", forwarder: "buyandship", warehouse: "日本仓", savePreset: true });
    expect(r.json.presetSaved).toBe(true);
    await new Promise((r2) => setTimeout(r2, 5));
    await add({ trackingNo: "DEMO-RU-0011", productName: "Demo 手环", platform: "本地录入", savePreset: true });
    await new Promise((r2) => setTimeout(r2, 5));
    await add({ trackingNo: "DEMO-RU-0012", productName: "ACME 降噪耳机", savePreset: true });
    const v = await view();
    expect(v.presets.map((p: any) => p.name)).toEqual(["ACME 降噪耳机", "Demo 手环"]);
    expect(v.presets[0].uses).toBeGreaterThanOrEqual(4);
    expect(v.presets[0].imageId).toBeTruthy();
    // 本地录入不算采购来源；没存的从历史补
    expect(v.presets[1].platform).toBe("Amazon.com");

    const linked = await add({ trackingNo: "DEMO-RU-0013", orderId: r.json.orderId, productName: "Demo 链接", savePreset: true });
    expect(linked.json.presetSaved).toBe(false);
    expect((await call(db, "POST", "/api/product-presets", { name: "  " })).status).toBe(400);
  });

  it("最多 8 个：超出时删掉最久没用的；可以去掉一个", async () => {
    for (let i = 0; i < MAX_PRESETS + 2; i++) {
      expect((await call(db, "POST", "/api/product-presets", { name: `Demo 商品 ${i}` })).status).toBe(200);
      await new Promise((r) => setTimeout(r, 3));
    }
    const v = await view();
    expect(v.presets).toHaveLength(MAX_PRESETS);
    expect(v.presets[0].name).toBe(`Demo 商品 ${MAX_PRESETS + 1}`);
    expect(await db.select().from(productPresets)).toHaveLength(MAX_PRESETS);
    const id = v.presets[0].id;
    expect((await call(db, "DELETE", `/api/product-presets/${id}`)).status).toBe(200);
    expect((await call(db, "DELETE", `/api/product-presets/${id}`)).status).toBe(404);
    expect((await call(db, "DELETE", "/api/product-presets/not-a-uuid")).status).toBe(404);
  });

  it("备份带上常用商品，恢复后一样", async () => {
    const payload = await exportLedgerBackup(db);
    expect(payload.productPresets).toHaveLength(MAX_PRESETS - 1);
    const mem = await createMemoryDb();
    await applyMigrations(mem.db);
    await importLedgerBackup(mem.db, JSON.parse(JSON.stringify(payload)));
    const rows = await mem.db.select().from(productPresets);
    expect(rows.map((r) => r.name).sort()).toEqual(payload.productPresets!.map((r) => r.name).sort());
    await mem.client.close();
  });
});
