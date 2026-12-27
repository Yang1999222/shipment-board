/* eslint-disable @typescript-eslint/no-explicit-any */
/** 发票附件：收 PDF、怎么给出去、跟着单子搬来搬去一个字节不差、帮手拿不到。文件和单号全是编的。 */
import { createHash } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { eq, inArray } from "drizzle-orm";
import { createMemoryDb, type AppDb } from "../../server/db/client.ts";
import { applyMigrations } from "../../server/db/migrate.ts";
import { deletedShipments, mediaImages, orderItems, orderPackages, orders, packageForwarding, packages } from "../../server/db/schema.ts";
import { runAs, type Identity } from "../../server/identity.ts";
import { pdfDisposition } from "../../server/routes/images.ts";
import { exportLedgerBackup, importLedgerBackup } from "../../server/services/ledgerBackup.ts";
import { ensurePackageLeg } from "../../server/services/packageLegs.ts";
import { call } from "./googleFake.ts";

// 每种字节都有：哪一步当文字处理过，就会对不上
const PDF = Buffer.concat([Buffer.from("%PDF-1.4\n"), Buffer.from(Array.from({ length: 1024 }, (_, i) => i % 256)), Buffer.from("\n%%EOF\n")]);
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(40, 1)]);
const JPG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(40, 2)]);
const WEBP = Buffer.concat([Buffer.from("RIFF"), Buffer.alloc(4), Buffer.from("WEBP"), Buffer.alloc(20, 3)]);
const b64 = (b: Buffer) => b.toString("base64");
const TEN_MB = 10 * 1024 * 1024;

let db: AppDb;
let client: PGlite;
let n = 0;
beforeAll(async () => {
  ({ db, client } = await createMemoryDb());
  await applyMigrations(db);
}, 60_000);
afterAll(() => client.close());

/** 一张单一个包裹 */
async function order(trackingNo = `JD94000000${++n}`, orderNo = `DEMO-INV-${++n}`) {
  const [o] = await db.insert(orders).values({ platform: "Amazon.co.jp", orderNo, currency: "JPY", amount: "3000" }).returning();
  await db.insert(orderItems).values({ orderId: o!.id, name: "DEMO 保温杯 480ml", quantity: 1 });
  const [p] = await db.insert(packages).values({ carrier: "京东", trackingNo, stage: "in_transit" }).returning();
  await db.insert(orderPackages).values({ orderId: o!.id, packageId: p!.id });
  await ensurePackageLeg(db, p!.id);
  return { id: o!.id, pkg: p!.id };
}
const up = (orderId: string, body: Record<string, unknown> = {}) => call(db, "POST", "/api/images", { orderId, kind: "invoice", data: b64(PDF), fileName: "发票 DEMO.pdf", ...body });
const added = async (orderId: string, body: Record<string, unknown> = {}) => {
  const r = await up(orderId, body);
  expect(r.status, r.text).toBe(200);
  return r.json.image as Record<string, any>;
};
const ok = async (method: string, path: string, body?: object) => {
  const r = await call(db, method, path, body);
  expect(r.status, `${method} ${path} ${r.text.slice(0, 300)}`).toBeLessThan(300);
  expect(r.json?.ok, r.text.slice(0, 300)).not.toBe(false);
  return r.json;
};
/** 库里存的那几行，字节换成指纹 */
const stored = async (ids: string[], from = db) =>
  (await from.select().from(mediaImages).where(inArray(mediaImages.id, ids)).orderBy(mediaImages.id)).map((r) => ({ ...r, data: createHash("sha256").update(r.data).digest("hex"), thumb: r.thumb && createHash("sha256").update(r.thumb).digest("hex") }));
/** 一张单上放：挂订单的发票、挂包裹的发票、PDF 面单、带缩略图的图片发票 */
async function papers(o: { id: string; pkg: string }) {
  const list = [
    await added(o.id),
    await added(o.id, { packageId: o.pkg, fileName: "包裹的发票.pdf" }),
    await added(o.id, { kind: "label", packageId: o.pkg, fileName: "面单.pdf" }),
    await added(o.id, { data: b64(JPG), thumb: b64(WEBP), width: 800, height: 600, fileName: "拍的发票.jpg" }),
  ];
  return list.map((i) => i.id as string).sort();
}

describe("收", () => {
  it("发票、面单、订单截图、其他都收 PDF：没有缩略图和宽高，传了也不存", async () => {
    const o = await order();
    for (const kind of ["invoice", "label", "order_shot", "other"]) {
      const image = await added(o.id, { kind, packageId: o.pkg, thumb: b64(JPG), width: 800, height: 600 });
      expect(image).toMatchObject({ kind, orderId: o.id, packageId: o.pkg, orderItemId: null, isMain: false, mimeType: "application/pdf", hasThumb: false, width: null, height: null, byteSize: PDF.length, fileName: "发票 DEMO.pdf" });
      expect((await stored([image.id]))[0]).toMatchObject({ thumb: null, data: createHash("sha256").update(PDF).digest("hex") });
    }
    // 不存的缩略图坏了也不拦
    expect((await up(o.id, { thumb: "@@@" })).status).toBe(200);
    expect((await added(o.id)).packageId).toBeNull();
    expect((await up(o.id, { packageId: (await order()).pkg })).status).toBe(400);
  });

  it("发票也收 JPG、PNG、WEBP，和别的图片一样带缩略图", async () => {
    const o = await order();
    for (const [data, mimeType] of [[JPG, "image/jpeg"], [PNG, "image/png"], [WEBP, "image/webp"]] as const)
      expect(await added(o.id, { data: b64(data), thumb: b64(JPG), width: 800, height: 600, fileName: "x.pdf" })).toMatchObject({ kind: "invoice", mimeType, hasThumb: true, width: 800, height: 600 });
  });

  it("商品图、入库实拍、签收照片不收 PDF，说清楚放哪", async () => {
    const o = await order();
    for (const kind of ["product", "inbound", "delivery"]) {
      const r = await up(o.id, { kind, packageId: o.pkg });
      expect([r.status, r.json.code, r.json.message]).toEqual([415, "unsupported_type", "PDF 只能放在单据或发票里"]);
    }
    expect((await call(db, "GET", `/api/images?orderId=${o.id}`)).json.images).toEqual([]);
  });

  it("只看文件头，不信名字和报的类型", async () => {
    const o = await order();
    expect((await added(o.id, { data: `data:image/png;base64,${b64(PDF)}`, fileName: "a.png" })).mimeType).toBe("application/pdf");
    for (const fake of ["<html><script>alert(1)</script>", " %PDF-1.4", "%PDF", "PK\u0003\u0004%PDF-"]) {
      const r = await up(o.id, { data: `data:application/pdf;base64,${b64(Buffer.from(fake))}`, fileName: "a.pdf" });
      expect([r.status, r.json.message], fake).toEqual([415, "只支持 JPG、PNG、WEBP 图片和 PDF"]);
    }
  });

  it("10 MB 以内收，多一个字节就不收；一单还是 100 个", async () => {
    const o = await order();
    const big = Buffer.concat([PDF, Buffer.alloc(TEN_MB - PDF.length, 7)]);
    const image = await added(o.id, { data: b64(big) });
    expect((await call(db, "GET", `/api/images/${image.id}/full`)).raw.equals(big)).toBe(true);
    const over = await up(o.id, { data: b64(Buffer.concat([big, Buffer.from([7])])) });
    expect([over.status, over.json.message]).toEqual([413, "文件超过 10 MB"]);
    await db.insert(mediaImages).values(Array.from({ length: 98 }, () => ({ orderId: o.id, kind: "invoice", mimeType: "application/pdf", byteSize: PDF.length, data: PDF })));
    expect((await up(o.id)).status).toBe(200);
    expect((await up(o.id)).json.code).toBe("too_many");
  });
});

describe("给", () => {
  it("/full 原样给、在新标签里显示；/thumb 一律 404", async () => {
    const o = await order();
    const pdf = await added(o.id, { fileName: "領収書「12月」\r\nX-Bad: 1\".pdf" });
    const full = await call(db, "GET", `/api/images/${pdf.id}/full`);
    expect(full.status).toBe(200);
    expect(full.raw.equals(PDF)).toBe(true);
    expect(full.headers).toMatchObject({
      "content-type": "application/pdf",
      "content-length": String(PDF.length),
      "cache-control": "private, max-age=31536000, immutable",
      "content-security-policy": "default-src 'none'; sandbox; frame-ancestors 'none'",
      "content-disposition": `inline; filename*=UTF-8''${encodeURIComponent('領収書「12月」X-Bad: 1".pdf')}`,
    });
    const thumb = await call(db, "GET", `/api/images/${pdf.id}/thumb`);
    expect([thumb.status, thumb.json.code, thumb.raw.includes("%PDF")]).toEqual([404, "not_found", false]);
    // 发票不是商品图：库存那边的缩略图、列表的主图都拿不到它
    expect((await call(db, "GET", `/api/stock/thumb/${pdf.id}`)).status).toBe(404);
    expect((await call(db, "GET", `/api/images/main-thumbs?orderIds=${o.id}`)).json.thumbs).toEqual({});
    expect((await call(db, "POST", `/api/images/${pdf.id}/main`)).status).toBe(400);
  });

  it("库里类型写错的 PDF（比如别处导进来的）也按 PDF 给", async () => {
    const o = await order();
    const [r] = await db.insert(mediaImages).values({ orderId: o.id, kind: "product", mimeType: "image/png", byteSize: PDF.length, data: PDF, thumb: JPG }).returning();
    const full = await call(db, "GET", `/api/images/${r!.id}/full`);
    expect([full.headers["content-type"], full.headers["content-disposition"]]).toEqual(["application/pdf", `inline; filename*=UTF-8''${encodeURIComponent("附件.pdf")}`]);
    for (const path of [`/api/images/${r!.id}/thumb`, `/api/stock/thumb/${r!.id}`]) expect((await call(db, "GET", path)).status, path).toBe(404);
  });

  it("图片的响应头没变", async () => {
    const o = await order();
    const img = await added(o.id, { data: b64(PNG), thumb: b64(JPG) });
    for (const v of ["full", "thumb"]) {
      const { headers } = await call(db, "GET", `/api/images/${img.id}/${v}`);
      expect([headers["content-security-policy"], headers["content-disposition"]]).toEqual(["default-src 'none'; sandbox", undefined]);
    }
  });

  it("文件名里什么字都安全，存下来一定是 .pdf", () => {
    const name = (s: string | null) => {
      const head = pdfDisposition(s);
      expect(head).toMatch(/^inline; filename\*=UTF-8''[A-Za-z0-9!._~%-]+$/);
      return decodeURIComponent(head.split("''")[1]!);
    };
    expect(name("发票 (1) 'a'*.pdf")).toBe("发票 (1) 'a'*.pdf");
    expect(name("a\r\nSet-Cookie: x=1; \"b\".pdf")).toBe("aSet-Cookie: x=1; \"b\".pdf");
    expect(name("../../etc/发票.PDF")).toBe(".._.._etc_发票.PDF");
    expect(name("a\\b.html")).toBe("a_b.html.pdf");
    // 反着写的字符能把 fdp.exe 装成 exe.pdf；截断剩半个的表情转码会报错
    expect(name("发票\u202Efdp.exe")).toBe("发票fdp.exe.pdf");
    expect(name("发票\uD83D")).toBe("发票.pdf");
    for (const empty of [null, "", " \n "]) expect(name(empty)).toBe("附件.pdf");
  });
});

describe("跟着单子走，一个字节不差", () => {
  it("导出台账再导入另一个库", async () => {
    const ids = await papers(await order());
    const before = await stored(ids);
    const backup = JSON.parse(JSON.stringify(await exportLedgerBackup(db)));
    const other = await createMemoryDb();
    await applyMigrations(other.db);
    await importLedgerBackup(other.db, backup);
    expect(await stored(ids, other.db)).toEqual(before);
    expect((await call(other.db, "GET", `/api/images/${before.find((r) => r.mimeType === "application/pdf")!.id}/full`)).raw.equals(PDF)).toBe(true);
    await other.client.close();
  });

  it("删掉整单再恢复；进了最近删除也能导出导入再恢复", async () => {
    const o = await order();
    const ids = await papers(o);
    const before = await stored(ids);
    await ok("POST", "/api/shipments/delete", { items: [{ orderId: o.id, packageId: o.pkg }] });
    expect(await stored(ids)).toEqual([]);
    const trash = (await db.select().from(deletedShipments).where(eq(deletedShipments.orderId, o.id))).map((r) => r.id);
    const backup = JSON.parse(JSON.stringify(await exportLedgerBackup(db)));

    await ok("POST", "/api/trash/restore", { ids: trash });
    expect(await stored(ids)).toEqual(before);

    const other = await createMemoryDb();
    await applyMigrations(other.db);
    await importLedgerBackup(other.db, backup);
    expect((await call(other.db, "POST", "/api/trash/restore", { ids: trash })).json.failed).toEqual([]);
    expect(await stored(ids, other.db)).toEqual(before);
    await other.client.close();
  });

  it("合并订单：都到留下的单上；撤销合并：各回各的", async () => {
    const same = `JD9500000${++n}`;
    const [keep, drop] = [await order(same, "订单编号 250-9400001-1000001"), await order(same, "250-9400001-1000001")];
    const mine = await papers(keep);
    const theirs = await papers(drop);
    const before = await stored([...mine, ...theirs]);
    await ok("POST", "/api/orders/merge", { keepId: keep.id, dropIds: [drop.id] });
    const merged = await stored([...mine, ...theirs]);
    // 只有挂在哪张单、哪个包裹变了
    expect(merged.map((r, i) => ({ ...r, orderId: before[i]!.orderId, packageId: before[i]!.packageId }))).toEqual(before);
    expect(new Set(merged.map((r) => r.orderId))).toEqual(new Set([keep.id]));
    expect((await call(db, "GET", `/api/images?orderId=${keep.id}`)).json.images).toHaveLength(8);
    // 挂在包裹上的，包裹还在、还是这张单的
    const boxes = new Set((await db.select().from(orderPackages).where(eq(orderPackages.orderId, keep.id))).map((l) => l.packageId));
    for (const r of merged.filter((x) => x.packageId)) expect(boxes.has(r.packageId!)).toBe(true);

    const trash = (await db.select().from(deletedShipments).where(eq(deletedShipments.orderId, drop.id))).map((r) => r.id);
    await ok("POST", "/api/trash/restore", { ids: trash });
    expect(await stored([...mine, ...theirs])).toEqual(before);
  });

  it("合箱、拆开合箱都不动它", async () => {
    const [a, b] = [await order(), await order()];
    await db.insert(packageForwarding).values([a.pkg, b.pkg].map((packageId) => ({ packageId, forwarder: "buyandship", warehouse: "日本仓" })));
    const ids = [...(await papers(a)), ...(await papers(b))].sort();
    const before = await stored(ids);
    const box = await ok("POST", "/api/consolidations", { packageIds: [a.pkg, b.pkg], trackingNo: `JD9600000${++n}`, carrier: "京东" });
    expect(await stored(ids)).toEqual(before);
    await ok("DELETE", `/api/consolidations/${box.id}`);
    expect(await stored(ids)).toEqual(before);
  });

  it("解绑包裹：包裹没了，单据和发票退回挂在订单上；别的单的不动", async () => {
    const o = await order();
    const ids = await papers(o);
    const photo = await added(o.id, { kind: "delivery", packageId: o.pkg, data: b64(JPG) });
    const before = await stored(ids);
    await ok("DELETE", `/api/orders/${o.id}/packages/${o.pkg}`);
    expect(await db.select().from(packages).where(eq(packages.id, o.pkg))).toEqual([]);
    expect(await stored(ids)).toEqual(before.map((r) => ({ ...r, packageId: null })));
    expect(await stored([photo.id])).toEqual([]);

    // 两张单共用的包裹：只退这一张单的
    const [a, b] = [await order(), await order()];
    await db.insert(orderPackages).values({ orderId: b.id, packageId: a.pkg });
    const [mine, theirs] = [await added(a.id, { packageId: a.pkg }), await added(b.id, { packageId: a.pkg })];
    await ok("DELETE", `/api/orders/${a.id}/packages/${a.pkg}`);
    expect((await stored([mine.id]))[0]!.packageId).toBeNull();
    expect((await stored([theirs.id]))[0]!.packageId).toBe(a.pkg);
  });

  it("删除一张发票", async () => {
    const o = await order();
    const image = await added(o.id);
    await ok("DELETE", `/api/images/${image.id}`);
    expect((await call(db, "GET", `/api/images/${image.id}/full`)).status).toBe(404);
  });
});

it("帮手：列表、原件、缩略图、库存的缩略图都拿不到发票，也不能传、不能删", async () => {
  const o = await order();
  const ids = await papers(o);
  const helper = { kind: "member", id: "00000000-0000-4000-8000-00000000d001", name: "DEMO 帮手", role: "helper" } as unknown as Identity;
  const as = (method: string, path: string, body?: unknown) => runAs(helper, () => call(db, method, path, body));
  for (const id of ids) {
    for (const v of ["full", "thumb"]) {
      const r = await as("GET", `/api/images/${id}/${v}`);
      expect([r.status, r.json?.code]).toEqual([403, "helper_forbidden"]);
    }
    expect((await as("GET", `/api/stock/thumb/${id}`)).status).toBe(404);
    expect((await as("DELETE", `/api/images/${id}`)).status).toBe(403);
  }
  expect((await as("GET", `/api/images?orderId=${o.id}`)).status).toBe(403);
  expect((await as("POST", "/api/images", { orderId: o.id, kind: "invoice", data: b64(PDF) })).status).toBe(403);
  expect(await stored(ids)).toHaveLength(4);
});
