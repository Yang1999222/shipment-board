/**
 * 随机造单：删包裹再恢复、照原样保存分配，前后要一模一样；中间件数不变、动过的件不丢。
 * 平时跑一小段；FUZZ_ROUNDS、FUZZ_SEED 可以多跑。单号、金额、商品全是编的。
 */
import { afterAll, beforeAll, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { eq } from "drizzle-orm";
import type { StockPage } from "../../shared/contracts/stock.ts";
import { createMemoryDb, type AppDb } from "../../server/db/client.ts";
import { applyMigrations } from "../../server/db/migrate.ts";
import { costEntries, orderItemAllocations, orderItems, orderPackages, orders, packages, salesChannels, stockUnits } from "../../server/db/schema.ts";
import { refreshOrderStatus } from "../../server/services/orders/lifecycle.ts";
import { ensureStock, reconcileStock } from "../../server/services/stock/reconcile.ts";
import { call } from "./googleFake.ts";

const [ROUNDS, FIRST] = [Number(process.env.FUZZ_ROUNDS || 25), Number(process.env.FUZZ_SEED || 1)];
const [CUP, LAMP, NO] = ["DEMO 保温杯 480ml", "DEMO 折叠台灯 暖光", "250-9700001-1000001"];
let db: AppDb;
let client: PGlite;
let channelId = "";
beforeAll(async () => {
  process.env.FX_REFRESH = "0";
  ({ db, client } = await createMemoryDb());
  await applyMigrations(db);
  channelId = (await db.select().from(salesChannels))[0]!.id;
}, 90_000);
afterAll(() => client.close());

function dice(seed: number) {
  let a = Math.imul(seed, 0x9e3779b1) >>> 0;
  const next = () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const int = (lo: number, hi: number) => lo + Math.floor(next() * (hi - lo + 1));
  const hex = (n: number) => Array.from({ length: n }, () => int(0, 15).toString(16)).join("");
  return { int, chance: (p: number) => next() < p, pick: <T>(l: readonly T[]): T => l[int(0, l.length - 1)]!, id: () => `${hex(8)}-${hex(4)}-4${hex(3)}-a${hex(3)}-${hex(12)}` };
}

const ok = async (method: string, path: string, body?: unknown) => {
  const r = await call(db, method, path, body);
  expect(r.status, r.text).toBe(200);
  return r.json;
};
const units = async () => {
  await ensureStock(db);
  expect(await reconcileStock(db), "再对一次账还有变化").toBe(false);
  return db.select().from(stockUnits).orderBy(stockUnits.orderItemId, stockUnits.seq);
};
async function look() {
  const list = await units();
  const page = (await ok("GET", "/api/stock?status=all&size=200")) as StockPage;
  return {
    状态: await refreshOrderStatus(db, (await db.select().from(orders))[0]!.id),
    件: list.map((u) => [u.id, u.orderItemId, u.seq, u.packageId, u.place, u.saleState, u.surplus, u.itemCostCny, u.feesCny, u.receivedAt?.toISOString() ?? null].join(" ")),
    利润: page.units.map((u) => `${u.id} ${u.profit}`).sort(), 占用: page.capital,
    费用: (await db.select().from(costEntries).orderBy(costEntries.id)).map((c) => `${c.scopeType} ${c.scopeId} ${c.amount}`),
    分配: (await db.select().from(orderItemAllocations)).map((a) => `${a.orderItemId} ${a.packageId} ${a.quantity}`).sort(),
  };
}

it(`随机 ${ROUNDS} 单`, async () => {
  let removed = 0;
  for (let seed = FIRST; seed < FIRST + ROUNDS; seed++) {
    await client.exec("truncate orders, packages, cost_entries, sales, deleted_shipments, audit_logs, source_records cascade");
    const r = dice(seed);
    const log = [`#${seed}`];
    const orderId = r.id();
    await db.insert(orders).values({ id: orderId, platform: "Amazon.co.jp", orderNo: NO, status: "运输中", currency: "CNY", amount: "1000" });
    await db.insert(orderItems).values(Array.from({ length: r.int(1, 4) }, () => ({ id: r.id(), orderId, name: r.chance(0.85) ? CUP : LAMP, quantity: r.int(1, 3), unitPrice: r.pick([null, null, "100", "200"]) })));
    for (let i = 0; i < r.int(2, 3); i++) {
      const id = r.id();
      await db.insert(packages).values({ id, carrier: "京东", trackingNo: `JD97000000${i}1`, stage: r.pick(["in_transit", "delivered"]) });
      await db.insert(orderPackages).values({ orderId, packageId: id });
      if (r.chance(0.5)) await db.insert(costEntries).values({ kind: "forwarding_fee", scopeType: "package", scopeId: id, amount: r.pick(["10", "100"]), currency: "CNY", paidAt: new Date("2026-12-03T00:00:00Z") });
    }
    const boxes = async () => (await db.select().from(orderPackages)).map((l) => l.packageId).sort();
    const allocate = async () => {
      const list: { orderItemId: string; packageId: string; quantity: number }[] = [];
      for (const i of await db.select().from(orderItems).orderBy(orderItems.id)) {
        let left = i.quantity;
        for (const packageId of await boxes()) if (left && r.chance(0.5)) {
          const quantity = r.int(1, left);
          list.push({ orderItemId: i.id, packageId, quantity });
          left -= quantity;
        }
      }
      await ok("PUT", `/api/orders/${orderId}/allocations`, { allocations: list });
    };
    const same = async () => ok("PUT", `/api/orders/${orderId}/allocations`, { allocations: await db.select().from(orderItemAllocations) });
    const restore = async () => {
      const ids = ((await ok("GET", "/api/trash")).items as { id: string }[]).map((t) => t.id);
      if (r.chance(0.5)) ids.reverse();
      expect((await ok("POST", "/api/trash/restore", { ids })).failed, log.join(" → ")).toEqual([]);
    };
    /** 删一个包裹。里面有上架、卖出的件就不让删，什么都不变；多半挑能删的，不然后面没东西可查 */
    const remove = async (from: string[]) => {
      const used = new Set((await units()).filter((u) => u.saleState !== "unlisted").map((u) => u.packageId));
      const can = from.filter((p) => !used.has(p));
      const packageId = r.pick(can.length && r.chance(0.8) ? can : from);
      const was = used.has(packageId) ? await look() : null;
      const res = await call(db, "POST", "/api/shipments/delete", { items: [{ orderId, packageId }] });
      expect(res.status, `${was ? "有动过的件还让删" : "删包裹"}；${log.join(" → ")}`).toBe(was ? 409 : 200);
      if (was) expect(await look(), `没删成也变了；${log.join(" → ")}`).toEqual(was);
      else removed++;
      return packageId;
    };
    if (r.chance(0.9)) await allocate();
    for (let step = 0; step < 5; step++) {
      const free = (await units()).filter((u) => u.saleState === "unlisted" && !u.surplus);
      const op = r.pick(["卖出", "上架", "单件费用", "分配", "删了改分配再恢复"] as const);
      log.push(op);
      if (op === "卖出" && free.length) await ok("POST", "/api/sales", { channelId, unitIds: [r.pick(free).id], price: "300" });
      if (op === "上架" && free.length) await ok("POST", "/api/stock/list", { channelIds: [channelId], unitIds: [r.pick(free).id], price: "300" });
      if (op === "单件费用" && free.length) await ok("POST", `/api/stock/units/${r.pick(free).id}/costs`, { kind: "other", amount: "10", currency: "CNY", paidDay: "2026-12-10" });
      if (op === "分配") await allocate();
      if (op === "删了改分配再恢复") {
        await remove(await boxes());
        await allocate();
        await restore();
      }

      const was = await look();
      const kept = async (what: string) => {
        const now = await units();
        const brief = (rows: readonly string[]) => rows.map((x) => x.split(" ")).map((x) => [x[0], x[5], x[6], x[7]].join(" ")).sort();
        expect(brief(now.map((u) => [u.id, u.orderItemId, u.seq, u.packageId, u.place, u.saleState, u.surplus, u.itemCostCny].join(" "))), `${what}：件数、状态、商品成本；${log.join(" → ")}`).toEqual(brief(was.件));
      };
      await same();
      expect(await look(), `照原样保存；${log.join(" → ")}`).toEqual(was);
      const all = await boxes();
      const first = await remove(all);
      await kept("删一个");
      if (r.chance(0.5)) await same();
      if (all.length > 2 && r.chance(0.5)) {
        await remove(all.filter((p) => p !== first));
        await kept("删两个");
      }
      await restore();
      expect(await look(), `删了再恢复；${log.join(" → ")}`).toEqual(was);
    }
  }
  expect(removed, "真删掉的太少，等于没查").toBeGreaterThan(ROUNDS * 2);
}, 600_000);
