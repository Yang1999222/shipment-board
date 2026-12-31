/* eslint-disable @typescript-eslint/no-explicit-any */
/** 账单能选哪几年（v3.18.7）：不只看下单日期。去年买的货，今年付税费、收退款、卖出，今年也要选得到。数据是编的。 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { createMemoryDb, type AppDb } from "../../server/db/client.ts";
import { applyMigrations } from "../../server/db/migrate.ts";
import { shanghaiDay } from "../../server/services/fxRates.ts";
import { call } from "./googleFake.ts";

let db: AppDb;
let client: PGlite;
beforeEach(async () => {
  process.env.FX_REFRESH = "0";
  ({ db, client } = await createMemoryDb());
  await applyMigrations(db);
}, 60_000);
afterEach(() => client.close());

const bill = async (q = "") => (await call(db, "GET", `/api/bill${q}`)).json;
/** 2023 年下的一单，一件 */
const old = async () => {
  const o = (await call(db, "POST", "/api/orders", { platform: "其他", currency: "CNY", amount: "100", orderNo: "DEMO-Y-1", items: [{ name: "DEMO 杯子", quantity: 1 }] })).json.order;
  expect((await call(db, "POST", `/api/orders/${o.id}/packages`, { stage: "delivered" })).status).toBeLessThan(300);
  await client.query("update orders set ordered_at = '2023-11-05T04:00:00Z' where id = $1", [o.id]);
  const [link] = (await client.query("select package_id from order_packages where order_id = $1", [o.id])).rows as any[];
  return { id: o.id as string, packageId: link.package_id as string };
};
const sell = async (o: any) => {
  const unit = (await call(db, "GET", `/api/stock?status=all&order=${o.id}`)).json.units[0];
  const channel = (await client.query("select id from sales_channels limit 1")).rows[0] as any;
  const r = await call(db, "POST", "/api/sales", { unitIds: [unit.id], channelId: channel.id, price: "150" });
  expect(r.status).toBe(200);
  return r.json.sale;
};

describe("账单能选哪几年", () => {
  it("只有下过单的那年：就那一年", async () => {
    await old();
    expect(await bill()).toMatchObject({ year: 2023, years: [2023] });
  });

  it("后来的年份付过税费：选得到，打开就是那年，那年的税费也在", async () => {
    const o = await old();
    expect((await call(db, "POST", `/api/packages/${o.packageId}/costs`, { kind: "import_tax", amount: "12", currency: "CNY", paidDay: "2024-02-03" })).status).toBeLessThan(300);
    const now = await bill();
    expect(now).toMatchObject({ year: 2024, years: [2024, 2023], total: { cny: "0" }, fees: { cny: "12", count: 1 } });
    expect(await bill("?year=2023")).toMatchObject({ year: 2023, years: [2024, 2023], total: { cny: "100" }, fees: { count: 0 } });
  });

  it("年份按北京时间：北京已经是元旦，就算新的一年", async () => {
    const o = await old();
    await call(db, "POST", `/api/packages/${o.packageId}/costs`, { kind: "import_tax", amount: "12", currency: "CNY", paidDay: "2024-02-03" });
    await client.query("update cost_entries set paid_at = '2024-12-31T17:00:00Z'");
    expect((await bill()).years).toEqual([2025, 2023]);
  });

  it("后来的年份卖出过：选得到；那笔取消了就不算", async () => {
    const o = await old();
    const sale = await sell(o);
    const thisYear = Number(shanghaiDay().slice(0, 4));
    expect((await bill()).years).toEqual([thisYear, 2023]);
    expect((await call(db, "POST", `/api/sales/${sale.id}/cancel`, {})).status).toBe(200);
    expect((await bill()).years).toEqual([2023]);
  });

  it("一单都没有：今年（北京时间）", async () => {
    const thisYear = Number(shanghaiDay().slice(0, 4));
    expect(await bill()).toMatchObject({ year: thisYear, years: [thisYear] });
  });
});
