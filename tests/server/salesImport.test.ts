/** v3.1 卖出表格导入：真实的库、真实的卖出函数。新增、更新、整批撤回、重复提交、帮手看到什么。 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { eq } from "drizzle-orm";
import { COST_KEYS, PROFIT_KEYS, type ImportPreview, type ImportRow, type SalesPage, type SaleView, type StockPage } from "../../shared/contracts/stock.ts";
import { MAX_SALES_IMPORT_ROWS, type ImportCommitResult } from "../../shared/domain/salesImport.ts";
import { createMemoryDb, type AppDb } from "../../server/db/client.ts";
import { applyMigrations } from "../../server/db/migrate.ts";
import { auditLogs, orderItems, orderPackages, orders, packages, saleLines, sales, salesChannels, salesImportBatches, stockSettings, stockUnits } from "../../server/db/schema.ts";
import { runAs } from "../../server/identity.ts";
import { resetRateLimits } from "../../server/rateLimit.ts";
import { ROUTES } from "../../server/routes/index.ts";
import { call } from "./googleFake.ts";

let db: AppDb;
let client: PGlite;
let ch: Record<string, string>;
beforeEach(async () => {
  resetRateLimits();
  ({ db, client } = await createMemoryDb());
  await applyMigrations(db);
  await db.update(stockSettings).set({ startedAt: new Date("2026-01-01") });
  await db.update(salesChannels).set({ defaultFeeRate: "1" }).where(eq(salesChannels.name, "淘宝"));
  ch = Object.fromEntries((await db.select().from(salesChannels)).map((c) => [c.name, c.id]));
}, 60_000);
afterEach(() => client.close());

/** 买几件、到手、上架，返回商家编码和件。 */
async function goods(name: string, quantity: number, orderedAt = "2026-06-01") {
  const [o] = await db.insert(orders).values({ platform: "Amazon.co.jp", currency: "CNY", amount: String(quantity * 40), orderedAt: new Date(orderedAt), createdAt: new Date(orderedAt) }).returning();
  const [it] = await db.insert(orderItems).values({ orderId: o!.id, name, quantity }).returning();
  const [p] = await db.insert(packages).values({ stage: "delivered" }).returning();
  await db.insert(orderPackages).values({ orderId: o!.id, packageId: p!.id });
  await call(db, "GET", "/api/stock");
  const ids = (await db.select().from(stockUnits).where(eq(stockUnits.orderItemId, it!.id)).orderBy(stockUnits.seq)).map((u) => u.id);
  let sku = "";
  // 上架一次最多 500 件
  for (let i = 0; i < ids.length; i += 500) sku = (await call(db, "POST", "/api/stock/list", { unitIds: ids.slice(i, i + 500), price: "100" })).json.listings[0].sku;
  return { sku, ids };
}
const row = (n: number, no: string, o: Partial<ImportRow> = {}): ImportRow => ({ row: n, externalOrderNo: no, price: "100", status: "买家已付款,等待卖家发货", soldAt: "2026-12-01 10:00:00", ...o });
const preview = async (channel: string, rows: ImportRow[], more: object = {}) => {
  const r = await call(db, "POST", "/api/sales/import/preview", { channelId: ch[channel], rows, ...more });
  expect(r.status, r.text).toBe(200);
  return r.json as ImportPreview;
};
const post = (channel: string, rows: ImportRow[], more: object = {}) => call(db, "POST", "/api/sales/import/commit", { channelId: ch[channel], fileName: "DEMO.csv", rows, choices: {}, returns: [], ...more });
const commit = async (channel: string, rows: ImportRow[], more: object = {}) => {
  const r = await post(channel, rows, more);
  expect(r.status, r.text).toBe(200);
  return r.json as ImportCommitResult;
};
/** 页面提交时的做法：预览里配好的件也一起带上，看到什么就记什么。 */
const picksOf = (p: ImportPreview) => Object.fromEntries(p.lines.filter((l) => l.action === "create").map((l) => [l.externalOrderNo, l.units.map((u) => u.id)]));
const saleList = async () => ((await call(db, "GET", "/api/sales?size=200")).json as SalesPage).sales;
const saleBy = async (no: string) => (await saleList()).find((s) => s.externalOrderNo === no)!;
const stateOf = async (id: string) => (await db.select().from(stockUnits).where(eq(stockUnits.id, id)))[0]!.saleState;

describe("第一次导入", () => {
  it("淘宝样式：一单几行合成一笔几件；先进先出；记批次、来源和操作记录", async () => {
    const a = await goods("Acme 杯子", 2);
    const b = await goods("Acme 笔", 1);
    const rows = [
      row(2, "1234567890123456789", { sku: a.sku, title: "Acme 杯子", quantity: "1", price: "180", status: "交易成功" }),
      row(3, "1234567890123456789", { sku: b.sku, title: "Acme 笔", quantity: "1", price: "180", status: "交易成功" }),
      row(4, "1234567890123456790", { sku: a.sku.toLowerCase(), price: "95.5", platformFee: "0.5" }),
    ];
    const p = await preview("淘宝", rows);
    expect(p.counts).toMatchObject({ create: 2, unmatched: 0, invalid: 0 });
    expect(p.lines[0]).toMatchObject({ rows: [2, 3], price: "180.00", platformFee: "1.80", soldDay: "2026-12-01", title: "Acme 杯子 等 2 种", reason: expect.stringContaining("请核对") });
    expect(await saleList()).toHaveLength(0);
    const r = await commit("淘宝", rows, { choices: picksOf(p) });
    expect(r.counts.create).toBe(2);
    const combo = await saleBy("1234567890123456789");
    expect(combo).toMatchObject({ status: "realized", source: "import", price: "180.00", platformFee: "1.80", soldDay: "2026-12-01", shippedDay: "2026-12-01", channel: { name: "淘宝" } });
    expect(combo.units.map((u) => u.id).sort()).toEqual([a.ids[0], b.ids[0]].sort());
    expect(r.lines[0]!.saleId).toBe(combo.id);
    expect(await saleBy("1234567890123456790")).toMatchObject({ status: "expected", shippedDay: null, price: "95.50", platformFee: "0.50", units: [{ id: a.ids[1] }] });
    expect(await db.select().from(salesImportBatches)).toMatchObject([{ id: r.batchId, channelId: ch["淘宝"], fileName: "DEMO.csv", rows: 3, created: 2, updated: 0, unmatched: 0, actor: "user" }]);
    expect((await db.select().from(sales)).every((s) => s.importBatchId === r.batchId)).toBe(true);
    expect((await db.select().from(auditLogs)).map((l) => l.action)).toEqual(expect.arrayContaining(["sale.create", "sales.import"]));
  });

  it("京东样式：没设费率按 0 记；同编码跨几笔，一件不配给两笔", async () => {
    const a = await goods("Acme 灯", 2);
    const rows = ["1001", "1002", "1003"].map((no, i) => row(i + 2, no, { sku: a.sku, status: "等待出库", soldAt: `2026/12/0${i + 1} 08:00` }));
    const r = await commit("京东", rows);
    expect(r.counts).toMatchObject({ create: 2, unmatched: 1 });
    expect(r.lines.map((l) => l.units[0]?.id ?? null)).toEqual([a.ids[0], a.ids[1], null]);
    expect(await saleBy("1001")).toMatchObject({ platformFee: "0.00" });
    expect(r.lines[2]).toMatchObject({ need: 1, reason: expect.stringContaining("还缺 1 件") });
  });

  it("闲鱼样式没编码：预览要手选，选了才记；没选的不记也不挡别的", async () => {
    const a = await goods("Acme 包", 2);
    const rows = [row(2, "2001", { title: "全新 包", status: "交易成功" }), row(3, "2002", { title: "包" })];
    const p = await preview("闲鱼", rows);
    expect(p.lines.map((l) => [l.action, l.need])).toEqual([["unmatched", 1], ["unmatched", 1]]);
    const r = await commit("闲鱼", rows, { choices: { 2001: [a.ids[1]] } });
    expect(r.counts).toMatchObject({ create: 1, unmatched: 1 });
    expect(await saleBy("2001")).toMatchObject({ status: "realized", units: [{ id: a.ids[1] }] });
    expect(await stateOf(a.ids[0]!)).toBe("listed");
    // 过几天再导：记过的跳过，剩下那笔还能选
    const later = await commit("闲鱼", rows, { choices: { 2002: [a.ids[0]] } });
    expect(later.counts).toMatchObject({ create: 1, skip: 1 });
  });
});

describe("再次导入是更新，不重复记", () => {
  const first = async (channel = "淘宝", o: Partial<ImportRow> = {}) => {
    const a = await goods("Acme 杯子", 1);
    await commit(channel, [row(2, "3001", { sku: a.sku, ...o })]);
    return { a, sale: await saleBy("3001") };
  };
  const again = (status: string, o: Partial<ImportRow> = {}, more: object = {}) => commit("淘宝", [row(2, "3001", { status, ...o })], more);

  it("已付款 → 已发货 → 交易成功；用户填过的运费还在；没变化就跳过", async () => {
    const { sale } = await first();
    expect((await again("买家已付款,等待卖家发货")).counts.skip).toBe(1);
    await call(db, "PATCH", `/api/sales/${sale.id}`, { rowVersion: sale.rowVersion, shippingFee: "12" });
    expect((await again("卖家已发货,等待买家确认")).counts.update).toBe(1);
    expect(await saleBy("3001")).toMatchObject({ status: "expected", shippedDay: expect.any(String), shippingFee: "12.00", price: "100.00", platformFee: "1.00" });
    expect((await again("交易成功")).counts.update).toBe(1);
    expect(await saleBy("3001")).toMatchObject({ status: "realized", shippingFee: "12.00" });
    expect((await again("交易成功")).counts).toMatchObject({ skip: 1, update: 0 });
    // 倒回去的状态不理
    expect((await again("买家已付款,等待卖家发货")).counts.skip).toBe(1);
    expect(await saleList()).toHaveLength(1);
  });

  it("直接从已付款跳到交易成功，又改了价：一次做完", async () => {
    await first();
    const r = await again("交易成功", { price: "88" });
    expect(r.lines[0]).toMatchObject({ action: "update", price: "88.00", platformFee: "0.88" });
    expect(await saleBy("3001")).toMatchObject({ status: "realized", price: "88.00", platformFee: "0.88", shippedDay: expect.any(String) });
  });

  it("没发货就关闭：取消，货回库存，不计盈亏；再导不倒回去", async () => {
    const { a } = await first();
    expect((await again("交易关闭", { price: "" })).counts.update).toBe(1);
    expect(await saleBy("3001")).toMatchObject({ status: "cancelled", profit: "0.00" });
    expect(await stateOf(a.ids[0]!)).toBe("unlisted");
    expect((await again("买家已付款,等待卖家发货")).counts.skip).toBe(1);
    expect((await saleBy("3001")).status).toBe("cancelled");
  });

  it("发过货又退款：先列出来，勾了「货已收到」才记退货，亏手续费", async () => {
    const { a } = await first("淘宝", { status: "卖家已发货,等待买家确认" });
    const wait = await again("退款成功");
    expect(wait).toMatchObject({ counts: { confirm_return: 1 }, returned: 0 });
    expect(await saleBy("3001")).toMatchObject({ status: "expected" });
    expect(await again("退款成功", {}, { returns: ["3001"] })).toMatchObject({ returned: 1 });
    expect(await saleBy("3001")).toMatchObject({ status: "returned", profit: "-1.00" });
    expect((await db.select().from(stockUnits).where(eq(stockUnits.id, a.ids[0]!)))[0]).toMatchObject({ saleState: "unlisted", needsCheck: true });
    expect((await again("退款成功", {}, { returns: ["3001"] })).counts.skip).toBe(1);
  });

  it("人在看板里改过价：表格不覆盖，状态照走；改完以后表格又变了会说一声", async () => {
    const { sale } = await first();
    await call(db, "PATCH", `/api/sales/${sale.id}`, { rowVersion: sale.rowVersion, price: "90" });
    expect((await again("买家已付款,等待卖家发货")).lines[0]).toMatchObject({ action: "skip", reason: "已经是最新" });
    const r = await again("交易成功", { price: "80" });
    expect(r.lines[0]!.reason).toContain("手动填的 90.00，表格是 80.00，没有动");
    expect(await saleBy("3001")).toMatchObject({ status: "realized", price: "90.00" });
  });

  it("手动记的卖出填了单号，导入时认得出来：只跟状态，不改金额", async () => {
    const a = await goods("Acme 杯子", 1);
    await call(db, "POST", "/api/sales", { unitIds: a.ids, channelId: ch["淘宝"], price: "120", platformFee: "0", externalOrderNo: "3001" });
    const r = await again("交易成功");
    expect(r.counts).toMatchObject({ update: 1, create: 0 });
    expect(await saleBy("3001")).toMatchObject({ status: "realized", price: "120.00", platformFee: "0.00", source: "manual" });
  });

  it("选错渠道：同一批单号不会在另一个渠道再记一遍", async () => {
    await first();
    const b = await goods("Acme 杯子", 1);
    const r = await commit("京东", [row(2, "3001", { sku: b.sku })]);
    expect(r.lines[0]).toMatchObject({ action: "invalid", reason: expect.stringContaining("「淘宝」") });
  });
});

describe("补记过、没填订单号的，再导入表格（v3.6.0）", () => {
  const backfill = (ids: string[], price = "100", soldDay = "2026-12-03") =>
    call(db, "POST", "/api/sales/batch", { channelId: ch["淘宝"], state: "done", soldDay, rows: ids.map((unitId) => ({ unitId, price })) });
  const done = { status: "交易成功" };

  it("同价、日期相近的先问，不自动再记一笔；说是同一笔就填上订单号，再导就是最新", async () => {
    const a = await goods("Acme 杯子", 3);
    expect((await backfill([a.ids[0]!])).status).toBe(200);
    const rows = [row(2, "3001", { sku: a.sku, ...done })];
    const p = await preview("淘宝", rows);
    expect(p.lines[0]).toMatchObject({ action: "confirm_same", twin: { soldDay: "2026-12-03", name: "Acme 杯子" }, units: [] });
    // 没回答就提交：不记
    expect((await commit("淘宝", rows)).counts).toMatchObject({ confirm_same: 1, create: 0 });
    expect(await saleList()).toHaveLength(1);
    const same = { 3001: p.lines[0]!.twin!.saleId };
    expect((await preview("淘宝", rows, { same })).lines[0]).toMatchObject({ action: "update", reason: expect.stringContaining("成交日期你记的是 2026-12-03，表格是 2026-12-01，没有动") });
    await commit("淘宝", rows, { same });
    expect(await saleList()).toHaveLength(1);
    expect(await saleBy("3001")).toMatchObject({ status: "realized", price: "100.00", soldDay: "2026-12-03", source: "manual" });
    expect((await commit("淘宝", rows)).lines[0]).toMatchObject({ action: "skip", reason: "已经是最新" });
  });

  it("说不是同一笔：照常另记，手动那笔不动", async () => {
    const a = await goods("Acme 杯子", 3);
    await backfill([a.ids[0]!]);
    const rows = [row(2, "3001", { sku: a.sku, ...done })];
    const p = await preview("淘宝", rows, { same: { 3001: "new" } });
    expect(p.lines[0]).toMatchObject({ action: "create", units: [{ id: a.ids[1] }] });
    await commit("淘宝", rows, { same: { 3001: "new" }, choices: picksOf(p) });
    expect((await saleList()).map((s) => s.externalOrderNo).sort()).toEqual(["3001", null]);
  });

  it("一笔最多问一行；价钱不同、隔太久、编码对不上、别的渠道都不问", async () => {
    const a = await goods("Acme 杯子", 6);
    const b = await goods("Acme 笔", 2);
    await backfill([a.ids[0]!]);
    const p = await preview("淘宝", [
      row(2, "3001", { sku: a.sku, ...done, soldAt: "2026-12-20" }), row(3, "3002", { sku: a.sku, ...done, soldAt: "2026-12-04" }), row(4, "3003", { sku: a.sku, ...done, price: "101" }),
      row(5, "3004", { sku: a.sku, ...done, soldAt: "2026-10-01" }), row(6, "3005", { sku: b.sku, ...done }),
    ]);
    expect(p.lines.map((l) => l.action)).toEqual(["create", "confirm_same", "create", "create", "create"]);
    expect((await preview("京东", [row(2, "3009", { sku: a.sku, ...done })])).lines[0]!.action).toBe("create");
  });

  it("没有编码的表格也问；选过的那一笔被取消了，整批停下，不悄悄另记", async () => {
    const a = await goods("Acme 杯子", 2);
    await backfill([a.ids[0]!]);
    const rows = [row(2, "3001", done)];
    const p = await preview("淘宝", rows);
    expect(p.lines[0]!.action).toBe("confirm_same");
    const id = p.lines[0]!.twin!.saleId;
    await db.update(sales).set({ status: "cancelled" }).where(eq(sales.id, id));
    const r = await post("淘宝", rows, { same: { 3001: id } });
    expect(r.status).toBe(409);
    expect(r.json.message).toContain("已经变了");
    expect((await post("淘宝", rows, { same: { 3001: "x" } })).status).toBe(400);
  });
});

describe("提交时情况变了", () => {
  it("预览后件被别处卖掉：整批不记，说明是哪一笔，带回最新预览；不悄悄换一件", async () => {
    const a = await goods("Acme 杯子", 3);
    const rows = ["4001", "4002"].map((no, i) => row(i + 2, no, { sku: a.sku, soldAt: `2026-12-0${i + 1}` }));
    const p = await preview("淘宝", rows);
    await call(db, "POST", "/api/sales", { unitIds: [a.ids[1]], channelId: ch["闲鱼"], price: "1" });
    const r = await post("淘宝", rows, { choices: picksOf(p) });
    expect(r.status).toBe(409);
    expect(r.json).toMatchObject({ code: "stock_changed", message: expect.stringMatching(/订单 4002：.*已经在别处卖出了.*一笔都没有记/) });
    expect(r.json.preview.lines.map((l: { action: string }) => l.action)).toEqual(["create", "unmatched"]);
    expect(await saleList()).toHaveLength(1);
    expect(await db.select().from(salesImportBatches)).toHaveLength(0);
  });

  it("第 3 笔写的时候失败：前面 2 笔也没写进去，件、批次、操作记录都没变", async () => {
    const a = await goods("Acme 杯子", 3);
    const rows = ["5001", "5002", "5003"].map((no, i) => row(i + 2, no, { sku: a.sku, soldAt: `2026-12-0${i + 1}` }));
    const p = await preview("淘宝", rows);
    // 算完、还没开始写的空当里，第 3 件被别处卖了：第 3 笔由 createSale 拒绝
    const real = db.transaction.bind(db);
    let waiting = true;
    (db as { transaction: unknown }).transaction = async (...args: Parameters<typeof real>) => {
      if (waiting) {
        waiting = false;
        await call(db, "POST", "/api/sales", { unitIds: [a.ids[2]], channelId: ch["闲鱼"], price: "1" });
      }
      return real(...args);
    };
    const r = await post("淘宝", rows, { choices: picksOf(p) });
    (db as { transaction: unknown }).transaction = real;
    expect(r.status).toBe(409);
    expect(r.json.message).toMatch(/订单 5003（表格第 4 行）没有记上：.*已经卖出了.*一笔都没有记/);
    expect((await db.select().from(sales)).map((s) => s.externalOrderNo)).toEqual([null]);
    expect(await db.select().from(saleLines)).toHaveLength(1);
    expect(await Promise.all(a.ids.map(stateOf))).toEqual(["listed", "listed", "sold"]);
    expect(await db.select().from(salesImportBatches)).toHaveLength(0);
    expect((await db.select().from(auditLogs)).filter((l) => l.action === "sales.import")).toHaveLength(0);
    // 按新预览再交一次就行
    const next = r.json.preview as ImportPreview;
    expect(next.lines.map((l) => l.action)).toEqual(["create", "create", "unmatched"]);
    expect((await commit("淘宝", rows, { choices: picksOf(next) })).counts.create).toBe(2);
  });

  it("同一份文件同时提交两次：只记一遍", async () => {
    const a = await goods("Acme 杯子", 4);
    const rows = ["6001", "6002"].map((no, i) => row(i + 2, no, { sku: a.sku }));
    const choices = picksOf(await preview("淘宝", rows));
    const both = await Promise.all([post("淘宝", rows, { choices }), post("淘宝", rows, { choices })]);
    expect(both.map((r) => r.status)).toEqual([200, 200]);
    expect(both.map((r) => r.json.counts.create).sort()).toEqual([0, 2]);
    expect(await saleList()).toHaveLength(2);
    expect((await db.select().from(stockUnits)).filter((u) => u.saleState === "sold")).toHaveLength(2);
  });
});

describe("请求检查", () => {
  it("渠道、行数、长度、手选的件写错都说明，什么也不写", async () => {
    const a = await goods("Acme 杯子", 1);
    const bad = async (body: object, code: string) => {
      const r = await call(db, "POST", "/api/sales/import/commit", { channelId: ch["淘宝"], rows: [row(2, "7001", { sku: a.sku })], choices: {}, returns: [], ...body });
      expect([r.status, r.json.code], r.text).toEqual([400, code]);
      expect(r.json.message).toBeTruthy();
    };
    await bad({ channelId: "x" }, "invalid_channel");
    await bad({ rows: [] }, "empty");
    await bad({ rows: Array.from({ length: MAX_SALES_IMPORT_ROWS + 1 }, (_, i) => row(i + 2, String(i))) }, "too_many");
    await bad({ rows: [row(2, "7001", { title: "长".repeat(301) })] }, "too_long");
    await bad({ rows: [{ row: 2, externalOrderNo: { a: 1 }, price: "1" }] }, "invalid_field");
    await bad({ choices: { 7001: ["不是编号"] } }, "invalid_field");
    await bad({ choices: [] }, "invalid_field");
    await bad({ returns: "7001" }, "invalid_field");
    await db.update(salesChannels).set({ disabled: true }).where(eq(salesChannels.id, ch["淘宝"]!));
    await bad({}, "channel_disabled");
    expect(await saleList()).toHaveLength(0);
  });

  it("有人把买家资料一起送来：不返回、不进操作记录", async () => {
    const a = await goods("Acme 杯子", 1);
    const rows = [{ ...row(2, "7001", { sku: a.sku }), buyer: "DEMO-BUYER", phone: "DEMO-PHONE" }] as ImportRow[];
    const r = await post("淘宝", rows);
    expect(r.status).toBe(200);
    expect(r.text + JSON.stringify([await db.select().from(auditLogs), await db.select().from(sales)])).not.toContain("DEMO-BUYER");
  });

  it("帮手能预览和提交，看不到成本和利润；三个接口都开给帮手，改渠道不开", async () => {
    const a = await goods("Acme 杯子", 1);
    const rows = [row(2, "7001", { sku: a.sku, status: "交易成功" })];
    await runAs({ kind: "member", id: "00000000-0000-4000-8000-000000000001", name: "DEMO", role: "helper" as never }, async () => {
      for (const r of [await call(db, "POST", "/api/sales/import/preview", { channelId: ch["淘宝"], rows }), await post("淘宝", rows)]) {
        expect(r.status, r.text).toBe(200);
        for (const k of [...COST_KEYS, ...PROFIT_KEYS]) expect(r.text).not.toContain(`"${k}":`);
      }
    });
    expect((await db.select().from(salesImportBatches))[0]!.actor).toBe("member:00000000-0000-4000-8000-000000000001");
    const open = ROUTES.filter((r) => /sales\\?\/import|sales-channels/.test(String(r.pattern))).map((r) => [r.method, r.helper ?? false]);
    expect(open).toEqual([["GET", true], ["POST", false], ["PATCH", false], ["POST", true], ["POST", true]]);
  });
});

it(`${MAX_SALES_IMPORT_ROWS} 行一次导入在可接受的时间里`, async () => {
  const a = await goods("Acme 杯子", 999);
  const rows = Array.from({ length: MAX_SALES_IMPORT_ROWS }, (_, i) => row(i + 2, String(100_000 + i), { sku: a.sku }));
  const t = performance.now();
  const r = await commit("淘宝", rows);
  console.log(`导入 ${rows.length} 行 ${(performance.now() - t).toFixed(0)} ms`);
  expect(r.counts).toMatchObject({ create: 999, unmatched: 1 });
  const page = (await call(db, "GET", "/api/stock?status=sold&size=1")).json as StockPage;
  expect(page.total).toBe(999);
  const again = await commit("淘宝", rows.map((x) => ({ ...x, status: "交易成功" })));
  expect(again.counts).toMatchObject({ update: 999 });
  expect((await saleList()).every((s: SaleView) => s.status === "realized")).toBe(true);
}, 120_000);
