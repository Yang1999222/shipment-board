/**
 * v3.13.1 合并时几张单各记过的同一笔费用：随机造几张同号的单，合并、一张张拆开或永久删除，每一步都和照规矩数出来的笔数对。数据全是编的。
 *
 * 规矩：同一个包裹、种类金额币种日期都一样的，几张单各记过的只算一笔（按记得最多的那张）；拆出去的那张自己记了几笔就是几笔；永久删除的归保留的单。
 * 每一轮只由种子决定，失败时报种子：MERGE_FEES_SEED=123 npx vitest run tests/server/mergeFeesFuzz.test.ts。多跑几轮：MERGE_FEES_ROUNDS=300
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { sql } from "drizzle-orm";
import { createMemoryDb, type AppDb } from "../../server/db/client.ts";
import { applyMigrations } from "../../server/db/migrate.ts";
import { auditLogs, costEntries, deletedShipments, events, orderItems, orderPackages, orders, packageLegs, packages } from "../../server/db/schema.ts";
import { refreshOrderStatus } from "../../server/services/orders/lifecycle.ts";
import { ensureStock, reconcileStock } from "../../server/services/stock/reconcile.ts";
import { call } from "./googleFake.ts";

const ROUNDS = Number(process.env.MERGE_FEES_ROUNDS || 40);
const FROM = Number(process.env.MERGE_FEES_FROM || 1);
const ONLY = process.env.MERGE_FEES_SEED ? Number(process.env.MERGE_FEES_SEED) : null;
const NO = "250-9370001-1000001";
const NOS = [NO, `订单编号 ${NO}`, `Order # ${NO}`, `\u202b${NO}`];
const AT = (h: number) => new Date(Date.UTC(2026, 11, 1) + h * 3_600_000);

let db: AppDb;
let client: PGlite;
let clear = "";
const rowsOf = async <T>(q: string) => ((await db.execute(sql.raw(q))) as unknown as { rows: T[] }).rows;
beforeAll(async () => {
  process.env.FX_REFRESH = "0";
  ({ db, client } = await createMemoryDb());
  await applyMigrations(db);
  const empty: string[] = [];
  for (const { t } of await rowsOf<{ t: string }>("select tablename as t from pg_tables where schemaname = 'public'")) if (!/migrations$/.test(t) && !(await rowsOf(`select 1 from "${t}" limit 1`)).length) empty.push(`"${t}"`);
  clear = `truncate ${empty.join(", ")} cascade`;
}, 60_000);
afterAll(() => client.close());

function rng(seed: number) {
  let a = Math.imul(seed, 0x9e3779b1) >>> 0;
  const next = () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const int = (lo: number, hi: number) => lo + Math.floor(next() * (hi - lo + 1));
  return {
    int, chance: (p: number) => next() < p, pick: <T>(list: readonly T[]): T => list[int(0, list.length - 1)]!,
    shuffle: <T>(list: readonly T[]): T[] => list.map((v) => [next(), v] as const).sort((x, y) => x[0] - y[0]).map((x) => x[1]),
  };
}

type Fee = { id: string; pkg: string; key: string };
type Made = { id: string; fees: Fee[] };
const KINDS = [["forwarding_fee", "30", 50], ["forwarding_fee", "30", 50], ["forwarding_fee", "30", 80], ["import_tax", "12", 50]] as const;

/** 数过几次笔数 */
let counted = 0;
async function round(seed: number): Promise<void> {
  const r = rng(seed);
  await client.exec(clear);
  const log: string[] = [];
  const list: Made[] = [];
  for (let i = r.pick([2, 3, 3, 4]); i > 0; i--) {
    const n = list.length;
    const [o] = await db.insert(orders).values({ platform: "Amazon.co.jp", orderNo: NOS[n]!, mergeKey: `Amazon.co.jp｜${NOS[n]}`, currency: "CNY", amount: "100", createdAt: AT(n) }).returning();
    await db.insert(orderItems).values({ orderId: o!.id, name: "DEMO 保温杯 480ml", quantity: r.int(1, 3) });
    const made: Made = { id: o!.id, fees: [] };
    const nos = r.shuffle(["JD9370000001", "JD9370000001", "JD9370000002", null, null]);
    const used = new Set<string>();
    for (let k = r.pick([1, 1, 2]); k > 0; k--) {
      const no = nos.pop()!;
      if (no && used.has(no)) continue;
      if (no) used.add(no);
      const stage = r.pick(["in_transit", "in_transit", "in_transit", "delivered", "cancelled"]);
      const [p] = await db.insert(packages).values({ carrier: r.pick(["京东", "京东", null]), trackingNo: no, stage, createdAt: AT(n) }).returning();
      await db.insert(orderPackages).values({ orderId: o!.id, packageId: p!.id });
      const legs = r.int(1, 3);
      for (let s = 1; s <= legs; s++) await db.insert(packageLegs).values({ packageId: p!.id, seq: s, carrier: "京东", trackingNo: s === legs ? no : `DEMOLEG${n}${k}${s}`, stage: s === legs ? stage : "at_warehouse" });
      if (no && r.chance(0.5)) await db.insert(events).values({ objectType: "package", objectId: p!.id, occurredAt: AT(20), summary: `轨迹${n}` });
      for (let f = r.pick([0, 1, 1, 1, 2]); f > 0; f--) {
        const [kind, amount, at] = r.pick(KINDS);
        const [c] = await db.insert(costEntries).values({ kind, scopeType: "package", scopeId: p!.id, amount, currency: "CNY", paidAt: AT(at), createdAt: AT(60 + made.fees.length) }).returning();
        made.fees.push({ id: c!.id, pkg: p!.id, key: `${kind} ${amount} ${at}` });
      }
      log.push(`单${n} 包裹 ${p!.id.slice(0, 4)} ${no ?? "没单号"} ${stage} ${legs} 段，费用 ${made.fees.filter((f) => f.pkg === p!.id).map((f) => f.key).join("、") || "没有"}`);
    }
    list.push(made);
    await refreshOrderStatus(db, o!.id);
  }
  await ensureStock(db);
  const nth = (id: string) => `单${list.findIndex((o) => o.id === id)}`;
  const booked = async () => (await rowsOf<{ j: object }>("select to_jsonb(c) as j from cost_entries c")).map((x) => JSON.stringify(x.j)).sort();
  const was = await booked();
  const bad = (what: string, detail: unknown) => new Error(`种子 ${seed}：${what}\n${JSON.stringify(detail)}\n${log.join("\n")}`);

  // 合并：一次合完，或者一张张合
  const [keep, ...drops] = r.shuffle(list) as [Made, ...Made[]];
  /** 保留的单、合进来还没拆的、永久删除了的 */
  const inside = new Set([keep]);
  /** 永久删除了一张以后定下来的：哪个包裹并进了哪个 */
  const fixed = new Map<string, string>();
  /** 已取消的包裹没带过来，它的费用搬到了留下的包裹上，别的单又记过一样的：算几笔都说得过去，不数 */
  let vague = false;
  const swaps = async () => {
    const now = new Map(fixed);
    for (const t of await db.select().from(deletedShipments)) for (const m of (t.payload as { merged?: { swap: [string, string | null][] }[] }).merged ?? []) for (const [from, to] of m.swap) now.set(from, to ?? `没带过来 ${from}`);
    return now;
  };
  for (const batch of r.chance(0.6) ? [drops] : drops.map((d) => [d])) {
    const itemsFrom = r.pick([keep, ...batch]).id;
    const x = await call(db, "POST", "/api/orders/merge", { keepId: keep.id, dropIds: batch.map((d) => d.id), itemsFrom });
    log.push(`${batch.map((d) => nth(d.id)).join("、")} 合进 ${nth(keep.id)}，照 ${nth(itemsFrom)}：${x.status} ${x.status === 200 ? x.json.notes.filter((s: string) => /笔/.test(s)).join(" / ") : x.text.slice(0, 80)}`);
    if (x.status === 409) continue;
    if (x.status !== 200) throw bad("合并出错", x.text);
    for (const d of batch) inside.add(d);
    const last = (await db.select().from(auditLogs)).find((a) => a.action === "order.merge" && (a.diff as { dropIds: string[] }).dropIds.includes(batch[0]!.id));
    const diff = last!.diff as { packages: Record<string, string>; leftPackages: string[] };
    log.push(`  并掉 ${Object.entries(diff.packages).map(([a, b]) => `${a.slice(0, 4)}→${b.slice(0, 4)}`).join("、") || "没有"}，没带过来 ${diff.leftPackages.map((x) => x.slice(0, 4)).join("、") || "没有"}`);
    const left = new Set(list.flatMap((o) => o.fees).filter((f) => diff.leftPackages.includes(f.pkg)).map((f) => f.key));
    vague ||= list.flatMap((o) => o.fees).some((f) => left.has(f.key) && !diff.leftPackages.includes(f.pkg)) || left.size < list.flatMap((o) => o.fees).filter((f) => diff.leftPackages.includes(f.pkg)).length;
    await check("合并后");
  }

  /**
   * 每个包裹、每种费用应有几笔：合在一起的几张按记得最多的那张；这个包裹又挂着拆出去的、没合进来的单的，那张自己的另算。
   * 不在保留的单上的（并到了没合进来的那张的包裹上），是同一个包裹，一起按最多的。
   */
  async function expected(): Promise<Record<string, number>> {
    const into = await swaps();
    const place = (id: string): string => (into.has(id) ? place(into.get(id)!) : id);
    const mine = new Set((await db.select().from(orderPackages)).filter((l) => l.orderId === keep.id).map((l) => l.packageId));
    const counts = new Map<string, { in: number[]; out: number[] }>();
    for (const o of list) {
      const own = new Map<string, number>();
      for (const f of o.fees) own.set(`${place(f.pkg)}|${f.key}`, (own.get(`${place(f.pkg)}|${f.key}`) ?? 0) + 1);
      for (const [k, n] of own) {
        const at = counts.get(k) ?? { in: [], out: [] };
        at[inside.has(o) ? "in" : "out"].push(n);
        counts.set(k, at);
      }
    }
    const sum: Record<string, number> = {};
    for (const [k, l] of counts) {
      const [at, key] = k.split("|") as [string, string];
      sum[key] = (sum[key] ?? 0) + (mine.has(at) ? Math.max(0, ...l.in) + l.out.reduce((a, b) => a + b, 0) : Math.max(...l.in, ...l.out));
    }
    return Object.fromEntries(Object.entries(sum).sort());
  }
  async function check(when: string) {
    await ensureStock(db);
    const now: Record<string, number> = {};
    for (const c of await db.select().from(costEntries)) {
      const key = `${c.kind} ${Number(c.amount)} ${Math.round((c.paidAt.getTime() - AT(0).getTime()) / 3_600_000)}`;
      now[key] = (now[key] ?? 0) + 1;
    }
    const [want, got] = [await expected(), Object.fromEntries(Object.entries(now).sort())];
    if (!vague && JSON.stringify(want) !== JSON.stringify(got)) throw bad(`${when}：费用笔数不对`, { 应有: want, 现在: got });
    const linked = new Set((await db.select({ id: orderPackages.packageId }).from(orderPackages)).map((l) => l.id));
    for (const c of await db.select().from(costEntries)) if (!linked.has(c.scopeId)) throw bad(`${when}：费用挂在没有主人的包裹上`, c);
    // 拆出去的、没合进来的，自己记的一笔不差，还在原来的包裹上
    const own = new Set(list.filter((o) => !inside.has(o)).flatMap((o) => o.fees.map((f) => f.id)));
    const [had, has] = [was, await booked()].map((rows) => rows.filter((x) => own.has((JSON.parse(x) as { id: string }).id)));
    if (JSON.stringify(had) !== JSON.stringify(has)) throw bad(`${when}：没合着的单，自己的费用变了`, { 前: had, 后: has });
    if (await reconcileStock(db)) throw bad(`${when}：对完账再对还有变化`, null);
    if (!vague) counted++;
  }

  // 一张张拆开，有时候永久删除一张
  let purged = false;
  for (let left = r.shuffle(drops.filter((d) => inside.has(d))); left.length; ) {
    const d = left[0]!;
    left = left.slice(1);
    const [t] = (await db.select().from(deletedShipments)).filter((x) => x.orderId === d.id);
    if (r.chance(0.2)) {
      const { swap, added } = (t!.payload as { merged: { swap: [string, string | null][]; added: { packages: string[] } }[] }).merged[0]!;
      const before = await swaps();
      const x = await call(db, "POST", "/api/trash/purge", { ids: [t!.id] });
      log.push(`永久删除 ${nth(d.id)}：${x.status}`);
      if (x.status === 200) {
        purged = true;
        for (const [from, to] of swap) fixed.set(from, to ?? `没带过来 ${from}`);
        // 它碰过的包裹定在保留的单上：保留的单自己并进去的那个，以后也不单独回来
        for (const f of keep.fees) if (added.packages.includes(before.get(f.pkg) ?? "")) fixed.set(f.pkg, before.get(f.pkg)!);
        await check(`永久删除 ${nth(d.id)} 后`);
        continue;
      }
    }
    const x = await call(db, "POST", "/api/trash/restore", { ids: [t!.id] });
    log.push(`拆出 ${nth(d.id)}：${x.status} ${JSON.stringify(x.json?.failed ?? [])}`);
    if (x.json?.failed?.length) {
      // 后来合进来的动过它的东西，要先拆那一张
      if (!left.length || !/先恢复/.test(x.text)) throw bad("拆不开", x.text);
      left.push(d);
      continue;
    }
    inside.delete(d);
    await check(`拆出 ${nth(d.id)} 后`);
  }
  if (!purged && JSON.stringify(await booked()) !== JSON.stringify(was)) throw bad("都拆开了，费用和合并前不一样", { 前: was, 后: await booked() });
}

describe("随机对照：合并、拆开、永久删除，费用不多不少", () => {
  const seeds = ONLY != null ? [ONLY] : Array.from({ length: ROUNDS }, (_, i) => FROM + i);
  it(`${seeds.length} 轮`, async () => {
    const failed: string[] = [];
    for (const seed of seeds) await round(seed).catch((e: Error) => failed.push(e.message));
    expect(failed.length ? `${failed.length} 轮不对，第一轮：${failed[0]}` : "").toBe("");
    expect(counted, "大多数时候都数得清").toBeGreaterThan(seeds.length);
  }, 600_000);
});
