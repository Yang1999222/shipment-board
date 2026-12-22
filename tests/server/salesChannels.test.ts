/** v3.1 销售渠道：增、改、停用、排序、检查；费率空着和 0 不是一回事。 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import type { SalesChannelView } from "../../shared/contracts/stock.ts";
import { createMemoryDb, type AppDb } from "../../server/db/client.ts";
import { applyMigrations } from "../../server/db/migrate.ts";
import { auditLogs } from "../../server/db/schema.ts";
import { CHANNEL_MAX } from "../../server/services/sales/channels.ts";
import { call } from "./googleFake.ts";

let db: AppDb;
let client: PGlite;
beforeEach(async () => {
  ({ db, client } = await createMemoryDb());
  await applyMigrations(db);
}, 60_000);
afterEach(() => client.close());

const list = async () => (await call(db, "GET", "/api/sales-channels")).json.channels as SalesChannelView[];
const add = (body: object) => call(db, "POST", "/api/sales-channels", body);
const patch = (id: string, body: object) => call(db, "PATCH", `/api/sales-channels/${id}`, body);

describe("销售渠道", () => {
  it("自带三个；新建排在最后；重名（大小写、空格不同也算）不行", async () => {
    expect((await list()).map((c) => [c.name, c.feeRate, c.hasSkuField])).toEqual([["闲鱼", null, false], ["淘宝", null, true], ["京东", null, true]]);
    const r = await add({ name: "  Demo  Shop ", feeRate: "5.5%", hasSkuField: false });
    expect(r.status).toBe(201);
    expect(r.json.channel).toMatchObject({ name: "Demo Shop", feeRate: "5.5", hasSkuField: false, importMapping: {}, disabled: false });
    expect((await list()).at(-1)!.name).toBe("Demo Shop");
    expect(await add({ name: "ｄｅｍｏ shop" })).toMatchObject({ status: 409, json: { code: "duplicate", field: "name" } });
    const both = await Promise.all([add({ name: "小红书" }), add({ name: "小红书" })]);
    expect(both.map((x) => x.status).sort()).toEqual([201, 409]);
  });

  it("费率：0 就是 0，空着是没设；超出范围、写错都说明", async () => {
    const [a] = await list();
    expect((await patch(a!.id, { feeRate: 0 })).json.channel.feeRate).toBe("0");
    expect((await patch(a!.id, { feeRate: "0.6" })).json.channel.feeRate).toBe("0.6");
    expect((await patch(a!.id, { feeRate: "100" })).json.channel.feeRate).toBe("100");
    expect((await patch(a!.id, { feeRate: "" })).json.channel.feeRate).toBeNull();
    for (const feeRate of ["-1", "100.1", "abc", "1.2345"]) expect((await patch(a!.id, { feeRate })).status, feeRate).toBe(400);
    expect((await list())[0]!.feeRate).toBeNull();
  });

  it("改名、停用、启用、调顺序；每次改都有操作记录，没变化不记", async () => {
    const [a, b, c] = await list();
    expect((await patch(b!.id, { name: "淘宝店", disabled: true })).json.channel).toMatchObject({ name: "淘宝店", disabled: true });
    expect((await patch(b!.id, { name: "闲鱼" })).status).toBe(409);
    expect((await patch(b!.id, { disabled: false })).json.channel.disabled).toBe(false);
    expect((await patch(c!.id, { position: 0 })).status).toBe(200);
    expect((await list()).map((x) => x.id)).toEqual([c!.id, a!.id, b!.id]);
    const n = (await db.select().from(auditLogs)).length;
    await patch(b!.id, { name: "淘宝店", position: 2 });
    const logs = await db.select().from(auditLogs);
    expect(logs).toHaveLength(n);
    expect(logs.map((l) => l.summary)).toEqual(["渠道「淘宝」：改名「淘宝店」、停用", "渠道「淘宝店」：启用", "渠道「京东」：调整顺序"]);
    expect(logs[0]).toMatchObject({ action: "sales_channel.update", objectType: "sales_channel", objectId: b!.id, diff: { before: { name: "淘宝", disabled: false }, after: { name: "淘宝店", disabled: true } } });
  });

  it("列对应：只收认识的字段；买家资料的列存不进去；一列不能对应两项", async () => {
    const [a] = await list();
    const importMapping = { externalOrderNo: "订单编号", price: "买家实际支付金额", platformFee: "" };
    expect((await patch(a!.id, { importMapping })).json.channel.importMapping).toEqual(importMapping);
    for (const bad of [{ cost: "成本" }, { price: 1 }, { price: "长".repeat(61) }, { title: "收货人姓名" }, { price: "金额", platformFee: "金额" }, []]) expect((await patch(a!.id, { importMapping: bad })).status, JSON.stringify(bad)).toBe(400);
    expect((await list())[0]!.importMapping).toEqual(importMapping);
  });

  it("名字空、太长、编号不对、太多个都说明；没有删除", async () => {
    for (const name of ["", "  ", "长".repeat(21), 5]) expect((await add({ name })).status).toBe(400);
    expect((await patch("x", { name: "a" })).status).toBe(404);
    expect((await patch("00000000-0000-4000-8000-000000000000", { name: "a" })).status).toBe(404);
    const [a] = await list();
    expect((await patch(a!.id, { disabled: "yes" })).status).toBe(400);
    expect((await patch(a!.id, { position: -1 })).status).toBe(400);
    expect((await call(db, "DELETE", `/api/sales-channels/${a!.id}`)).status).toBe(0);
    for (let i = 3; i < CHANNEL_MAX; i++) await add({ name: `渠道 ${i}` });
    expect(await add({ name: "再来一个" })).toMatchObject({ status: 400, json: { code: "too_many" } });
  });
});
