/** 一个订单分几张单记着时，确认信里的整单金额不重复算。单号、金额、商品全是编的。 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { eq } from "drizzle-orm";
import type { MailFix, UnpricedOrders } from "../../shared/contracts/stock.ts";
import { createMemoryDb, type AppDb } from "../../server/db/client.ts";
import { applyMigrations } from "../../server/db/migrate.ts";
import { deletedShipments, orderItems, orderPackages, orders } from "../../server/db/schema.ts";
import { processSourceRecord } from "../../server/services/mailIngest/process.ts";
import { upsertSourceRecord } from "../../server/services/mailIngest/sourceStore.ts";
import { createOrder } from "../../server/services/orders.ts";
import { call } from "./googleFake.ts";

let db: AppDb;
let client: PGlite;
let n = 0;
beforeAll(async () => {
  process.env.FX_REFRESH = "0";
  ({ db, client } = await createMemoryDb());
  await applyMigrations(db);
}, 60_000);
afterAll(() => client.close());
beforeEach(async () => {
  await client.exec("truncate orders, packages, source_records, audit_logs, deleted_shipments, review_items cascade");
});

const NO = "250-9400001-1000001";
const CUP = "DEMO 保温杯 480ml";
const [T1, T2] = ["JD9400000001", "JD9400000002"];

const ok = async (method: string, path: string, body?: object) => {
  const r = await call(db, method, path, body);
  if (r.status >= 300 || r.json?.ok === false) throw new Error(`前提不成立 ${method} ${path} ${r.status} ${r.text.slice(0, 300)}`);
  return r.json;
};
/** 不写单价：写了的话库存按单价算成本，「补价格」就不列这一单了 */
async function mail(kind: "确认" | "发货", quantity: number, o: { track?: string; total?: number } = {}) {
  const r = await upsertSourceRecord(db, {
    source: "qq_mail", externalId: `s${++n}`, receivedAt: new Date(Date.UTC(2026, 11, 5, 0, n)), subject: kind === "确认" ? "已订购：“DEMO”" : "已发货：“DEMO”", sender: kind === "确认" ? "auto-confirm@amazon.co.jp" : "shipment-tracking@amazon.co.jp",
    rawText: `Amazon.co.jp\n订单编号 ${NO}\n* ${CUP}\n数量: ${quantity}\n\n${o.track ? `运单号: ${o.track}\n` : ""}${o.total ? `总价 ${o.total} JPY\n` : ""}`,
  });
  if (!r.inserted) throw new Error("没存进去");
  const done = (await processSourceRecord(db, r.record.id)) as { ok: boolean; action?: string; orderId?: string };
  expect(done, JSON.stringify(done)).toMatchObject({ ok: true });
  return done;
}
const total = (amount: number) => mail("确认", 2, { total: amount });

const KINDS = { "「号-2」": { orderNo: `${NO}-2` }, 拆分新建: { orderNo: NO, accountKey: "review|split|demo0001" }, "说过不是重复的": { orderNo: `订单编号 ${NO}` }, 旧写法同号: { orderNo: `订单编号 ${NO}` } } as const;
type Kind = keyof typeof KINDS;
/** a 是邮件建的整单号，b 是同一个订单的另一张；金额都是信里来的，不算人填的 */
async function pair(kind: Kind, amounts: [number | null, number | null], typed = false) {
  const a = (await mail("发货", 1, { track: T1 })).orderId!;
  const made = await createOrder(db, { platform: "Amazon.co.jp", orderNo: "250-9499999-1000001", items: [{ name: CUP, quantity: 1 }], package: { carrier: "京东", trackingNo: T2, stage: "in_transit" }, actor: "mail_job" });
  const b = (made.order as { id: string }).id;
  await db.update(orders).set({ ...KINDS[kind], mergeKey: `demo｜${n}` }).where(eq(orders.id, b));
  if (kind === "说过不是重复的") await ok("POST", "/api/orders/duplicates/keep", { orderIds: [a, b] });
  for (const [i, id] of [a, b].entries()) {
    if (amounts[i] == null) continue;
    if (typed) await ok("PATCH", `/api/orders/${id}`, { amount: String(amounts[i]), currency: "JPY" });
    else await db.update(orders).set({ amount: String(amounts[i]), currency: "JPY" }).where(eq(orders.id, id));
  }
  return { a, b };
}
const paid = async (...ids: string[]) => Promise.all(ids.map(async (id) => {
  const [o] = await db.select().from(orders).where(eq(orders.id, id));
  return o!.amount == null ? null : Number(o!.amount);
}));
/** 「补价格」和「按邮件核对」叫人填的金额 */
const advice = async () => [
  ...((await ok("GET", "/api/stock/unpriced")) as UnpricedOrders).orders.flatMap((o) => o.mailed.map((m) => Number(m.amount))),
  ...((await ok("GET", "/api/stock/mail-check")).fixes as MailFix[]).flatMap((f) => (f.amount ? [Number(f.amount.amount)] : [])),
];
const merge = (keepId: string, dropId: string) => ok("POST", "/api/orders/merge", { keepId, dropIds: [dropId], itemsFrom: keepId });
const back = async (orderId: string) => {
  const ids = (await db.select({ id: deletedShipments.id }).from(deletedShipments).where(eq(deletedShipments.orderId, orderId))).map((r) => r.id);
  expect(await ok("POST", "/api/trash/restore", { ids })).toMatchObject({ failed: [] });
};

describe("没合并过，来了整单 2000 的确认信", () => {
  const APART = ["「号-2」", "拆分新建", "说过不是重复的"] as const;
  it.each(APART)("%s：两张各 1000，都不动，也不叫人改", async (kind) => {
    const { a, b } = await pair(kind, [1000, 1000]);
    await total(2000);
    expect(await paid(a, b)).toEqual([1000, 1000]);
    expect(await advice()).toEqual([]);
  });

  it.each(APART)("%s：整单那张空着、另一张 1000：不填 2000，只提示差的 1000", async (kind) => {
    const { a, b } = await pair(kind, [null, 1000]);
    await total(2000);
    expect(await paid(a, b)).toEqual([null, 1000]);
    expect(await advice()).toEqual([1000]);
  });

  it.each(["「号-2」", "拆分新建"] as const)("%s：另一张空着：照旧写进整单那张，不再叫人给另一张填", async (kind) => {
    const { a, b } = await pair(kind, [1000, null]);
    await total(2000);
    expect(await paid(a, b)).toEqual([2000, null]);
    expect(await advice()).toEqual([]);
  });

  it.each(["「号-2」", "拆分新建"] as const)("%s：两张都空着：照旧", async (kind) => {
    const { a, b } = await pair(kind, [null, null]);
    await total(2000);
    expect(await paid(a, b)).toEqual([2000, null]);
    expect(await advice()).toEqual([]);
  });

  it.each(APART)("%s：人填过的一律不动，空着的那张提示差的 500", async (kind) => {
    const { a, b } = await pair(kind, [1500, null], true);
    await total(2000);
    expect(await paid(a, b)).toEqual([1500, null]);
    expect(await advice()).toEqual([500]);
  });

  it("另一张取消了：它的金额不算，照旧写进整单那张", async () => {
    const { a, b } = await pair("「号-2」", [1000, 1000]);
    await db.update(orders).set({ status: "已取消" }).where(eq(orders.id, b));
    await total(2000);
    expect(await paid(a)).toEqual([2000]);
  });

  it("没有确认信：另一张的包裹不算，空着的那张只提示自己那一箱的 1000，不是加起来的 2000", async () => {
    const { b } = await pair("旧写法同号", [null, 1000]);
    await db.update(orders).set({ orderNo: NO, accountKey: "review|split|demo0001" }).where(eq(orders.id, b));
    await mail("发货", 1, { track: T1, total: 1000 });
    await mail("发货", 1, { track: T2, total: 1000 });
    expect(await advice()).toEqual([1000]);
  });
});

describe("合着时来了整单 2000 的确认信，再恢复", () => {
  const MERGED = (["拆分新建", "旧写法同号"] as const).flatMap((kind) => (["a", "b"] as const).map((keep) => ({ kind, keep })));
  const CASES = MERGED.flatMap((x) => ([[1000, 1000], [1000, null], [null, 1000], [null, null]] as [number | null, number | null][]).map((amounts) => ({ ...x, amounts, text: amounts.map((v) => v ?? "空").join("、") })));

  it.each(CASES)("$kind，留 $keep，合并前 $text：合着时是 2000，恢复后退回合并前的", async ({ kind, keep, amounts }) => {
    const x = await pair(kind, amounts);
    const [k, d] = keep === "a" ? [x.a, x.b] : [x.b, x.a];
    await merge(k, d);
    await total(2000);
    expect(await paid(k)).toEqual([2000]);
    await back(d);
    expect(await paid(x.a, x.b)).toEqual(amounts);
    // 只要有一张记着金额，就不叫人把整单的填给另一张，只提示差的
    if (amounts.some((v) => v != null)) expect(await advice()).toEqual(amounts.some((v) => v == null) ? [1000] : []);
    // 恢复以后再来一封重发的确认信：两张都有金额的还是各自的
    if (amounts.every((v) => v != null)) {
      await total(2000);
      expect(await paid(x.a, x.b)).toEqual(amounts);
    }
  });

  it("合着时来了两封写得不一样的：一直退到合并前的数", async () => {
    const { a, b } = await pair("旧写法同号", [1000, 1000]);
    await merge(a, b);
    await total(2000);
    await total(2300);
    expect(await paid(a)).toEqual([2300]);
    await back(b);
    expect(await paid(a, b)).toEqual([1000, 1000]);
  });

  it("合并前信就改过的：只退合着时的那一次", async () => {
    const { a, b } = await pair("「号-2」", [1000, null]);
    await total(1800);
    await db.update(orders).set({ orderNo: `订单编号 ${NO}` }).where(eq(orders.id, b));
    await merge(a, b);
    await total(2000);
    await back(b);
    expect(await paid(a, b)).toEqual([1800, null]);
  });

  it("合着时人改过的，照人的；改成和信里一样的也算", async () => {
    for (const mine of ["1700", "2000"]) {
      await client.exec("truncate orders, packages, source_records, audit_logs, deleted_shipments, review_items cascade");
      const { a, b } = await pair("旧写法同号", [1000, 1000]);
      await merge(a, b);
      await total(2000);
      if (mine === "2000") await ok("PATCH", `/api/orders/${a}`, { amount: "1999", currency: "JPY" });
      await ok("PATCH", `/api/orders/${a}`, { amount: mine, currency: "JPY" });
      await back(b);
      expect(await paid(a, b)).toEqual([Number(mine), 1000]);
    }
  });

  it("合着时点「按邮件核对」补上的，也是信里的数：一样退回去", async () => {
    const { a, b } = await pair("旧写法同号", [null, null]);
    await db.delete(orderPackages).where(eq(orderPackages.orderId, b));
    await db.update(orderItems).set({ quantity: 2 }).where(eq(orderItems.orderId, a));
    await merge(a, b);
    await mail("发货", 1, { track: T1, total: 1300 });
    expect(await paid(a)).toEqual([null]);
    await ok("POST", "/api/stock/mail-check", { apply: [a] });
    expect(await paid(a)).toEqual([1300]);
    await back(b);
    expect(await paid(a, b)).toEqual([null, null]);
  });

  it("旁边还有一张「号-2」记着金额：并着的单也不写整单的数", async () => {
    const { a, b } = await pair("旧写法同号", [1000, 1000]);
    const more = await createOrder(db, { platform: "Amazon.co.jp", orderNo: `${NO}-2`, amount: "1000", currency: "JPY", items: [{ name: CUP, quantity: 1 }], actor: "mail_job" });
    await merge(a, b);
    await total(3000);
    expect(await paid(a, (more.order as { id: string }).id)).toEqual([1000, 1000]);
    expect(await advice()).toEqual([]);
    await back(b);
    expect(await paid(a, b)).toEqual([1000, 1000]);
  });

  it("人填过再合并的：信没改过它，恢复后也不变", async () => {
    const { a, b } = await pair("旧写法同号", [1500, 1000], true);
    await merge(a, b);
    await total(2000);
    await back(b);
    expect(await paid(a, b)).toEqual([1500, 1000]);
  });

  it("并进来两张、先后恢复：不管先恢复哪张，三张都是各自原来的", async () => {
    for (const first of [0, 1]) {
      await client.exec("truncate orders, packages, source_records, audit_logs, deleted_shipments, review_items cascade");
      const { a, b } = await pair("旧写法同号", [1000, 1000]);
      const more = await createOrder(db, { platform: "Amazon.co.jp", orderNo: "250-9499998-1000001", items: [{ name: CUP, quantity: 1 }], actor: "mail_job" });
      const c = (more.order as { id: string }).id;
      await db.update(orders).set({ orderNo: `单号 ${NO}`, amount: "1000", currency: "JPY" }).where(eq(orders.id, c));
      await merge(a, b);
      await mail("确认", 3, { total: 2500 });
      await merge(a, c);
      await mail("确认", 3, { total: 3000 });
      const order = first ? [c, b] : [b, c];
      for (const id of order) await back(id);
      expect(await paid(a, b, c)).toEqual([1000, 1000, 1000]);
    }
  });
});
