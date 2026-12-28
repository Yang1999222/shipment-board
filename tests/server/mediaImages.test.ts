/* eslint-disable @typescript-eslint/no-explicit-any */
/** v2.13.0 商品 / 运单图片：上传、格式和大小检查、主图、删除、备份。 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { eq } from "drizzle-orm";
import { createMemoryDb, type AppDb } from "../../server/db/client.ts";
import { applyMigrations } from "../../server/db/migrate.ts";
import { orderItems, orderPackages, orders, packages } from "../../server/db/schema.ts";
import { exportLedgerBackup, importLedgerBackup } from "../../server/services/ledgerBackup.ts";
import { decodeBase64, sniffImage } from "../../server/services/mediaImages.ts";
import { call } from "./googleFake.ts";

// 最小的合法文件头就够：服务端只看头几个字节。
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(40, 1)]);
const JPG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(40, 2)]);
const WEBP = Buffer.concat([Buffer.from("RIFF"), Buffer.alloc(4), Buffer.from("WEBP"), Buffer.alloc(20, 3)]);
const b64 = (b: Buffer) => b.toString("base64");

describe("sniffImage / decodeBase64", () => {
  it("trusts file headers, not names", () => {
    expect(sniffImage(PNG)).toBe("image/png");
    expect(sniffImage(JPG)).toBe("image/jpeg");
    expect(sniffImage(WEBP)).toBe("image/webp");
    expect(sniffImage(Buffer.from("<svg onload=alert(1)>"))).toBe(null);
    expect(sniffImage(Buffer.from("GIF89a"))).toBe(null);
  });
  it("decodes strict base64, with or without a data: prefix", () => {
    expect(decodeBase64(`data:image/png;base64,${b64(PNG)}`, 1000)).toEqual(PNG);
    expect(decodeBase64("not base64!", 1000)).toBe(null);
    expect(decodeBase64("", 1000)).toBe(null);
    expect(decodeBase64(b64(Buffer.alloc(3000)), 1000)).toBe("too_large");
  });
});

describe("图片接口", () => {
  let db: AppDb;
  let client: PGlite;
  let orderId = "";
  let otherOrder = "";
  let item1 = "";
  let item2 = "";
  let pkg = "";
  let otherPkg = "";

  beforeAll(async () => {
    const mem = await createMemoryDb();
    db = mem.db;
    client = mem.client;
    await applyMigrations(db);
    const [o] = await db.insert(orders).values({ platform: "Demo Shop", orderNo: "DEMO-O-1" }).returning();
    const [o2] = await db.insert(orders).values({ platform: "Demo Shop", orderNo: "DEMO-O-2" }).returning();
    orderId = o!.id;
    otherOrder = o2!.id;
    const its = await db
      .insert(orderItems)
      .values([
        { orderId, name: "Acme 手环", quantity: 1 },
        { orderId, name: "Acme 表带", quantity: 2 },
      ])
      .returning();
    item1 = its[0]!.id;
    item2 = its[1]!.id;
    const [p] = await db.insert(packages).values({ trackingNo: "DEMO-INT-1", stage: "in_transit" }).returning();
    const [p2] = await db.insert(packages).values({ trackingNo: "DEMO-INT-2", stage: "in_transit" }).returning();
    pkg = p!.id;
    otherPkg = p2!.id;
    await db.insert(orderPackages).values([
      { orderId, packageId: pkg },
      { orderId: otherOrder, packageId: otherPkg },
    ]);
  });
  afterAll(async () => {
    await client?.close();
  });

  const up = (body: Record<string, unknown>) =>
    call(db, "POST", "/api/images", { orderId, kind: "product", data: b64(PNG), fileName: "a.png", ...body });

  it("first product image of a line becomes the main one; later ones don't unless asked", async () => {
    const a = await up({ orderItemId: item1, thumb: b64(JPG), width: 800, height: 600 });
    expect(a.status).toBe(200);
    expect(a.json.image).toMatchObject({ kind: "product", isMain: true, mimeType: "image/png", width: 800, hasThumb: true });
    const b = await up({ orderItemId: item1, data: b64(JPG), fileName: "b.jpg" });
    expect(b.json.image.isMain).toBe(false);
    const c = await up({ orderItemId: item1, data: b64(WEBP), isMain: true });
    expect(c.json.image.isMain).toBe(true);
    const other = await up({ orderItemId: item2 });
    expect(other.json.image.isMain).toBe(true);

    const list = await call(db, "GET", `/api/images?orderId=${orderId}`);
    const line1 = list.json.images.filter((i: any) => i.orderItemId === item1);
    expect(line1.filter((i: any) => i.isMain).map((i: any) => i.id)).toEqual([c.json.image.id]);
    expect(list.json.images[0].isMain).toBe(true);
    expect(JSON.stringify(list.json)).not.toContain(b64(PNG));

    // set main, then delete the main one: the oldest left takes over
    expect((await call(db, "POST", `/api/images/${b.json.image.id}/main`)).status).toBe(200);
    expect((await call(db, "DELETE", `/api/images/${b.json.image.id}`)).status).toBe(200);
    const after = (await call(db, "GET", `/api/images?orderId=${orderId}`)).json.images.filter((i: any) => i.orderItemId === item1);
    expect(after.filter((i: any) => i.isMain).map((i: any) => i.id)).toEqual([a.json.image.id]);
    expect((await call(db, "DELETE", `/api/images/${b.json.image.id}`)).status).toBe(404);
  });

  it("serves bytes with the sniffed type and long cache", async () => {
    const a = await up({ kind: "inbound", packageId: pkg, data: b64(JPG), thumb: b64(WEBP) });
    expect(a.json.image).toMatchObject({ kind: "inbound", packageId: pkg, isMain: false, orderItemId: null });
    const full = await call(db, "GET", `/api/images/${a.json.image.id}/full`);
    expect(full.status).toBe(200);
    expect(full.headers["content-type"]).toBe("image/jpeg");
    expect(full.headers["cache-control"]).toContain("immutable");
    expect(full.raw.equals(JPG)).toBe(true);
    const th = await call(db, "GET", `/api/images/${a.json.image.id}/thumb`);
    expect(th.headers["content-type"]).toBe("image/webp");
    expect(th.raw.equals(WEBP)).toBe(true);
    // no thumb stored → full image
    const noThumb = await up({ kind: "delivery", packageId: pkg });
    expect((await call(db, "GET", `/api/images/${noThumb.json.image.id}/thumb`)).raw.equals(PNG)).toBe(true);
    expect((await call(db, "GET", `/api/images/00000000-0000-4000-8000-000000000000/full`)).status).toBe(404);
  });

  it("rejects bad input", async () => {
    expect((await up({ data: b64(Buffer.from("<svg/>")) })).status).toBe(415);
    expect((await up({ data: "@@@" })).status).toBe(400);
    expect((await up({ kind: "avatar" })).status).toBe(400);
    expect((await up({ kind: "inbound" })).status).toBe(400); // no package
    expect((await up({ kind: "inbound", packageId: otherPkg })).status).toBe(400); // other order's package
    expect((await up({ orderItemId: "00000000-0000-4000-8000-000000000000" })).status).toBe(400);
    expect((await up({ orderId: "00000000-0000-4000-8000-000000000000" })).status).toBe(404);
    expect((await up({ thumb: b64(Buffer.from("nope")) })).status).toBe(415);
    const inbound = (await call(db, "GET", `/api/images?orderId=${orderId}`)).json.images.find((i: any) => i.kind === "inbound");
    expect((await call(db, "POST", `/api/images/${inbound.id}/main`)).status).toBe(400);
  });

  it("v2.32.0 单据图（面单 / 订单截图 / 其他）挂在订单上，包裹可选，不当主图", async () => {
    const shot = await up({ kind: "order_shot", data: b64(JPG), fileName: "粘贴的截图-101530.png", source: "paste" });
    expect(shot.status).toBe(200);
    expect(shot.json.image).toMatchObject({ kind: "order_shot", packageId: null, orderItemId: null, isMain: false, source: "paste" });
    const label = await up({ kind: "label", packageId: pkg, data: b64(WEBP) });
    expect(label.json.image).toMatchObject({ kind: "label", packageId: pkg, isMain: false });
    expect((await up({ kind: "other" })).json.image).toMatchObject({ kind: "other", isMain: false });
    expect((await up({ kind: "label", packageId: otherPkg })).status).toBe(400); // other order's package
    expect((await call(db, "POST", `/api/images/${shot.json.image.id}/main`)).status).toBe(400);
    for (const id of [shot.json.image.id, label.json.image.id]) await call(db, "DELETE", `/api/images/${id}`);
    const others = (await call(db, "GET", `/api/images?orderId=${orderId}`)).json.images.filter((i: any) => i.kind === "other");
    for (const i of others) await call(db, "DELETE", `/api/images/${i.id}`);
  });

  it("v3.11.0 放错类别的能改：主图让出来、改回来，PDF 和包裹的照片不行", async () => {
    const [o] = await db.insert(orders).values({ platform: "Demo Shop", orderNo: "DEMO-O-KIND" }).returning();
    const [line, gone] = await db.insert(orderItems).values([{ orderId: o!.id, name: "DEMO 杯子" }, { orderId: o!.id, name: "DEMO 退了的", cancelled: true }]).returning();
    const [box] = await db.insert(packages).values({ trackingNo: "DEMO-INT-KIND", stage: "in_transit" }).returning();
    await db.insert(orderPackages).values({ orderId: o!.id, packageId: box!.id });
    const put = async (body: Record<string, unknown>) => (await up({ orderId: o!.id, ...body })).json.image.id as string;
    const change = (id: string, kind: unknown) => call(db, "POST", `/api/images/${id}/kind`, { kind });
    const all = async () => new Map<string, any>((await call(db, "GET", `/api/images?orderId=${o!.id}`)).json.images.map((i: any) => [i.id, i]));

    // 粘贴的商品图以前算订单截图：改成商品图，挂到唯一那样商品上，当主图
    const shot = await put({ kind: "order_shot", packageId: box!.id });
    expect((await change(shot, "product")).json).toEqual({ ok: true });
    expect((await all()).get(shot)).toMatchObject({ kind: "product", orderItemId: line!.id, packageId: null, isMain: true });
    // 已经有主图的，后来的不抢
    const second = await put({ kind: "other" });
    await change(second, "product");
    expect((await all()).get(second)).toMatchObject({ kind: "product", isMain: false });
    // 主图改成单据，剩下那张接着当主图
    await change(shot, "label");
    expect([(await all()).get(shot), (await all()).get(second)]).toMatchObject([{ kind: "label", orderItemId: null, isMain: false }, { kind: "product", isMain: true }]);

    const pdf = await put({ kind: "invoice", data: b64(Buffer.from("%PDF-1.4 demo")), fileName: "a.pdf" });
    expect((await change(pdf, "product")).status).toBe(415);
    expect((await change(pdf, "other")).status).toBe(200);
    const photo = await put({ kind: "inbound", packageId: box!.id });
    expect((await change(photo, "product")).status).toBe(400);
    for (const bad of ["inbound", "x", null, 3]) expect((await change(shot, bad)).status, String(bad)).toBe(400);
    expect((await change("00000000-0000-4000-8000-000000000000", "label")).status).toBe(404);
    expect((await change("x", "label")).status).toBe(404);

    // 有两样商品的：分不清是哪样的图，算整单的
    await db.update(orderItems).set({ cancelled: false }).where(eq(orderItems.id, gone!.id));
    await change(shot, "product");
    expect((await all()).get(shot)).toMatchObject({ kind: "product", orderItemId: null, isMain: true });
  });

  it("main-thumbs: one product image per order, main first; others and bad ids left out (v2.16.0)", async () => {
    const list = (await call(db, "GET", `/api/images?orderId=${orderId}`)).json.images as { id: string; kind: string; isMain: boolean }[];
    const main = list.find((i) => i.kind === "product" && i.isMain)!;
    const r = await call(db, "GET", `/api/images/main-thumbs?orderIds=${orderId},${otherOrder},nope,${orderId}`);
    expect(r.status).toBe(200);
    expect(r.json.thumbs).toEqual({ [orderId]: main.id });
    expect((await call(db, "GET", "/api/images/main-thumbs")).json.thumbs).toEqual({});
  });

  it("goes into the ledger backup and comes back byte-for-byte; deleting the order removes them", async () => {
    const backup = await exportLedgerBackup(db);
    expect(backup.mediaImages?.length).toBeGreaterThan(0);
    const one = backup.mediaImages!.find((i) => i.kind === "inbound")!;
    expect(typeof one.data).toBe("string");

    const mem = await createMemoryDb();
    await applyMigrations(mem.db);
    await importLedgerBackup(mem.db, JSON.parse(JSON.stringify(backup)));
    const back = await call(mem.db, "GET", `/api/images/${one.id}/full`);
    expect(back.raw.equals(JPG)).toBe(true);
    await mem.client.close();

    const { eq } = await import("drizzle-orm");
    await db.delete(orders).where(eq(orders.id, orderId));
    expect((await call(db, "GET", `/api/images?orderId=${orderId}`)).json.images).toEqual([]);
  });
});
