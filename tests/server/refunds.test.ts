/* eslint-disable @typescript-eslint/no-explicit-any */
/** 商家退款（v3.13.0）：选币种、选哪几件，成本跟着减；货退回去的一起出库；不能退得比付的多；能删能放回。数据是编的。 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { createMemoryDb, type AppDb } from "../../server/db/client.ts";
import { applyMigrations } from "../../server/db/migrate.ts";
import { runAs, type Identity } from "../../server/identity.ts";
import { yearFees } from "../../server/services/costs.ts";
import { exportLedgerBackup } from "../../server/services/ledgerBackup.ts";
import { call } from "./googleFake.ts";

let db: AppDb;
let client: PGlite;
beforeAll(async () => {
  process.env.FX_REFRESH = "0";
  ({ db, client } = await createMemoryDb());
  await applyMigrations(db);
}, 60_000);
afterAll(() => client.close());

let n = 0;
const make = async (body: Record<string, unknown> = {}) => (await call(db, "POST", "/api/orders", { platform: "Amazon.de", currency: "CNY", amount: "100", orderNo: `DEMO-R-${++n}`, items: [{ name: "DEMO 杯", quantity: 2 }], ...body })).json.order;
const units = async (o: any) => (await call(db, "GET", `/api/stock?status=all&order=${o.id}`)).json.units as any[];
const costs = async (o: any) => (await units(o)).map((u) => u.cost.total);
const refund = async (o: any, body: Record<string, unknown>) => call(db, "POST", `/api/stock/refunds/${o.id}`, { currency: "CNY", unitIds: (await units(o)).map((u) => u.id), back: false, ...body });
const list = async (o: any) => (await call(db, "GET", `/api/stock/refunds/${o.id}`)).json.refunds as any[];

describe("记退款", () => {
  it("只退了钱：几件一起分，成本减下来，货还在；读的时候合成一笔", async () => {
    const o = await make();
    const r = await refund(o, { amount: "30.01", note: "DEMO 包装破了" });
    expect(r.status).toBe(200);
    expect(r.json.out).toEqual([]);
    expect((await costs(o)).map(Number).sort()).toEqual([34.99, 35]);
    expect((await units(o)).every((u) => u.saleState === "unlisted")).toBe(true);
    const [one, ...more] = await list(o);
    expect(more).toEqual([]);
    expect(one).toMatchObject({ amount: "30.01", currency: "CNY", cny: "30.01", note: "DEMO 包装破了" });
    expect([...one.ids].sort()).toEqual([...r.json.ids].sort());
    expect(one.units).toHaveLength(2);
  });

  it("只退一件、货退回去了：那一件出库，另一件的成本不动；撤销以后都回来", async () => {
    const o = await make();
    const [a, b] = await units(o);
    const r = await refund(o, { amount: "50", unitIds: [a.id], back: true });
    expect(r.json).toMatchObject({ ok: true, out: [a.id] });
    const now = new Map((await units(o)).map((u) => [u.id, u]));
    expect([now.get(a.id).saleState, Number(now.get(a.id).cost.total)]).toEqual(["written_off", 0]);
    expect([now.get(b.id).saleState, Number(now.get(b.id).cost.total)]).toEqual(["unlisted", 50]);
    expect((await list(o))[0].units).toEqual([expect.objectContaining({ id: a.id, sentBack: true })]);
    // 撤销 = 删掉这笔、撤销出库
    for (const id of r.json.ids) await call(db, "DELETE", `/api/costs/${id}`);
    await call(db, "POST", "/api/stock/restore", { unitIds: r.json.out });
    expect((await costs(o)).map(Number)).toEqual([50, 50]);
    expect(await list(o)).toEqual([]);
    // 又放回来，还是同一笔
    for (const id of r.json.ids) await call(db, "POST", `/api/costs/${id}/restore`);
    expect((await list(o))[0]).toMatchObject({ amount: "50", ids: r.json.ids });
  });

  it("还没有包裹、没填实付的单也能先记着，成本照旧是没填", async () => {
    const o = await make({ amount: undefined, currency: undefined, items: [{ name: "DEMO 灯", quantity: 1 }] });
    expect(o.packages).toHaveLength(0);
    expect((await refund(o, { amount: "20", currency: "EUR" })).status).toBe(200);
    expect(await costs(o)).toEqual([null]);
    expect((await list(o))[0]).toMatchObject({ amount: "20", currency: "EUR" });
  });

  it("日元分几件不出小数，加起来正好", async () => {
    const o = await make({ currency: "JPY", amount: "1000", items: [{ name: "DEMO 盒", quantity: 3 }] });
    await refund(o, { amount: "1000", currency: "JPY" });
    const rows = (await exportLedgerBackup(db)).costEntries!.filter((c: any) => c.currency === "JPY");
    expect(rows.map((c: any) => Number(c.amount)).sort()).toEqual([333, 333, 334]);
    expect((await list(o))[0].amount).toBe("1000");
  });

  it("填得不对的说清楚，什么都不写", async () => {
    const o = await make();
    const bad = async (body: Record<string, unknown>) => { const r = await refund(o, { amount: "10", ...body }); return [r.status, r.json.message]; };
    expect(await bad({ amount: "0" })).toEqual([400, expect.stringContaining("大于 0")]);
    expect(await bad({ currency: "" })).toEqual([400, "请选择币种"]);
    expect(await bad({ unitIds: [] })).toEqual([400, "选一下退的是哪几件"]);
    expect(await bad({ back: undefined })).toEqual([400, "选一下货有没有退回去"]);
    expect(await bad({ amount: "100.5" })).toEqual([400, expect.stringContaining("比实付还多")]);
    expect(await bad({ unitIds: (await units(await make())).map((u) => u.id) })).toEqual([404, expect.stringContaining("不在这一单里")]);
    expect(await list(o)).toEqual([]);
    // 分两次退，加起来不能超过实付
    expect((await refund(o, { amount: "60" })).status).toBe(200);
    expect(await bad({ amount: "50" })).toEqual([400, expect.stringContaining("已经记过退款 60")]);
    // 别的币种比不了，照记
    expect((await refund(o, { amount: "200", currency: "JPY" })).status).toBe(200);
  });

  it("已经卖出的不能说退回去了，钱也不会记一半；只退钱的可以，成本跟着减", async () => {
    const o = await make({ items: [{ name: "DEMO 表", quantity: 1 }] });
    const [u] = await units(o);
    await client.query("update stock_units set sale_state = 'sold' where id = $1", [u.id]);
    const r = await refund(o, { amount: "40", back: true });
    expect([r.status, r.json.message]).toEqual([409, expect.stringContaining("已经卖出了")]);
    expect(await list(o)).toEqual([]);
    expect((await refund(o, { amount: "40" })).status).toBe(200);
    expect((await costs(o)).map(Number)).toEqual([60]);
  });

  it("两边一起点，也只能退到实付为止", async () => {
    const o = await make();
    const got = await Promise.all([refund(o, { amount: "70" }), refund(o, { amount: "70" })]);
    expect(got.map((r) => r.status).sort()).toEqual([200, 400]);
    expect((await list(o)).map((r) => r.amount)).toEqual(["70"]);
  });

  it("整单删掉再恢复，退款还在；账单里不混进转运费；帮手进不去", async () => {
    const o = await make();
    const year = new Date().getFullYear();
    const before = await yearFees(db, year);
    await refund(o, { amount: "25" });
    const after = await yearFees(db, year);
    expect([after.cny, after.count]).toEqual([before.cny, before.count]);
    expect(Number(after.refunds!.cny) - Number(before.refunds!.cny)).toBeCloseTo(25);
    const gone = await call(db, "POST", "/api/shipments/delete", { items: [{ orderId: o.id, packageId: null }], withBill: false });
    expect(gone.json.deleted).toHaveLength(1);
    await call(db, "POST", "/api/trash/restore", { ids: gone.json.deleted.map((e: any) => e.id) });
    expect((await list(o))[0]).toMatchObject({ amount: "25" });
    const helper = { kind: "member", id: "00000000-0000-4000-8000-00000000d001", name: "DEMO 帮手", role: "helper" } as unknown as Identity;
    expect((await runAs(helper, () => call(db, "GET", `/api/stock/refunds/${o.id}`))).status).toBe(403);
    expect((await runAs(helper, () => call(db, "POST", `/api/stock/refunds/${o.id}`, {}))).status).toBe(403);
  });
});
