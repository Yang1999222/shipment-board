/** v3 品牌（R4.2–R4.4）：新商品自动带品牌；手动改的以后沿用；合并、改名、「不是品牌」；压货天数品牌 > 分类 > 默认。 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { eq } from "drizzle-orm";
import type { BrandsData } from "../../shared/contracts/brands.ts";
import type { StockPage, StockUnitView } from "../../shared/contracts/stock.ts";
import { createMemoryDb, type AppDb } from "../../server/db/client.ts";
import { applyMigrations } from "../../server/db/migrate.ts";
import { auditLogs, brands, orderCategories, orderItems, orders, stockSettings, stockUnits } from "../../server/db/schema.ts";
import { assignBrands } from "../../server/services/brands.ts";
import { call } from "./googleFake.ts";

let db: AppDb;
let client: PGlite;
beforeEach(async () => {
  ({ db, client } = await createMemoryDb());
  await applyMigrations(db);
  await db.update(stockSettings).set({ startedAt: new Date("2026-01-01") });
}, 60_000);
afterEach(() => client.close());

async function buy(...names: string[]) {
  const [o] = await db.insert(orders).values({ platform: "Amazon.co.jp", currency: "CNY", amount: "100", createdAt: new Date("2026-06-01") }).returning();
  await db.insert(orderItems).values(names.map((name) => ({ orderId: o!.id, name, quantity: 1 })));
  return o!.id;
}
const units = async () => (await call(db, "GET", "/api/stock?size=100")).json as StockPage;
const unit = async (name: string) => (await units()).units.find((u) => u.name === name) as StockUnitView;
const list = async () => (await call(db, "GET", "/api/brands")).json as BrandsData;
const brandOf = async (name: string) => (await unit(name)).brand?.name ?? null;

describe("品牌", () => {
  it("新商品自动带品牌；写法不同合成一个；认不出的空着；再读一次什么也不写", async () => {
    await buy("Anker DEMO 充電器 65W", "アンカー DEMO ケーブル", "ANKER DEMO 充电宝", "Zorbix Desk Lamp", "zorbix DEMO Bulb", "折りたたみ傘 自動");
    const page = await units();
    expect(Object.fromEntries(page.units.map((u) => [u.name, u.brand && [u.brand.name, u.brand.source]]))).toEqual({
      "Anker DEMO 充電器 65W": ["Anker", "auto"], "アンカー DEMO ケーブル": ["Anker", "auto"], "ANKER DEMO 充电宝": ["Anker", "auto"],
      "Zorbix Desk Lamp": ["Zorbix", "auto"], "zorbix DEMO Bulb": ["Zorbix", "auto"], "折りたたみ傘 自動": null,
    });
    const d = await list();
    expect(d).toMatchObject({ unbranded: 1, unsoldDays: 30, ignored: [], brands: [{ name: "Anker", units: 3, auto: true }, { name: "Zorbix", units: 2, auto: true }] });
    expect(await assignBrands(db)).toBe(false);
  });

  it("手动改的按商品名记住：同名的一起变，以后买的也沿用；可以改回自动", async () => {
    await buy("Zorbix Desk Lamp");
    await buy("Zorbix Desk Lamp", "折りたたみ傘 自動");
    const lamp = await unit("Zorbix Desk Lamp");
    const r = await call(db, "POST", "/api/stock/brand", { unitIds: [lamp.id], name: "Lumora" });
    expect(r.json).toMatchObject({ ok: true, units: 2, brand: { name: "Lumora" } });
    await buy("zorbix  desk lamp");
    expect(new Set((await units()).units.filter((u) => /desk lamp|desk  lamp/i.test(u.name)).map((u) => `${u.brand?.name}/${u.brand?.source}`))).toEqual(new Set(["Lumora/manual"]));
    // 不标品牌
    const umbrella = await unit("折りたたみ傘 自動");
    await call(db, "POST", "/api/stock/brand", { unitIds: [umbrella.id], name: "Kasaya" });
    expect(await brandOf("折りたたみ傘 自動")).toBe("Kasaya");
    await call(db, "POST", "/api/stock/brand", { unitIds: [lamp.id], brandId: null });
    expect(await brandOf("Zorbix Desk Lamp")).toBeNull();
    await call(db, "POST", "/api/stock/brand", { unitIds: [lamp.id], auto: true });
    expect(await brandOf("Zorbix Desk Lamp")).toBe("Zorbix");
    expect((await db.select().from(auditLogs).where(eq(auditLogs.action, "brand.set"))).length).toBe(4);
  });

  it("改名后旧名字留作别名，不会又冒出一个；别名也能认", async () => {
    await buy("Zorbix Desk Lamp");
    const [z] = (await list()).brands;
    expect((await call(db, "PUT", `/api/brands/${z!.id}`, { name: "佐比" })).status).toBe(200);
    await buy("Zorbix Desk Fan", "ゾービ DEMO 扇風機");
    await call(db, "PUT", `/api/brands/${z!.id}`, { aliases: "Zorbix、ゾービ" });
    const d = await list();
    expect(d.brands).toEqual([{ id: z!.id, name: "佐比", aliases: ["Zorbix", "ゾービ"], unsoldDays: null, units: 3, auto: false }]);
  });

  it("合并：货、别名、手动定过的都过去；之后还认得回来", async () => {
    await buy("Zorbix Desk Lamp", "Zorbyx Desk Fan", "木の箱 小");
    let d = await list();
    const [a, b] = ["Zorbix", "Zorbyx"].map((n) => d.brands.find((x) => x.name === n)!);
    await call(db, "POST", "/api/stock/brand", { unitIds: [(await unit("木の箱 小")).id], brandId: b!.id });
    await call(db, "PUT", `/api/brands/${b!.id}`, { unsoldDays: 12 });
    expect((await call(db, "POST", `/api/brands/${b!.id}/merge`, { into: a!.id })).json).toMatchObject({ ok: true, moved: 2 });
    await buy("Zorbyx Clock 2");
    d = await list();
    expect(d.brands).toMatchObject([{ name: "Zorbix", aliases: ["Zorbyx"], units: 4, unsoldDays: 12 }]);
    expect((await unit("木の箱 小")).brand).toMatchObject({ name: "Zorbix", source: "manual" });
    expect((await call(db, "POST", `/api/brands/${a!.id}/merge`, { into: a!.id })).status).toBe(400);
  });

  it("「这不是品牌」：清掉、以后不再认，也能恢复；同名的手动新建会先恢复它", async () => {
    await buy("Kitchenly Tray Set");
    const [k] = (await list()).brands;
    const after = (await call(db, "POST", `/api/brands/${k!.id}/ignore`)).json as BrandsData;
    expect(after).toMatchObject({ brands: [], ignored: [{ name: "Kitchenly" }], unbranded: 1 });
    await buy("Kitchenly Tray Large");
    expect((await list()).brands).toEqual([]);
    expect((await call(db, "PUT", `/api/brands/${k!.id}`, { name: "x" })).status).toBe(404);
    await call(db, "POST", `/api/brands/${k!.id}/restore`);
    expect((await list()).brands).toMatchObject([{ name: "Kitchenly", units: 2 }]);
    await call(db, "POST", `/api/brands/${k!.id}/ignore`);
    expect((await call(db, "POST", "/api/brands", { name: "kitchenly" })).status).toBe(201);
    expect((await list())).toMatchObject({ ignored: [], brands: [{ name: "kitchenly", units: 2, auto: false }] });
  });

  it("名字重复、天数不对、件不存在都说清楚", async () => {
    await call(db, "POST", "/api/brands", { name: "Anker", aliases: "安克" });
    expect((await call(db, "POST", "/api/brands", { name: "安克" })).json).toMatchObject({ ok: false, message: "已经有「Anker」了" });
    expect((await call(db, "POST", "/api/brands", { name: " " })).status).toBe(400);
    expect((await call(db, "POST", "/api/brands", { name: "Lumora", unsoldDays: 0 })).json).toMatchObject({ field: "unsoldDays" });
    expect((await call(db, "POST", "/api/stock/brand", { unitIds: ["x"], name: "A1 Works" })).status).toBe(400);
    expect((await call(db, "POST", "/api/stock/brand", { unitIds: ["00000000-0000-4000-8000-000000000000"], name: "A1 Works" })).status).toBe(404);
    expect(await db.select().from(brands)).toHaveLength(1);
  });

  it("压货提醒：品牌 > 二级分类 > 一级分类 > 默认", async () => {
    const id = await buy("Zorbix Desk Lamp");
    const top = (await call(db, "POST", "/api/categories", { name: "家居" })).json as { category: { id: string } };
    const kid = (await call(db, "POST", "/api/categories", { name: "灯具", parentId: top.category.id })).json as { category: { id: string } };
    await db.insert(orderCategories).values({ orderId: id, categoryId: kid.category.id });
    const u = await unit("Zorbix Desk Lamp");
    await call(db, "POST", "/api/stock/list", { unitIds: [u.id] });
    await db.update(stockUnits).set({ listedAt: new Date(Date.now() - 20 * 86_400_000) });
    const now = async () => {
      const x = await unit("Zorbix Desk Lamp");
      return [x.unsoldLimit, x.unsold];
    };
    expect(await now()).toEqual([30, false]);
    await call(db, "PUT", `/api/categories/${top.category.id}`, { unsoldDays: 15 });
    expect(await now()).toEqual([15, true]);
    const r = await call(db, "PUT", `/api/categories/${kid.category.id}`, { unsoldDays: "25" });
    expect(r.json).toMatchObject({ ok: true, category: { unsoldDays: 25 } });
    expect(await now()).toEqual([25, false]);
    const [z] = (await list()).brands;
    await call(db, "PUT", `/api/brands/${z!.id}`, { unsoldDays: 10 });
    expect(await now()).toEqual([10, true]);
    await call(db, "PUT", `/api/brands/${z!.id}`, { unsoldDays: "" });
    await call(db, "PUT", `/api/categories/${kid.category.id}`, { unsoldDays: null });
    expect(await now()).toEqual([15, true]);
    expect((await call(db, "PUT", `/api/categories/${kid.category.id}`, { unsoldDays: 1000 })).status).toBe(400);
  });
});

describe("分类 › 品牌", () => {
  it("选了分类，品牌筛选只列这个分类里有的", async () => {
    const a = await buy("Zorbix Desk Lamp");
    await buy("Lumora Mug 350 ml");
    const top = (await call(db, "POST", "/api/categories", { name: "家居" })).json as { category: { id: string } };
    const kid = (await call(db, "POST", "/api/categories", { name: "灯具", parentId: top.category.id })).json as { category: { id: string } };
    await db.insert(orderCategories).values({ orderId: a, categoryId: kid.category.id });
    const names = async (q: string) => ((await call(db, "GET", `/api/stock?${q}`)).json as StockPage).facets.brands.map((b) => b.name);
    expect(await names("")).toEqual(["Lumora", "Zorbix"]);
    expect(await names(`category=${kid.category.id}`)).toEqual(["Zorbix"]);
    expect(await names("category=none")).toEqual(["Lumora"]);
  });
});
