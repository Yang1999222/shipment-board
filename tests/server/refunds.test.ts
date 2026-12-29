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

describe("一笔退款，后来单子变了", () => {
  const undo = (o: any, body: Record<string, unknown>) => call(db, "POST", `/api/stock/refunds/${o.id}/remove`, body);
  const putBack = (o: any, ids: string[]) => call(db, "POST", `/api/stock/refunds/${o.id}/restore`, { ids });
  const quantity = (o: any, n: number) => client.query("update order_items set quantity = $1 where order_id = $2", [n, o.id]);
  const three = () => make({ amount: "90", items: [{ name: "DEMO 杯", quantity: 3 }] });
  const sum = async (o: any) => (await costs(o)).reduce((a, c) => a + Number(c), 0);

  it("件数改少，钱转到留下的件上：还是一笔，备注不变，同一件不写两遍；改回来也是；能整笔删、整笔放回", async () => {
    const o = await three();
    const r = await refund(o, { amount: "30", note: "DEMO 破了" });
    await refund(o, { amount: "9" });
    for (const [n, left] of [[2, 2], [1, 1], [3, 1]] as const) {
      await quantity(o, n);
      expect(await sum(o)).toBe(51);
      const all = await list(o);
      expect(all.map((x) => [x.amount, x.note, x.units.length, x.ids.length])).toEqual([["30", "DEMO 破了", left, 3], ["9", null, left, 3]]);
    }
    expect((await undo(o, { ids: r.json.ids })).status).toBe(200);
    expect((await list(o)).map((x) => x.amount)).toEqual(["9"]);
    expect(await sum(o)).toBe(81);
    expect((await putBack(o, r.json.ids)).status).toBe(200);
    expect((await list(o)).map((x) => [x.amount, x.note])).toEqual([["30", "DEMO 破了"], ["9", null]]);
    expect(await sum(o)).toBe(51);
  });

  it("买 2 退 1，再把件数改成 1：留下手上那件，退的钱算在它上面；自己用掉的那种照旧留着", async () => {
    const o = await make();
    const [a, b] = await units(o);
    await refund(o, { amount: "50", unitIds: [b.id], back: true });
    await quantity(o, 1);
    expect((await units(o)).map((u) => [u.id, u.saleState, u.surplus, Number(u.cost.total)])).toEqual([[a.id, "unlisted", false, 50]]);
    expect(await list(o)).toMatchObject([{ amount: "50", units: [{ id: a.id, sentBack: false }] }]);

    // 退的是前一件也一样；两件都退了，留一件
    const p = await make();
    const [c, d] = await units(p);
    await refund(p, { amount: "50", unitIds: [c.id], back: true });
    await quantity(p, 1);
    expect((await units(p)).map((u) => [u.id, u.saleState])).toEqual([[d.id, "unlisted"]]);
    const q = await make();
    await refund(q, { amount: "100", back: true });
    await quantity(q, 1);
    expect((await units(q)).map((u) => [u.saleState, u.surplus, Number(u.cost.total)])).toEqual([["written_off", false, 0]]);

    // 别的原因出库的：和以前一样先留
    const s = await make();
    const [e] = await units(s);
    await call(db, "POST", "/api/stock/write-off", { unitIds: [e.id], reason: "自用" });
    await quantity(s, 1);
    expect((await units(s)).map((u) => [u.id, u.saleState])).toEqual([[e.id, "written_off"]]);
  });

  it("账单里说的笔数：一笔退三件是一笔", async () => {
    const year = new Date().getFullYear();
    const before = (await yearFees(db, year)).refunds?.count ?? 0;
    const o = await three();
    await refund(o, { amount: "30" });
    await quantity(o, 2);
    await costs(o);
    expect((await yearFees(db, year)).refunds!.count).toBe(before + 1);
  });

  it("上架着的退回去，撤销以后还是上架，日期、挂牌价都没变；本来没上架的回到没上架", async () => {
    const o = await make({ items: [{ name: "DEMO 表", quantity: 2 }] });
    const [a, b] = await units(o);
    await call(db, "POST", "/api/stock/list", { unitIds: [a.id], price: "200" });
    await client.query("update stock_units set listed_at = now() - interval '12 days' where id = $1", [a.id]);
    await client.query("update stock_moves set at = now() - interval '12 days' where stock_unit_id = $1 and to_state = 'listed'", [a.id]);
    const look = async () => new Map((await units(o)).map((u) => [u.id, [u.saleState, u.listedDays, u.listPrice, u.sku, u.cost.total]]));
    const was = await look();
    expect(was.get(a.id)!.slice(0, 3)).toEqual(["listed", 12, "200.00"]);
    const r = await refund(o, { amount: "100", back: true });
    expect((await look()).get(a.id)![0]).toBe("written_off");
    expect((await undo(o, { ids: r.json.ids, out: r.json.out })).status).toBe(200);
    expect(await look()).toEqual(was);
    expect(was.get(b.id)![0]).toBe("unlisted");
    // 自己点「撤销出库」的照旧回到未上架
    await refund(o, { amount: "10", unitIds: [a.id], back: true });
    await call(db, "POST", "/api/stock/restore", { unitIds: [a.id] });
    expect((await look()).get(a.id)![0]).toBe("unlisted");
  });

  it("撤销、放回都是要么全做、要么一步不留", async () => {
    const o = await three();
    const r = await refund(o, { amount: "30", back: true });
    const other = (await units(await make())).map((u) => u.id);
    const bad = await undo(o, { ids: r.json.ids, out: [...r.json.out, other[0]] });
    expect([bad.status, bad.json.message]).toEqual([404, expect.stringContaining("不在这一单里")]);
    expect((await list(o)).map((x) => [x.amount, x.ids.length])).toEqual([["30", 3]]);
    expect((await units(o)).every((u) => u.saleState === "written_off")).toBe(true);
    // 别的单的退款，从这一单删不掉
    expect((await undo(await make(), { ids: r.json.ids })).status).toBe(404);
    expect((await undo(o, { ids: r.json.ids, out: r.json.out })).status).toBe(200);
    expect((await undo(o, { ids: r.json.ids })).json).toMatchObject({ ok: false, message: "这笔退款已经删掉了" });
    // 有一件随件数改少去掉了：放不回去，也不会只放回两件的钱
    const p = await three();
    const q = await refund(p, { amount: "30" });
    await undo(p, { ids: q.json.ids });
    await quantity(p, 2);
    await costs(p);
    expect((await putBack(p, q.json.ids)).status).toBe(404);
    expect(await list(p)).toEqual([]);
    // 帮手进不去
    const helper = { kind: "member", id: "00000000-0000-4000-8000-00000000d001", name: "DEMO 帮手", role: "helper" } as unknown as Identity;
    for (const run of [() => undo(o, { ids: r.json.ids }), () => putBack(o, r.json.ids)]) expect((await runAs(helper, run)).status).toBe(403);
  });

  it("一件退得比它的成本还多：成本是负的，按成本排时不排到没填的后面", async () => {
    const o = await make({ items: [{ name: "DEMO 杯", quantity: 1 }, { name: "DEMO 灯", quantity: 1 }] });
    const [u] = await units(o);
    const empty = (await units(await make({ amount: undefined, currency: undefined })))[0];
    await refund(o, { amount: "100", unitIds: [u.id] });
    const sorted = (await call(db, "GET", "/api/stock?status=all&size=200&sort=cost")).json.units.map((x: any) => x.id);
    expect((await units(o)).find((x) => x.id === u.id).cost.total).toBe("-50.00");
    expect(sorted.indexOf(u.id)).toBeGreaterThan(-1);
    expect(sorted.indexOf(u.id)).toBeLessThan(sorted.indexOf(empty.id));
  });

  it("卖出以后再退款：这笔的利润、首页的本月利润加上退的钱，占用资金不动", async () => {
    const o = await make({ items: [{ name: "DEMO 灯", quantity: 1 }] });
    const [u] = await units(o);
    const channelId = (await call(db, "GET", "/api/sales-channels")).json.channels[0].id;
    const sale = (await call(db, "POST", "/api/sales", { unitIds: [u.id], channelId, price: "150" })).json.sale;
    expect(sale.profit).toBe("50.00");
    const today = async () => { const t = (await call(db, "GET", "/api/board/today")).json; return [Number(t.profitMonth.expected), Number(t.capital.total)]; };
    const [profit, capital] = await today();
    expect((await refund(o, { amount: "40" })).status).toBe(200);
    expect((await call(db, "GET", `/api/sales/${sale.id}`)).json.sale.profit).toBe("90.00");
    expect(await today()).toEqual([profit! + 40, capital]);
  });
});
