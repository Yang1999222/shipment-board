/**
 * 随机一单：几样商品，几件上架、卖出、出库、退回商家，有的记过退款、别的费用。件数一步步改少，再照原路改回来（v3.13.1）。
 * 每一步都看：填了实付的，留下的件加起来正好是实付减全部退款；再对一遍账什么都不变；回来的每一步和去的时候一模一样。
 * 平时跑一小段；REFUND_FUZZ_ROUNDS、REFUND_FUZZ_SEED 可以多跑。单号、金额、商品全是编的。
 */
import { afterAll, beforeAll, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { createMemoryDb, type AppDb } from "../../server/db/client.ts";
import { applyMigrations } from "../../server/db/migrate.ts";
import { ensureStock, reconcileStock } from "../../server/services/stock/reconcile.ts";
import { call } from "./googleFake.ts";

const [ROUNDS, FIRST] = [Number(process.env.REFUND_FUZZ_ROUNDS || 30), Number(process.env.REFUND_FUZZ_SEED || 1)];
let db: AppDb;
let client: PGlite;
beforeAll(async () => {
  process.env.FX_REFRESH = "0";
  ({ db, client } = await createMemoryDb());
  await applyMigrations(db);
}, 60_000);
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
  return { int, chance: (p: number) => next() < p, pick: <T>(l: readonly T[]): T => l[int(0, l.length - 1)]! };
}

type Row = { id: string; name: string; seq: number; state: string; surplus: boolean; cost: string | null; item: string | null };
type Fee = { id: string; kind: string; amount: string; note: string | null; unit: string };
const cents = (v: string | null) => Math.round(Number(v) * 100);

async function look() {
  await ensureStock(db);
  expect(await reconcileStock(db), "再对一遍还有变化").toBe(false);
  const units = (await client.query<Row>("select u.id, i.name, u.seq, u.sale_state as state, u.surplus, u.cost_cny as cost, u.item_cost_cny as item from stock_units u join order_items i on i.id = u.order_item_id order by i.name, u.seq")).rows;
  const fees = (await client.query<Fee>("select id, kind, amount, note, scope_id as unit from cost_entries order by id")).rows;
  const at = new Map(units.map((u) => [u.id, `${u.name}#${u.seq}`]));
  return { units, fees, text: [...units.map((u) => `${u.name}#${u.seq} ${u.state}${u.surplus ? " 多出来" : ""} ${u.cost}`), ...fees.map((f) => `${f.kind} ${Number(f.amount)} 在 ${at.get(f.unit)} ${f.note ?? ""}`).sort()] };
}

const post = async (path: string, body: unknown) => {
  const r = await call(db, "POST", path, body);
  expect(r.status, `${path} ${r.text}`).toBeLessThan(300);
  return r.json;
};

async function round(seed: number) {
  const r = dice(seed);
  await client.exec("truncate orders, packages, cost_entries, sales, listings, deleted_shipments, audit_logs cascade");
  const names = ["DEMO 杯", "DEMO 灯", "DEMO 盘"].slice(0, r.int(1, 3));
  const priced = r.chance(0.7);
  const lines = names.map((name) => ({ name, quantity: r.int(1, 4), ...(priced || r.chance(0.3) ? { unitPrice: String(r.int(1, 90)) } : {}) }));
  const paid = r.chance(0.75) ? (r.int(100, 90000) / 100).toFixed(2) : undefined;
  const boxed = r.chance(0.3) ? { items: undefined, parcels: lines.flatMap((l, i) => [{ trackingNo: `DEMOZZ${seed}${i}A`, items: [l] }]) } : { items: lines };
  const order = (await post("/api/orders", { platform: "Amazon.de", currency: "CNY", amount: paid, orderNo: `DEMO-Z-${seed}`, ...boxed })).order;
  const channelId = (await call(db, "GET", "/api/sales-channels")).json.channels[0].id;
  let now = await look();
  const total = now.units.length;
  for (let i = r.int(1, 5); i > 0; i--) {
    now = await look();
    const free = now.units.filter((u) => u.state === "unlisted");
    const u = r.pick(free.length ? free : now.units);
    const what = r.pick(["退款", "退款", "退款", "费用", "上架", "卖出", "出库"]);
    if (what === "退款") {
      const picked = r.chance(0.6) ? [u] : now.units.filter(() => r.chance(0.5));
      if (!picked.length) continue;
      const most = paid ? cents(paid) - now.fees.filter((f) => f.kind === "deposit_refund").reduce((n, f) => n + cents(f.amount), 0) : 5000;
      if (most < 1) continue;
      await post(`/api/stock/refunds/${order.id}`, { currency: "CNY", amount: (r.int(1, most) / 100).toFixed(2), note: r.pick([undefined, "DEMO 破了"]), unitIds: picked.map((x) => x.id), back: picked.every((x) => x.state !== "sold") && r.chance(0.5) });
    } else if (what === "费用") await post(`/api/stock/units/${u.id}/costs`, { kind: "other", currency: "CNY", amount: (r.int(1, 3000) / 100).toFixed(2) });
    else if (u.state !== "unlisted") continue;
    else if (what === "上架") await post("/api/stock/list", { unitIds: [u.id], price: "200" });
    else if (what === "卖出") await post("/api/sales", { unitIds: [u.id], channelId, price: "300" });
    else await post("/api/stock/write-off", { unitIds: [u.id], reason: r.pick(["自用", "退回商家"]) });
  }

  const right = (s: Awaited<ReturnType<typeof look>>) => {
    const kept = s.units.filter((u) => !u.surplus);
    if (!kept.length || kept.some((u) => u.cost == null)) return;
    const seats = new Set(kept.map((u) => u.id));
    const sum = (list: Fee[]) => list.reduce((n, f) => n + cents(f.amount), 0);
    const refunds = s.fees.filter((f) => f.kind === "deposit_refund" && (paid || (seats.has(f.unit) && !f.note?.includes("原来记在"))));
    const items = kept.reduce((n, u) => n + cents(u.item), 0);
    if (paid) expect(items).toBe(cents(paid));
    expect(kept.reduce((n, u) => n + cents(u.cost), 0), s.text.join("\n")).toBe(items - sum(refunds) + sum(s.fees.filter((f) => f.kind !== "deposit_refund" && seats.has(f.unit))));
  };
  now = await look();
  right(now);
  const count = new Map(lines.map((l) => [l.name, l.quantity]));
  const down: { name: string; from: number; before: string[] }[] = [];
  const set = (name: string, n: number) => client.query("update order_items set quantity = $1 where name = $2", [n, name]);
  for (let i = r.int(1, 4); i > 0; i--) {
    const name = r.pick(names.filter((x) => count.get(x)! > 1).length ? names.filter((x) => count.get(x)! > 1) : names);
    const from = count.get(name)!;
    // 件数最少改到 1；整行没了的，见「取消那一行」那条
    if (from < 2) break;
    down.push({ name, from, before: now.text });
    count.set(name, r.int(1, from - 1));
    await set(name, count.get(name)!);
    now = await look();
    right(now);
    expect(now.units.filter((u) => !u.surplus)).toHaveLength([...count.values()].reduce((a, b) => a + b, 0));
  }
  for (const step of down.reverse()) {
    await set(step.name, step.from);
    now = await look();
    right(now);
    expect(now.text, `${step.name} 改回 ${step.from}`).toEqual(step.before);
  }
  expect(now.units).toHaveLength(total);
}

it(`随机 ${ROUNDS} 单：件数改少再照原路改回来，每一步都一样，整单成本始终是实付减退款`, async () => {
  for (let seed = FIRST; seed < FIRST + ROUNDS; seed++) {
    try {
      await round(seed);
    } catch (e) {
      throw new Error(`REFUND_FUZZ_SEED=${seed} REFUND_FUZZ_ROUNDS=1 可以重做这一单\n${e instanceof Error ? e.message : String(e)}`, { cause: e });
    }
  }
}, 600_000);
