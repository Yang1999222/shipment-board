/* eslint-disable @typescript-eslint/no-explicit-any */
/** 商家退款（v3.13.0）：选币种、选哪几件，成本跟着减；货退回去的一起出库；不能退得比付的多；能删能放回。数据是编的。 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { createMemoryDb, type AppDb } from "../../server/db/client.ts";
import { applyMigrations } from "../../server/db/migrate.ts";
import { runAs, type Identity } from "../../server/identity.ts";
import { yearFees } from "../../server/services/costs.ts";
import { shanghaiDay } from "../../server/services/fxRates.ts";
import { exportLedgerBackup } from "../../server/services/ledgerBackup.ts";
import { reconcileStock } from "../../server/services/stock/reconcile.ts";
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
    const year = Number(shanghaiDay().slice(0, 4));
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

  it("件数改少，钱转到留下的件上：还是一笔，备注不变，同一件不写两遍；改回来各回各的；能整笔删、整笔放回", async () => {
    const o = await three();
    const r = await refund(o, { amount: "30", note: "DEMO 破了" });
    await refund(o, { amount: "9" });
    for (const [n, left] of [[2, 2], [1, 1], [3, 3]] as const) {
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

  /** 每件：编号、状态、是不是多出来的、成本；再对一遍账，什么都不该改 */
  const settled = async (o: any) => {
    const now = (await units(o)).sort((a, b) => a.seq - b.seq).map((u) => [u.id, u.saleState, u.surplus, Number(u.cost.total)]);
    expect(await reconcileStock(db)).toBe(false);
    return now;
  };
  const orderCost = async (o: any) => Number((await call(db, "GET", "/api/stock/order-costs")).json.orders[o.id].cost);
  const bySeq = async (o: any) => (await units(o)).sort((a, b) => a.seq - b.seq);

  it("退回一件后件数改少：分在两个包裹、同名两行、上架过又退回的，留下的都是手上那件", async () => {
    for (const back of [0, 1]) {
      const no = `DEMORF${n}${back}`;
      const o = await make({ items: undefined, parcels: ["A", "B"].map((x) => ({ trackingNo: no + x, items: [{ name: "DEMO 杯", quantity: 1 }] })) });
      const us = await bySeq(o);
      await refund(o, { amount: "50", unitIds: [us[back].id], back: true });
      await quantity(o, 1);
      expect(await settled(o)).toEqual([[us[1 - back].id, "unlisted", false, 50]]);
      expect((await units(o))[0].packageId).toBe(us[1 - back].packageId);
    }
    const same = await make({ items: [{ name: "DEMO 杯", quantity: 2 }, { name: "DEMO 杯", quantity: 2 }] });
    const [a, b] = await bySeq(same);
    await refund(same, { amount: "50", unitIds: [a.id], back: true });
    await quantity(same, 1);
    expect(await settled(same)).toEqual([[b.id, "unlisted", false, 50]]);

    const shown = await make({ items: [{ name: "DEMO 表", quantity: 2 }] });
    const [c, d] = await bySeq(shown);
    await call(db, "POST", "/api/stock/list", { unitIds: [c.id, d.id], price: "200" });
    await refund(shown, { amount: "50", unitIds: [c.id], back: true });
    await quantity(shown, 1);
    expect(await settled(shown)).toEqual([[d.id, "listed", false, 50]]);
  });

  it("卖过、买家退回、又退给商家的那件：件数改少也先让它，记录留着，退的钱算在留下的那件上", async () => {
    const o = await make({ items: [{ name: "DEMO 灯", quantity: 2 }] });
    const [a, b] = await bySeq(o);
    const channelId = (await call(db, "GET", "/api/sales-channels")).json.channels[0].id;
    const sale = (await call(db, "POST", "/api/sales", { unitIds: [a.id], channelId, price: "150" })).json.sale;
    await call(db, "POST", `/api/sales/${sale.id}/ship`, { shippingFee: "0" });
    expect((await call(db, "POST", `/api/sales/${sale.id}/return`, {})).status).toBe(200);
    await refund(o, { amount: "50", unitIds: [a.id], back: true });
    await quantity(o, 1);
    expect((await settled(o)).map(([id, state, surplus]) => [id, state, surplus])).toEqual([[a.id, "written_off", true], [b.id, "unlisted", false]]);
    expect(await orderCost(o)).toBe(50);
    expect((await call(db, "GET", `/api/sales/${sale.id}`)).status).toBe(200);
  });

  it("取消过又恢复、件数也改少了的：上架着的那件下架以后还在，不会换成退回去的那件", async () => {
    const o = await make({ items: [{ name: "DEMO 盘", quantity: 2 }] });
    const [a, b] = await bySeq(o);
    await call(db, "POST", "/api/stock/list", { unitIds: [a.id], price: "200" });
    await refund(o, { amount: "50", unitIds: [b.id], back: true });
    await client.query("update orders set status = '已取消' where id = $1", [o.id]);
    await units(o);
    await client.query("update orders set status = '待发货' where id = $1", [o.id]);
    await quantity(o, 1);
    await settled(o);
    expect(await orderCost(o)).toBe(50);
    await call(db, "POST", "/api/stock/unlist", { unitIds: [a.id] });
    expect((await settled(o)).filter(([, , surplus]) => !surplus)).toEqual([[a.id, "unlisted", false, 50]]);
  });

  it("只退了钱、多出来的那件下架以后：一遍就收掉，退的钱转给留下的那件", async () => {
    const o = await make({ items: [{ name: "DEMO 碗", quantity: 2 }] });
    const [a, b] = await bySeq(o);
    await call(db, "POST", "/api/stock/list", { unitIds: [a.id, b.id], price: "200" });
    await refund(o, { amount: "20", unitIds: [b.id], back: false });
    await quantity(o, 1);
    expect((await settled(o)).map(([id, , surplus]) => [id, surplus])).toEqual([[a.id, false], [b.id, true]]);
    await client.query("update stock_units set sale_state = 'unlisted', listed_at = null where id = $1", [b.id]);
    expect([await reconcileStock(db), await reconcileStock(db)]).toEqual([true, false]);
    expect(await settled(o)).toEqual([[a.id, "listed", false, 80]]);
  });

  /** 还算在单子里的件：第几件、成本 */
  const counted = async (o: any) => (await bySeq(o)).filter((u) => !u.surplus).map((u) => [u.name.slice(5), u.seq, u.cost.total == null ? null : Number(u.cost.total)]);
  const cupsAndLamp = (cups: number) => make({ amount: String(cups * 50 + 100), items: [{ name: "DEMO 杯", quantity: cups, unitPrice: "50" }, { name: "DEMO 灯", quantity: 1, unitPrice: "100" }] });
  const cups = (o: any, n: number) => client.query("update order_items set quantity = $1 where order_id = $2 and name = 'DEMO 杯'", [n, o.id]);
  const cancelCups = (o: any, off: boolean) => client.query("update order_items set cancelled = $1 where order_id = $2 and name = 'DEMO 杯'", [off, o.id]);
  const byName = (list: any[]) => list.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : a[1] - b[1]));

  describe("件数改少再改回来", () => {
    it("退一件、货退回去了：留下的照退完的价算；改回来退款回到原来那件，那件还是退回商家的", async () => {
      const o = await three();
      const us = await bySeq(o);
      const r = await refund(o, { amount: "30", note: "DEMO 破了", unitIds: [us[2].id], back: true });
      const was = (await bySeq(o)).map((u) => [u.seq, u.saleState, Number(u.cost.total)]);
      expect(was).toEqual([[1, "unlisted", 30], [2, "unlisted", 30], [3, "written_off", 0]]);
      await quantity(o, 2);
      expect((await settled(o)).map((u) => u[3])).toEqual([30, 30]);
      expect(await orderCost(o)).toBe(60);
      await quantity(o, 3);
      await settled(o);
      expect((await bySeq(o)).map((u) => [u.seq, u.saleState, Number(u.cost.total)])).toEqual(was);
      const third = (await bySeq(o))[2];
      expect(await list(o)).toMatchObject([{ amount: "30", note: "DEMO 破了", ids: r.json.ids, units: [{ id: third.id, seq: 3, sentBack: true }] }]);
      // 撤销出库照旧能用
      await call(db, "POST", "/api/stock/restore", { unitIds: [third.id] });
      expect((await bySeq(o))[2]).toMatchObject({ saleState: "unlisted", cost: { total: "0.00" } });
    });

    it("一步步改少，再一步步改回来：每一步的成本都和来的时候一样，备注也是", async () => {
      const o = await make({ amount: "120", items: [{ name: "DEMO 杯", quantity: 4 }] });
      const us = await bySeq(o);
      for (const [i, amount] of [[1, "8"], [2, "12"], [3, "16"]] as const) await refund(o, { amount, note: i === 2 ? "DEMO 丙" : null, unitIds: [us[i].id], back: false });
      const notes = async () => (await client.query("select c.amount::float as amount, c.note, u.seq from cost_entries c join stock_units u on u.id = c.scope_id join order_items i on i.id = u.order_item_id where i.order_id = $1 order by 1", [o.id])).rows;
      const look = async () => [await counted(o), await notes()];
      const seen: unknown[] = [await look()];
      for (const q of [3, 2, 1]) {
        await quantity(o, q);
        await settled(o);
        expect(await orderCost(o)).toBe(84);
        seen.push(await look());
      }
      for (const [i, q] of [[2, 2], [1, 3], [0, 4]] as const) {
        await quantity(o, q);
        await settled(o);
        expect(await look()).toEqual(seen[i]);
      }
    });

    it("先没了的后回来：退回商家的那件，件数回到退之前那么多才回来", async () => {
      const o = await three();
      await refund(o, { amount: "30", unitIds: [(await bySeq(o))[0].id], back: true });
      const look = async () => { await settled(o); return (await bySeq(o)).map((u) => [u.seq, u.saleState, Number(u.cost.total)]); };
      await quantity(o, 2);
      const two = await look();
      expect(two).toEqual([[2, "unlisted", 30], [3, "unlisted", 30]]);
      await quantity(o, 1);
      expect(await look()).toEqual([[2, "unlisted", 60]]);
      await quantity(o, 2);
      expect(await look()).toEqual(two);
      await quantity(o, 3);
      expect(await look()).toEqual([[1, "written_off", 0], ...two]);
      // 一次少两件、一次加回来一件也一样
      await quantity(o, 1);
      await look();
      await quantity(o, 2);
      expect(await look()).toEqual(two);
      // 加得比原来还多：都回来，多的是新的
      await quantity(o, 4);
      expect(await look()).toEqual([[1, "written_off", -7.5], [2, "unlisted", 22.5], [3, "unlisted", 22.5], [4, "unlisted", 22.5]]);
    });

    it("退回商家的那件标着要验货、验过货：件数改回来，记号和记录还在它身上；撤销出库就又要验货", async () => {
      const o = await make({ amount: "120", items: [{ name: "DEMO 杯", quantity: 4 }] });
      const ids = (await bySeq(o)).map((u) => u.id);
      await call(db, "POST", "/api/stock/check", { unitIds: [ids[1]], state: "done" });
      await call(db, "POST", "/api/stock/check", { unitIds: [ids[1], ids[2]], state: "need" });
      await call(db, "POST", "/api/stock/check", { unitIds: [ids[0]], state: "done" });
      await refund(o, { amount: "60", unitIds: ids.slice(0, 3), back: true });
      const look = async () => {
        await settled(o);
        return (await client.query("select u.seq, u.sale_state, u.needs_check, u.checked_at::text, (select json_agg(json_build_array(m.reason, m.to_state, m.actor, m.at) order by m.at, m.reason) from stock_moves m where m.stock_unit_id = u.id and m.to_state in ('check', 'checked')) as moves from stock_units u join order_items i on i.id = u.order_item_id where i.order_id = $1 order by 1", [o.id])).rows as any[];
      };
      const was = await look();
      expect(was.map((u) => [u.sale_state, u.needs_check, u.checked_at != null, u.moves?.length ?? 0]), "前提").toEqual([["written_off", false, true, 1], ["written_off", true, false, 2], ["written_off", true, false, 1], ["unlisted", false, false, 0]]);
      // 去掉、放回来两遍，都一样
      for (const q of [2, 1, 4, 3, 4]) {
        await quantity(o, q);
        const now = await look();
        expect(now).toHaveLength(q);
        if (q === 4) expect(now).toEqual(was);
      }
      const third = (await bySeq(o))[2];
      await call(db, "POST", "/api/stock/restore", { unitIds: [third.id] });
      expect((await bySeq(o))[2]).toMatchObject({ saleState: "unlisted", needsCheck: true });
    });

    it("卖出的那件利润不变：它的实付多了、退款也多分了，正好抵掉，不记成本变动", async () => {
      const o = await make();
      const [a, b] = await bySeq(o);
      const channelId = (await call(db, "GET", "/api/sales-channels")).json.channels[0].id;
      const sale = (await call(db, "POST", "/api/sales", { unitIds: [a.id], channelId, price: "150" })).json.sale;
      await refund(o, { amount: "50", unitIds: [b.id], back: true });
      const profit = async () => (await call(db, "GET", `/api/sales/${sale.id}`)).json.sale.profit;
      expect(await profit()).toBe("100.00");
      for (const q of [1, 2]) {
        await quantity(o, q);
        await settled(o);
        expect(await profit()).toBe("100.00");
      }
      expect((await client.query("select 1 from stock_moves where stock_unit_id = $1 and reason = '成本变动'", [a.id])).rows).toEqual([]);
    });

    it("卖过又退回来、记录要留着的那件：退款转走了，件数改回来还是回到它身上", async () => {
      const o = await make();
      const [a, b] = await bySeq(o);
      const channelId = (await call(db, "GET", "/api/sales-channels")).json.channels[0].id;
      const sale = (await call(db, "POST", "/api/sales", { unitIds: [a.id], channelId, price: "150" })).json.sale;
      await call(db, "POST", `/api/sales/${sale.id}/ship`, { shippingFee: "0" });
      await call(db, "POST", `/api/sales/${sale.id}/return`, {});
      await refund(o, { amount: "50", unitIds: [a.id], back: true });
      const was = await settled(o);
      await quantity(o, 1);
      expect(await settled(o)).toEqual([[a.id, "written_off", true, 0], [b.id, "unlisted", false, 50]]);
      await quantity(o, 2);
      expect(await settled(o)).toEqual(was);
      expect((await list(o))[0].units).toMatchObject([{ id: a.id, sentBack: true }]);
    });
  });

  describe("那件不算在单子里了，它的退款照样从整单里减", () => {
    it("几样商品：退的钱跟着实付一起摊，不只压在同名的那件上", async () => {
      const o = await cupsAndLamp(2);
      await refund(o, { amount: "50", unitIds: [(await bySeq(o)).filter((u) => u.name === "DEMO 杯")[1].id], back: true });
      await cups(o, 1);
      await settled(o);
      expect(byName(await counted(o))).toEqual([["杯", 1, 50], ["灯", 1, 100]]);
    });

    it("取消那一行：别的商品不多背它的钱；恢复以后和原来一样", async () => {
      const o = await cupsAndLamp(1);
      await refund(o, { amount: "50", unitIds: [(await bySeq(o)).find((u) => u.name === "DEMO 杯").id] });
      const was = await settled(o);
      await cancelCups(o, true);
      await settled(o);
      expect(await counted(o)).toEqual([["灯", 1, 100]]);
      expect(await orderCost(o)).toBe(100);
      await cancelCups(o, false);
      expect(await settled(o)).toEqual(was);
      expect(await orderCost(o)).toBe(100);
    });

    it("都上架着、件数改少：多出来的那件身上的退款也算；改回来和原来一样", async () => {
      const o = await make();
      const [a, b] = await bySeq(o);
      await call(db, "POST", "/api/stock/list", { unitIds: [a.id, b.id], price: "200" });
      await refund(o, { amount: "20", unitIds: [b.id] });
      const was = await settled(o);
      await quantity(o, 1);
      expect(await settled(o)).toEqual([[a.id, "listed", false, 80], [b.id, "listed", true, 30]]);
      expect(await orderCost(o)).toBe(80);
      await quantity(o, 2);
      expect(await settled(o)).toEqual(was);
    });

    it("没填实付、照标价算的：没了的那件本来就没算进来，它的退款也不减；后来填上实付就照实付算", async () => {
      const o = await make({ amount: undefined, items: [{ name: "DEMO 杯", quantity: 2, unitPrice: "50" }] });
      await refund(o, { amount: "50", unitIds: [(await bySeq(o))[1].id], back: true });
      expect(await counted(o)).toEqual([["杯", 1, 50], ["杯", 2, 0]]);
      await quantity(o, 1);
      await settled(o);
      expect(await counted(o)).toEqual([["杯", 1, 50]]);
      await client.query("update orders set amount = '96' where id = $1", [o.id]);
      expect(await counted(o)).toEqual([["杯", 1, 46]]);
      await client.query("update orders set amount = null where id = $1", [o.id]);
      await quantity(o, 2);
      expect(await counted(o)).toEqual([["杯", 1, 50], ["杯", 2, 0]]);
    });

    it("整单取消：退款还在，不算到哪儿；恢复以后照旧", async () => {
      const o = await make();
      const [a] = await bySeq(o);
      await refund(o, { amount: "20", unitIds: [a.id] });
      const was = await settled(o);
      await client.query("update orders set status = '已取消' where id = $1", [o.id]);
      expect(await settled(o)).toEqual([[a.id, "unlisted", true, 30]]);
      expect((await call(db, "GET", "/api/stock/order-costs")).json.orders[o.id]).toBeUndefined();
      expect((await list(o)).map((x) => x.amount)).toEqual(["20"]);
      await client.query("update orders set status = '待发货' where id = $1", [o.id]);
      expect((await settled(o)).map((u) => u.slice(1))).toEqual(was.map((u) => u.slice(1)));
    });

    it("件的详情：一起减的退款写清楚是整单的，几件加起来对得上", async () => {
      const o = await cupsAndLamp(2);
      const lamp = (await bySeq(o)).find((u) => u.name === "DEMO 灯");
      await refund(o, { amount: "50", note: "DEMO 破了", unitIds: [(await bySeq(o)).filter((u) => u.name === "DEMO 杯")[1].id], back: true });
      const lines = async (id: string) => ((await call(db, "GET", `/api/stock/units/${id}`)).json.costLines as any[]).map((l) => [l.label, l.detail, l.cny]);
      expect((await lines(lamp.id)).filter(([label]) => /退/.test(label))).toEqual([]);
      await cups(o, 1);
      await settled(o);
      for (const u of await bySeq(o)) {
        const all = await lines(u.id);
        expect(all.filter(([label]) => /退/.test(label))).toEqual([[expect.any(String), expect.stringMatching(/^整单 50 CNY.*DEMO 破了/), null]]);
        expect(all.at(-1)).toEqual(["分摊到这一件", expect.any(String), u.name === "DEMO 灯" ? "-33.33" : "-16.67"]);
      }
    });
  });

  /** 同一单记了两遍：三件 90 */
  const twins = async (k: number) => {
    const orderNo = `250-97${String(n).padStart(4, "0")}${k}-1000001`;
    const body = { platform: "Amazon.co.jp", amount: "90", orderNo, items: [{ name: "DEMO 杯", quantity: 3 }] };
    const a = await make(body);
    const twin = await call(db, "POST", "/api/orders", { currency: "CNY", ...body });
    await call(db, "POST", `/api/review-items/${twin.json.reviewItemId}/resolve`, { action: "split" });
    return [a, (await call(db, "GET", "/api/orders")).json.orders.find((x: any) => x.orderNo === orderNo && x.id !== a.id)];
  };
  const merge = async (keep: any, drop: any) => expect((await call(db, "POST", "/api/orders/merge", { keepId: keep.id, dropIds: [drop.id] })).status).toBe(200);
  const apart = async () => expect((await call(db, "POST", "/api/trash/restore", { ids: (await call(db, "GET", "/api/trash")).json.items.map((x: any) => x.id) })).status).toBe(200);

  it("退款转走过的单和别的单合并：钱加起来对；合着的时候改件数，也不会跑到别的单的件上；拆回来各是各的", async () => {
    for (const [k, kept] of [[1, true], [2, false]] as const) {
      const [a, b] = await twins(k);
      await refund(a, { amount: "30", note: "DEMO 甲", unitIds: [(await bySeq(a))[2].id], back: true });
      await quantity(a, 2);
      await call(db, "POST", "/api/stock/list", { unitIds: [(await bySeq(b))[2].id], price: "200" });
      const [was, wasB] = [await settled(a), await settled(b)];
      const [keep, drop] = kept ? [a, b] : [b, a];
      await merge(keep, drop);
      await settled(keep);
      expect(await orderCost(keep), String(kept)).toBe(60);
      await apart();
      expect([await settled(a), await settled(b)], String(kept)).toEqual([was, wasB]);

      // 合着的时候把件数改多、改少，再拆开
      await merge(keep, drop);
      for (const q of [3, 2]) {
        await quantity(keep, q);
        await settled(keep);
        expect(await orderCost(keep), `${kept} ${q}`).toBe(60);
      }
      await apart();
      await settled(a);
      await settled(b);
      expect((await list(a)).map((x) => [x.amount, x.note]), String(kept)).toEqual([["30", "DEMO 甲"]]);
      expect(await list(b)).toEqual([]);
      expect([await orderCost(a), await orderCost(b)]).toEqual([60, 90]);
      // 拆开以后件数加回三件：退款回到原来那件
      await quantity(a, 3);
      await settled(a);
      expect((await list(a))[0].units).toMatchObject([{ seq: 3, sentBack: true }]);
    }
  });

  it("两张单都有退款，合并以后各是各的一笔，钱加起来对；拆回来和原来一样", async () => {
    for (const back of [false, true]) {
      const [a, b] = await twins(Number(back));
      await refund(a, { amount: "30", note: "DEMO 甲", unitIds: [(await bySeq(a))[0].id], back });
      await refund(b, { amount: "20", note: "DEMO 乙", unitIds: [(await bySeq(b))[0].id], back });
      const was = [await settled(a), await settled(b)];
      expect((await call(db, "POST", "/api/orders/merge", { keepId: a.id, dropIds: [b.id] })).status).toBe(200);
      expect((await list(a)).map((x) => [x.amount, x.note, x.units.length, x.units[0].sentBack])).toEqual([["30", "DEMO 甲", 1, back], ["20", "DEMO 乙", 1, back]]);
      expect((await settled(a)).map(([, state]) => state).sort()).toEqual(back ? ["unlisted", "written_off", "written_off"] : ["unlisted", "unlisted", "unlisted"]);
      expect(await orderCost(a)).toBe(40);
      const trash = (await call(db, "GET", "/api/trash")).json.items.map((x: any) => x.id);
      expect((await call(db, "POST", "/api/trash/restore", { ids: trash })).status).toBe(200);
      expect([await settled(a), await settled(b)]).toEqual(was);
      expect([await list(a), await list(b)].map((l) => l.map((x) => [x.amount, x.note]))).toEqual([[["30", "DEMO 甲"]], [["20", "DEMO 乙"]]]);
    }
  });

  it("带退款的整单：有退回去的先不让删；撤销出库以后删掉再恢复，两笔退款和成本都回来", async () => {
    const o = await make();
    const [a, b] = await bySeq(o);
    await refund(o, { amount: "50", note: "DEMO 退一件", unitIds: [b.id], back: true });
    await refund(o, { amount: "5", unitIds: [a.id], back: false });
    const remove = () => call(db, "POST", "/api/shipments/delete", { items: [{ orderId: o.id, packageId: null }], withBill: false });
    const no = await remove();
    expect([no.status, no.json.message]).toEqual([409, expect.stringContaining("已出库的先撤销出库")]);
    expect(await settled(o)).toEqual([[a.id, "unlisted", false, 45], [b.id, "written_off", false, 0]]);
    await call(db, "POST", "/api/stock/restore", { unitIds: [b.id] });
    const gone = await remove();
    expect(gone.status).toBe(200);
    expect(await units(o)).toEqual([]);
    expect((await call(db, "POST", "/api/trash/restore", { ids: (await call(db, "GET", "/api/trash")).json.items.map((x: any) => x.id) })).status).toBe(200);
    expect(await settled(o)).toEqual([[a.id, "unlisted", false, 45], [b.id, "unlisted", false, 0]]);
    expect((await list(o)).map((x) => [x.amount, x.note])).toEqual([["50", "DEMO 退一件"], ["5", null]]);
  });

  it("账单里说的笔数：一笔退三件是一笔", async () => {
    const year = Number(shanghaiDay().slice(0, 4));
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
