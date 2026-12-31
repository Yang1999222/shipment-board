/**
 * v3.7 合并重复的订单：随机造几张同号的单，合并、再点一次、全部恢复，看有没有丢东西；每恢复一张，都看几张单的钱对不对（checkMoney）。数据全是编的。
 *
 * 每一轮只由种子决定（编号也由种子生成），失败时报种子，单独重跑：
 *   MERGE_FUZZ_SEED=123 npx vitest run tests/server/mergeOrdersFuzz.test.ts
 * 大轮数：MERGE_FUZZ_ROUNDS=2000（从 MERGE_FUZZ_FROM 开始，默认 1）；跑完打印每种问题出现几次、哪一轮最先出现。
 *
 * 已知的一种还没改（很少见，如种子 1058，v3.18.6 查清了）：已取消的包裹不带过来，它的运费要另找一个还在走的包裹挂着（mergePackages.ts 的 host）。
 * 保留的单只有一个和第三张单共用的包裹时，只能挂在那上面，而包裹上的运费照里面的货分，第三张单就也分到一份：合并那一刻就开始了，不管它自己合没合进来。
 * 是谁的都记着，不用猜；缺的是能挂的地方：费用只能记在包裹、箱子、件上，不能记在单上。几张加起来不少，都拆开后各回各的。
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { sql } from "drizzle-orm";
import { createMemoryDb, type AppDb } from "../../server/db/client.ts";
import { applyMigrations } from "../../server/db/migrate.ts";
import {
  auditLogs, categories, consolidationPackages, consolidations, costEntries, events, importBatches, importBatchItems, mediaImages, notionMirrors, orderCategories, orderItemAllocations, orderItems, orderPackages, orders, orderTags, packageForwarding, packageInbound, packageLegs, packages, reviewItems, salesChannels, sourceRecords, stockUnits, tags, taskLinks, tasks,
} from "../../server/db/schema.ts";
import { purgeExpiredTrash } from "../../server/services/trash.ts";
import { refreshOrderStatus } from "../../server/services/orders/lifecycle.ts";
import { ensureStock, reconcileStock } from "../../server/services/stock/reconcile.ts";
import { call } from "./googleFake.ts";

const ROUNDS = Number(process.env.MERGE_FUZZ_ROUNDS || 40);
const FROM = Number(process.env.MERGE_FUZZ_FROM || 1);
const ONLY = process.env.MERGE_FUZZ_SEED ? Number(process.env.MERGE_FUZZ_SEED) : null;

let db: AppDb;
let client: PGlite;
let tables: string[] = [];
let pk = new Map<string, string[]>();
let clear = "";
const rowsOf = async <T>(q: string) => ((await db.execute(sql.raw(q))) as unknown as { rows: T[] }).rows;

beforeAll(async () => {
  process.env.FX_REFRESH = "0";
  ({ db, client } = await createMemoryDb());
  await applyMigrations(db);
  tables = (await rowsOf<{ t: string }>("select tablename as t from pg_tables where schemaname = 'public' order by 1")).map((r) => r.t).filter((t) => !/migrations$/.test(t));
  const keys = await rowsOf<{ t: string; c: string }>("select i.indrelid::regclass::text as t, a.attname as c from pg_index i join pg_attribute a on a.attrelid = i.indrelid and a.attnum = any(i.indkey) where i.indisprimary order by 1, a.attnum");
  pk = new Map(tables.map((t) => [t, keys.filter((k) => k.t === t).map((k) => k.c)]));
  const seeded = new Set<string>();
  for (const t of tables) if ((await rowsOf(`select 1 from "${t}" limit 1`)).length) seeded.add(t);
  clear = `truncate ${tables.filter((t) => !seeded.has(t)).map((t) => `"${t}"`).join(", ")} cascade; delete from sales_channels where name_key = 'demo 渠道'`;
}, 60_000);
afterAll(() => client.close());

// —— 随机数 ——
function rng(seed: number) {
  let a = Math.imul(seed, 0x9e3779b1) >>> 0;
  const next = () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const int = (lo: number, hi: number) => lo + Math.floor(next() * (hi - lo + 1));
  const hex = (n: number) => Array.from({ length: n }, () => int(0, 15).toString(16)).join("");
  return {
    int, chance: (p: number) => next() < p,
    pick: <T>(list: readonly T[]): T => list[int(0, list.length - 1)]!,
    some: <T>(list: readonly T[], p: number): T[] => list.filter(() => next() < p),
    shuffle: <T>(list: readonly T[]): T[] => list.map((v) => [next(), v] as const).sort((x, y) => x[0] - y[0]).map((x) => x[1]),
    id: () => `${hex(8)}-${hex(4)}-4${hex(3)}-a${hex(3)}-${hex(12)}`,
  };
}
type Rng = ReturnType<typeof rng>;

// —— 整库快照 ——
type Row = Record<string, unknown>;
type Dump = Map<string, Map<string, Row>>;
async function dump(): Promise<Dump> {
  const all = await rowsOf<{ t: string; j: Row }>(tables.map((t) => `select '${t}' as t, to_jsonb(x) as j from "${t}" x`).join(" union all "));
  const out: Dump = new Map(tables.map((t) => [t, new Map()]));
  for (const { t, j } of all) out.get(t)!.set(pk.get(t)!.map((c) => String(j[c])).join("|"), j);
  return out;
}
const list = (d: Dump, t: string) => [...d.get(t)!.values()];
const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

type Finding = { sig: string; detail: string };
type Diff = { t: string; key: string; col: string; from: unknown; to: unknown };
function diffOf(a: Dump, b: Dump): Diff[] {
  const out: Diff[] = [];
  for (const t of tables) {
    const [x, y] = [a.get(t)!, b.get(t)!];
    for (const [key, row] of x) {
      const now = y.get(key);
      if (!now) out.push({ t, key, col: "少了", from: row, to: null });
      else for (const c of Object.keys(row)) if (!same(row[c], now[c])) out.push({ t, key, col: c, from: row[c], to: now[c] });
    }
    for (const [key, row] of y) if (!x.has(key)) out.push({ t, key, col: "多了", from: null, to: row });
  }
  return out;
}

// —— 造数据 ——
const NO = "250-9300001-1000001";
const NAMES = ["DEMO 保温杯 480ml", "DEMO 杯刷", "DEMO 折叠台灯 暖光", "DEMO 收纳盒 大号"];
const TRACKS = ["JD9300000001", "JD9300000002", "JD9300000003"];
const AT = (h: number) => new Date(Date.UTC(2026, 11, 1, 0) + h * 3_600_000);
const STAGES = ["pending_ship", "in_transit", "in_transit", "awaiting_pickup", "at_warehouse", "delivered", "delivered", "cancelled"];
type Made = { ids: string[]; packageIds: string[]; log: string[] };

async function build(r: Rng, seed: number): Promise<Made> {
  const twice = rng(seed + 4_000_000);
  const log: string[] = [];
  const say = (s: string) => log.push(s);
  const n = r.pick([2, 2, 3, 4]);
  const boxes = [r.id(), r.id()];
  await db.insert(consolidations).values(boxes.map((id) => ({ id, status: "packed", forwarder: "myus", createdAt: AT(1) })));
  const tagIds = [r.id(), r.id(), r.id()];
  await db.insert(tags).values(tagIds.map((id, i) => ({ id, name: `DEMO 标签${i}`, nameKey: `demo 标签${i}` })));
  const catIds = [r.id(), r.id()];
  await db.insert(categories).values(catIds.map((id, i) => ({ id, name: `DEMO 类${i}`, nameKey: `demo 类${i}` })));
  const channelId = r.id();
  await db.insert(salesChannels).values({ id: channelId, name: "DEMO 渠道", nameKey: "demo 渠道" });
  const batchId = r.id();
  await db.insert(importBatches).values({ id: batchId, sourceKind: "demo", inputDigest: "x", ledgerDigest: "x", status: "committed" });

  const ids: string[] = [];
  const itemIds: string[] = [];
  const packageIds: string[] = [];
  const money = (from = r) => String(from.int(10, 90) * 10);
  for (let i = 0; i < n; i++) {
    const id = r.id();
    ids.push(id);
    const lockable = ["notes", "amount", "currency", "orderedAt", "expectedDeliveryDate", "itemName", "platform", "orderNo"];
    const platform = r.pick(["Amazon.co.jp", "Amazon.co.jp", "亚马逊", "本地录入"]);
    const orderNo = [NO, `订单编号 ${NO}`, `\u202b${NO}`, `${NO} `][i]!;
    const eta = r.chance(0.4) ? `2026-12-${r.int(10, 28)}` : null;
    const o: typeof orders.$inferInsert = {
      id, platform, orderNo, mergeKey: `${platform}｜${orderNo}`, createdAt: AT(i), currency: r.pick(["CNY", "CNY", "JPY", null]), amount: r.chance(0.6) ? money() : null,
      orderedAt: r.chance(0.5) ? AT(-24 * r.int(1, 5)) : null, expectedDeliveryDate: eta, systemEta: eta, notes: r.chance(0.4) ? `DEMO 备注${r.int(1, 3)}` : null, remark: r.chance(0.3) ? `DEMO 我记的${r.int(1, 3)}` : null,
      pointsUsed: r.chance(0.2) ? r.int(1, 90) : null, latestSummary: r.chance(0.3) ? `DEMO 摘要${i}` : null, anomalyFlags: r.chance(0.2) ? [r.pick(["甲", "乙"])] : [],
      accountKey: r.pick([null, null, "review|confirm_create|demo", "demo-account"]),
      fulfillmentConfirmedAt: r.chance(0.15) ? AT(50) : null,
      fieldLocks: Object.fromEntries(r.some(lockable, 0.12).map((f) => [f, { locked: true, lockedBy: "user" }])),
    };
    await db.insert(orders).values(o);
    await db.insert(auditLogs).values({ actor: r.pick(["user", "mail_job"]), action: "order.create", objectType: "order", objectId: id, summary: "建单", diff: { input: { amount: o.amount ?? undefined } } });
    const items = r.shuffle(NAMES).slice(0, r.pick([1, 1, 2, 3])).map((name) => ({
      id: r.id(), orderId: id, name, quantity: r.int(1, 7), unitPrice: r.chance(0.5) ? money() : null, sku: r.chance(0.3) ? `DEMO-${r.int(1, 9)}` : null, cancelled: false,
    }));
    if (items.length > 1 && r.chance(0.25)) items[r.int(0, items.length - 1)]!.cancelled = true;
    if (r.chance(0.04)) items.length = 0;
    // 旧版本从信里把同一样商品读出来两遍：同名、都没标价的两行，编号先后不定
    if (items.length && twice.chance(0.4)) {
      const it = twice.pick(items);
      Object.assign(it, { unitPrice: null, sku: null, cancelled: false });
      items.splice(twice.int(0, items.length), 0, { ...it, id: twice.id(), quantity: twice.int(1, 7) });
    }
    if (items.length) await db.insert(orderItems).values(items);
    itemIds.push(...items.map((x) => x.id));
    say(`单${i} ${platform} [${items.map((x) => `${x.name.slice(5)}×${x.quantity}${x.cancelled ? "(取消)" : ""}`).join(", ")}] 锁 ${Object.keys(o.fieldLocks!).join(",") || "无"}`);

    const mine: string[] = [];
    if (i && packageIds.length && r.chance(0.15)) {
      const shared = r.pick(packageIds);
      mine.push(shared);
      await db.insert(orderPackages).values({ orderId: id, packageId: shared, createdAt: AT(i) });
      say(`  和前面的单共用包裹 ${shared.slice(0, 4)}`);
    }
    const free = r.shuffle(TRACKS);
    for (let k = r.pick([0, 1, 1, 2]); k > 0; k--) {
      const pid = r.id();
      const no = r.chance(0.75) ? free.pop()! : null;
      const stage = no ? r.pick(STAGES) : r.pick(["pending_ship", "pending_ship", "in_transit"]);
      const trackingNo = no && r.chance(0.2) ? `jd ${no.slice(2)}` : no;
      await db.insert(packages).values({
        id: pid, carrier: r.pick(["京东", "京东", null]), trackingNo, stage, createdAt: AT(i), route: r.pick([null, null, "direct", "forwarding"]), expectedDeliveryDate: r.chance(0.3) ? `2026-12-${r.int(10, 28)}` : null, latestSummary: r.chance(0.5) ? `DEMO 包裹${pid.slice(0, 2)}` : null,
      });
      await db.insert(orderPackages).values({ orderId: id, packageId: pid, createdAt: AT(i) });
      const legs = r.pick([0, 1, 1, 2, 3]);
      const legIds: string[] = [];
      for (let s = 1; s <= legs; s++) {
        const legId = r.id();
        legIds.push(legId);
        await db.insert(packageLegs).values({ id: legId, packageId: pid, seq: s, carrier: "京东", trackingNo: s === legs ? trackingNo : `DEMOLEG${pid.slice(0, 6)}${s}`, stage: s === legs ? stage : "at_warehouse", closedAt: s === legs && !["delivered", "at_warehouse"].includes(stage) ? null : AT(20 + s), createdAt: AT(i) });
      }
      const boxed = r.chance(0.2);
      if (boxed) await db.insert(consolidationPackages).values({ consolidationId: r.pick(boxes), packageId: pid, role: "inbound" });
      const stored = r.chance(0.3);
      if (stored) await db.insert(packageInbound).values({ packageId: pid, weightKg: `${r.int(1, 9)}.5`, inboundAt: AT(30) });
      if (r.chance(0.3)) await db.insert(packageForwarding).values({ packageId: pid, forwarder: r.pick(["myus", "jchere"]), warehouse: `DEMO 仓${i}` });
      for (let e = r.int(0, 3); e > 0; e--) {
        await db.insert(events).values({ id: r.id(), objectType: "package", objectId: pid, packageLegId: legIds.length && r.chance(0.5) ? r.pick(legIds) : null, occurredAt: AT(20 + e), receivedAt: AT(20 + e), summary: `轨迹${e}`, fingerprint: r.chance(0.8) ? `p${e}` : null });
      }
      if (r.chance(0.3)) await db.insert(costEntries).values({ id: r.id(), kind: r.pick(["import_tax", "forwarding_fee"]), scopeType: "package", scopeId: pid, amount: String(r.int(5, 50)), currency: "CNY", paidAt: AT(40), createdAt: AT(40) });
      if (r.chance(0.2)) await db.insert(tasks).values({ id: r.id(), type: "follow_up", title: `查件${i}`, objectType: "package", objectId: pid, createdAt: AT(41) });
      if (r.chance(0.2)) await db.insert(mediaImages).values({ id: r.id(), orderId: id, packageId: pid, kind: "package", mimeType: "image/png", byteSize: 4, data: Buffer.from("demo"), createdAt: AT(i) });
      mine.push(pid);
      packageIds.push(pid);
      say(`  包裹 ${pid.slice(0, 4)} ${trackingNo ?? "没单号"} ${stage} ${legs}段${boxed ? " 在箱里" : ""}${stored ? " 入过仓" : ""}`);
    }
    // 分配：每件商品装到几个包裹里，总数不超过件数
    for (const it of items) {
      let room = it.quantity;
      for (const p of mine) {
        if (room < 1 || !r.chance(0.4)) continue;
        const quantity = r.int(1, room);
        room -= quantity;
        await db.insert(orderItemAllocations).values({ orderItemId: it.id, packageId: p, quantity, createdAt: AT(i) });
      }
    }
    const tagged = r.some(tagIds, 0.4);
    if (tagged.length) await db.insert(orderTags).values(tagged.map((tagId) => ({ orderId: id, tagId, source: r.pick(["manual", "auto", "dismissed"]), createdAt: AT(i) })));
    if (r.chance(0.4)) await db.insert(orderCategories).values({ orderId: id, categoryId: r.pick([...catIds, null]), source: r.pick(["auto", "manual"]) });
    for (let e = r.int(0, 3); e > 0; e--) await db.insert(events).values({ id: r.id(), objectType: "order", objectId: id, occurredAt: AT(10 + e), receivedAt: AT(10 + e), summary: `订单动态${e}`, fingerprint: r.chance(0.8) ? `o${e}` : null });
    if (r.chance(0.4)) {
      const taskId = r.id();
      await db.insert(tasks).values({ id: taskId, type: "follow_up", title: `催发货${i}`, objectType: "order", objectId: id, createdAt: AT(42) });
      if (r.chance(0.5)) await db.insert(taskLinks).values({ id: r.id(), taskId, url: "https://example.com/demo", title: "DEMO", createdAt: AT(42) } as never);
    }
    for (let m = r.pick([0, 0, 1, 2]); m > 0; m--) await db.insert(mediaImages).values({ id: r.id(), orderId: id, orderItemId: items.length && r.chance(0.5) ? r.pick(items).id : null, kind: "product", isMain: m === 1, mimeType: "image/png", byteSize: 4, data: Buffer.from("demo"), createdAt: AT(i) });
    if (r.chance(0.3)) await db.insert(notionMirrors).values({ id: r.id(), orderId: id, notionPageId: r.chance(0.6) ? `demo-page-${i}` : null, status: "synced", createdAt: AT(i) });
    if (r.chance(0.3)) await db.insert(importBatchItems).values({ id: r.id(), batchId, sourceKey: `k${i}`, plannedAction: "create", status: "committed", targetOrderId: id });
  }
  // 几张单各记过同一笔费用
  const again = rng(seed + 5_000_000);
  if (again.chance(0.6)) for (const pid of packageIds) for (let k = again.pick([0, 1, 1, 1, 2]); k > 0; k--) {
    await db.insert(costEntries).values({ id: again.id(), kind: "forwarding_fee", scopeType: "package", scopeId: pid, amount: "30", currency: "CNY", paidAt: AT(45), createdAt: AT(45) });
    say(`  包裹 ${pid.slice(0, 4)} 记过转运费 30`);
  }
  // 来信记录、核实项：提到一张或几张单、包裹、商品
  const mails: Row[] = [];
  if (r.chance(0.6)) mails.push({ action: "order_created", orderId: r.pick(ids), ...(packageIds.length ? { packageId: r.pick(packageIds) } : {}) });
  if (r.chance(0.5)) mails.push({ action: "linked", linkedOrderIds: r.shuffle(ids).slice(0, 2) });
  if (r.chance(0.3)) mails.push({ arrivalOrderId: r.pick(ids) });
  if (mails.length) await db.insert(sourceRecords).values(mails.map((processResult, i) => ({ id: r.id(), source: "qq_mail", externalId: `m${i}`, receivedAt: AT(5), rawText: `运单号: ${TRACKS[i % TRACKS.length]}`, dedupeKey: `m${i}`, processResult })));
  if (r.chance(0.5)) await db.insert(reviewItems).values({ id: r.id(), reason: "ambiguous_duplicates", candidates: r.shuffle(ids).map((id) => ({ id, orderNo: NO })), createdAt: AT(6) } as never);
  if (r.chance(0.3)) await db.insert(reviewItems).values({ id: r.id(), reason: "missing_keys", status: "resolved", resolution: { action: "link_existing", targetOrderId: r.pick(ids) }, createdAt: AT(6) } as never);

  for (const id of ids) await refreshOrderStatus(db, id);
  await ensureStock(db);
  // 后来的信、核对把标价写在两行里的一行；写在哪行，件都不能换行
  for (const l of repeated(await rowsOf<Row>("select * from order_items order by id"))) {
    if (!twice.chance(0.4)) continue;
    const it = twice.pick(l);
    await db.execute(sql`update order_items set unit_price = ${money(twice)} where id = ${String(it.id)}`);
    say(`  两行 ${l.map((x) => String(x.id).slice(0, 4)).join("、")}，标价写在 ${String(it.id).slice(0, 4)}`);
  }
  await ensureStock(db);

  // 库存动作都走接口，和真用时一样
  const post = async (path: string, body: object) => {
    const res = await call(db, "POST", path, body);
    if (res.status !== 200) throw new Error(`造数据失败 ${path} ${res.text}`);
    return res.json;
  };
  const owner = new Map((await rowsOf<{ id: string; order_id: string }>("select id, order_id from order_items")).map((x) => [x.id, x.order_id]));
  const units = (await db.select().from(stockUnits)).sort((a, b) => (a.orderItemId + String(a.seq).padStart(3, "0") < b.orderItemId + String(b.seq).padStart(3, "0") ? -1 : 1));
  // 一半的轮次只动一两张单的件，不然几乎都放不下
  const active = new Set(r.some(ids, r.pick([0.4, 0.7, 1])));
  const p = r.pick([0.1, 0.25, 0.5]);
  const free = r.shuffle(units.filter((u) => active.has(owner.get(u.orderItemId)!))).filter(() => r.chance(p));
  const label = (u: (typeof units)[number]) => `单${ids.indexOf(owner.get(u.orderItemId)!)}第${u.seq}件`;
  while (free.length) {
    const u = free.pop()!;
    const what = r.pick(["list", "list", "sell", "sell", "combo", "ship", "return", "cancel", "write", "unwrite", "unlist", "check", "checked", "cost"]);
    const group = what === "combo" ? [u, ...free.splice(0, r.int(1, 2))] : [u];
    const unitIds = group.map((x) => x.id);
    say(`  ${what}: ${group.map(label).join("、")}`);
    if (r.chance(0.3) || what === "list" || what === "unlist") await post("/api/stock/list", { unitIds, price: "199", channelIds: [channelId] });
    if (what === "unlist") await post("/api/stock/unlist", { unitIds });
    if (what === "write" || what === "unwrite") await post("/api/stock/write-off", { unitIds, reason: "自用", note: "DEMO" });
    if (what === "unwrite") await post("/api/stock/restore", { unitIds });
    if (what === "check" || what === "checked") await post("/api/stock/check", { unitIds, state: what === "check" ? "need" : "done" });
    if (what === "cost") await post(`/api/stock/units/${u.id}/costs`, { kind: "other", amount: String(r.int(1, 30)), currency: "CNY", paidAt: "2026-12-03" });
    if (["sell", "combo", "ship", "return", "cancel"].includes(what)) {
      const { sale } = await post("/api/sales", { unitIds, channelId, price: "300" });
      if (what === "ship" || what === "return") await post(`/api/sales/${sale.id}/ship`, { shippingFee: "12" });
      if (what === "return") await post(`/api/sales/${sale.id}/return`, { needsCheck: r.chance(0.5) });
      if (what === "cancel") await post(`/api/sales/${sale.id}/cancel`, {});
    }
  }
  // 卖过以后订单数量又改少了：多出来的件（surplus）
  if (units.length && r.chance(0.12)) {
    const it = r.pick(itemIds);
    await db.execute(sql`update order_items set quantity = greatest(1, quantity - 3) where id = ${it} and not exists (select 1 from order_item_allocations a where a.order_item_id = ${it})`);
    for (const id of ids) await refreshOrderStatus(db, id);
    say(`  商品 ${it.slice(0, 4)} 数量改少 3 件`);
  }
  await ensureStock(db);
  // 到手是前些天的事；合并、恢复要是把它重新记成现在，看得出来
  await db.execute(sql`update stock_units set received_at = ${AT(60).toISOString()} where received_at is not null`);
  return { ids, packageIds, log };
}

// —— 检查 ——
/** 同一张单里同名的几行（造的时候都是记重复了的） */
function repeated(items: Row[]): Row[][] {
  const by = new Map<string, Row[]>();
  for (const i of items) if (!i.cancelled) by.set(`${i.order_id}|${i.name}`, [...(by.get(`${i.order_id}|${i.name}`) ?? []), i]);
  return [...by.values()].filter((l) => l.length > 1);
}
/** 同名几行里，分到了不同包裹、装进去的比最多的那行还多的：是分开买的，各算各的。包裹删掉、并掉时记过是不是的，照记的 */
function sentApart(d: Dump, rows: Row[]): Row[] {
  const mark = (i: Row) => (i.raw as { apart?: boolean } | null)?.apart;
  const boxes = rows.map((i) => (mark(i) === false ? [] : list(d, "order_item_allocations").filter((a) => a.order_item_id === i.id)));
  if (rows.filter(mark).length > 1) return rows.filter((i, n) => mark(i) || boxes[n]!.length);
  const sent = boxes.filter((b) => b.length);
  const packed = sent.flat().reduce((n, a) => n + Number(a.quantity), 0);
  const split = sent.some((a, i) => sent.slice(i + 1).some((b) => !b.some((y) => a.some((x) => x.package_id === y.package_id))));
  return split && packed > Math.max(...rows.map((i) => Number(i.quantity))) ? rows.filter((_, i) => boxes[i]!.length) : [];
}
const track = (v: unknown) => String(v ?? "").toUpperCase().replace(/[^A-Z0-9]/g, "");
const feeKey = (c: Row) => [c.kind, Number(c.amount), c.currency, c.paid_at].join("/");
const ownersOf = (d: Dump, packageId: string) => list(d, "order_packages").filter((l) => l.package_id === packageId).map((l) => String(l.order_id));
const ACTED = (d: Dump) => {
  const sold = new Set(list(d, "sale_lines").map((l) => l.stock_unit_id));
  const moved = new Set(list(d, "stock_moves").filter((m) => m.actor !== "system").map((m) => m.stock_unit_id));
  const costed = new Set(list(d, "cost_entries").filter((c) => c.scope_type === "unit").map((c) => c.scope_id));
  return new Set(list(d, "stock_units").filter((u) => u.sale_state !== "unlisted" || u.listing_id || u.needs_check || u.checked_at || sold.has(u.id) || moved.has(u.id) || costed.has(u.id)).map((u) => String(u.id)));
};

/** 合并成功后要成立的 */
function checkMerged(before: Dump, after: Dump, keepId: string, ids: string[], apart: string[], add: (sig: string, detail?: unknown) => void) {
  const audit = list(after, "audit_logs").find((a) => a.action === "order.merge")!.diff as { itemsFrom: string; packages: Record<string, string>; leftPackages: string[] };
  // 已取消的包裹：整个存在最近删除里，不留在保留的单上
  const left = new Set(audit.leftPackages);
  const trashed = (key: string) => list(after, "deleted_shipments").flatMap((t) => ((t.payload as Record<string, Row[]>)[key] ?? []));
  const inTrash = (key: string, col: string, v: unknown) => trashed(key).some((x) => x[col] === v);
  const base = audit.itemsFrom;
  const joined = audit.packages;
  const missing = (t: string, col = "id") => list(before, t).filter((x) => !after.get(t)!.has(String(x[col])));

  // 1a 卖出、件、动过的记录
  for (const t of ["sales", "sale_lines"]) for (const d of diffOf(before, after).filter((x) => x.t === t)) add(`合并后 ${t} 变了：${d.col}`, d);
  for (const id of ACTED(before)) {
    const [was, now] = [before.get("stock_units")!.get(id)!, after.get("stock_units")!.get(id)];
    if (!now) add("动过的件没了", was);
    else for (const c of ["sale_state", "listing_id", "listed_at", "sold_at", "needs_check", "checked_at"]) if (!same(was[c], now[c])) add(`动过的件 ${c} 变了`, { id, from: was[c], to: now[c] });
  }
  for (const m of missing("stock_moves")) if (m.actor !== "system") add("人做的库存记录没了", m);
  for (const u of list(after, "stock_units")) if (u.surplus && !before.get("stock_units")!.get(String(u.id))?.surplus) add("合并后冒出多出来的件", u);
  const cancelled = (d: Dump, id: string) => /已取消/.test(String(d.get("orders")!.get(id)?.status));
  if (!cancelled(before, base) && cancelled(after, keepId)) add("没取消的单，合完变成已取消", { 原来: before.get("orders")!.get(keepId)!.status, 件: [list(before, "stock_units").length, list(after, "stock_units").length] });
  // 1b 费用：几张单在同一个包裹上各记过的同一笔，只算一笔（照记得最多的那张），没算的存在最近删除里
  const spots = new Map<string, Row[]>();
  for (const c of list(before, "cost_entries")) {
    const now = after.get("cost_entries")!.get(String(c.id));
    if (c.scope_type === "package" && !left.has(String(c.scope_id))) {
      const spot = `${joined[String(c.scope_id)] ?? c.scope_id}|${feeKey(c)}`;
      spots.set(spot, [...(spots.get(spot) ?? []), c]);
      if (!now && !inTrash("costEntries", "id", c.id)) add("没算的费用没存", c);
    } else if (!now) add("费用没了", c);
    if (now && !same([c.amount, c.currency, c.kind, c.scope_type], [now.amount, now.currency, now.kind, now.scope_type])) add("费用变了", { c, now });
  }
  for (const [spot, rows] of spots) {
    const by = rows.map((c) => ownersOf(before, String(c.scope_id)));
    const most = Math.max(...by.flat().map((o) => by.filter((l) => l.includes(o)).length));
    const now = rows.filter((c) => after.get("cost_entries")!.get(String(c.id))?.scope_id === spot.split("|")[0]).length;
    if (now !== most) add("同一笔费用算的笔数不对", { 应有: most, 现在: now, rows });
  }
  for (const c of list(after, "cost_entries")) if (!before.get("cost_entries")!.has(String(c.id))) add("多出一笔费用", c);
  // 1c 图片、待办、轨迹
  for (const t of ["media_images", "tasks", "task_links", "consolidation_packages", "consolidations", "source_records", "review_items", "import_batch_items", "listings"]) if (after.get(t)!.size !== before.get(t)!.size) add(`${t} 条数变了`, [before.get(t)!.size, after.get(t)!.size]);
  const mains = new Map<string, number>();
  for (const m of list(after, "media_images")) if (m.is_main && m.kind === "product") mains.set(`${m.order_id}|${m.order_item_id}`, (mains.get(`${m.order_id}|${m.order_item_id}`) ?? 0) + 1);
  if ([...mains.values()].some((n) => n > 1)) add("一处有几张主图");
  const place = (e: Row) => `${e.object_type}|${e.object_type === "order" ? keepId : (joined[String(e.object_id)] ?? e.object_id)}|${e.fingerprint}`;
  const prints = new Set(list(after, "events").map((e) => `${e.object_type}|${e.object_id}|${e.fingerprint}`));
  for (const e of missing("events")) if (left.has(String(e.object_id)) ? !inTrash("events", "id", e.id) : !e.fingerprint || !prints.has(place(e))) add("不重复的轨迹没了", e);
  // 1d 指着没了的东西
  const dead = [...ids.filter((i) => i !== keepId), ...["packages", "order_items", "package_legs", "stock_units"].flatMap((t) => missing(t).map((x) => String(x.id)))];
  for (const t of tables) {
    if (["audit_logs", "order_list_changes", "deleted_shipments"].includes(t)) continue;
    const text = JSON.stringify(list(after, t));
    for (const id of dead) if (text.includes(id)) add(`${t} 还指着没了的东西`, id);
  }
  // 1e 件数和为准的那张一样
  const goods = (d: Dump, orderId: string) => list(d, "order_items").filter((i) => i.order_id === orderId).map((i) => `${i.id}×${i.quantity}${i.cancelled ? "取消" : ""}`).sort();
  if (!same(goods(before, base), goods(after, keepId))) add("商品、件数和为准的那张不一样", [goods(before, base), goods(after, keepId)]);
  // 1f 包裹：没并掉的都还在并挂在保留的单上；并掉的单号、段还找得到
  const linked = new Set(list(after, "order_packages").filter((l) => l.order_id === keepId).map((l) => l.package_id));
  const legsNow = new Set(list(after, "package_legs").map((l) => track(l.tracking_no)));
  const linkedApart = new Set(list(after, "order_packages").filter((l) => apart.includes(String(l.order_id))).map((l) => l.package_id));
  for (const p of list(before, "packages")) {
    if (left.has(String(p.id))) {
      if (p.stage !== "cancelled" || !inTrash("packages", "id", p.id)) add("留在最近删除的包裹不对", p);
      continue;
    }
    const stay = joined[String(p.id)] ?? String(p.id);
    // 已取消、还挂着分开留着的单的：留在那张单上就行
    if (!linked.has(stay) && !linkedApart.has(stay)) add("包裹没挂在保留的单上", p);
    const now = after.get("packages")!.get(stay)!;
    if (p.tracking_no && track(now?.tracking_no) !== track(p.tracking_no)) add("包裹单号变了", { p, now });
    if (p.stage === "delivered" && now?.stage !== "delivered") add("签收状态没了", { p, now });
  }
  for (const l of list(before, "package_legs")) if (left.has(String(l.package_id)) ? !inTrash("packageLegs", "id", l.id) : l.tracking_no && !legsNow.has(track(l.tracking_no)) && track(after.get("packages")!.get(joined[String(l.package_id)] ?? String(l.package_id))?.tracking_no) !== track(l.tracking_no)) add("并掉的包裹有一段运输找不到了", l);
  for (const t of ["package_inbound", "package_forwarding"]) for (const x of list(before, t)) if (left.has(String(x.package_id)) ? !inTrash(t === "package_inbound" ? "packageInbound" : "packageForwarding", "packageId", x.package_id) : !after.get(t)!.has(joined[String(x.package_id)] ?? String(x.package_id))) add(`${t} 没跟着包裹走`, x);
  // 1g 分配不超过件数，包裹在这一单上
  for (const i of list(after, "order_items").filter((x) => x.order_id === keepId)) {
    const a = list(after, "order_item_allocations").filter((x) => x.order_item_id === i.id);
    if (a.reduce((s, x) => s + Number(x.quantity), 0) > Number(i.quantity)) add("分配的件数比商品多", { i, a });
    if (a.some((x) => !linked.has(x.package_id))) add("分配到不在这一单的包裹", a);
  }
  // 1h 标签、分类、锁
  const tagsOf = (d: Dump, of: string[]) => [...new Set(list(d, "order_tags").filter((x) => of.includes(String(x.order_id))).map((x) => String(x.tag_id)))].sort();
  if (!same(tagsOf(before, ids), tagsOf(after, [keepId]))) add("标签少了");
  if (list(before, "order_categories").some((c) => c.category_id) && !list(after, "order_categories").some((c) => c.category_id) && !list(before, "order_categories").some((c) => c.order_id === keepId && c.source === "manual")) add("分类没了");
  const [k0, k1] = [before.get("orders")!.get(keepId)!, after.get("orders")!.get(keepId)!];
  for (const c of ["amount", "currency", "ordered_at", "expected_delivery_date"]) if (k0[c] != null && !same(k0[c], k1[c]) && !(c === "currency" && k0.amount == null)) add(`保留的单 ${c} 被改了`, [k0[c], k1[c]]);
  // 1i 分开留着的单：订单、商品、包裹关联、分配、标签都没动
  const own = (d: Dump, t: string, col = "order_id") => list(d, t).filter((x) => apart.includes(String(x[col]))).sort((x, y) => (JSON.stringify([x.id, x]) < JSON.stringify([y.id, y]) ? -1 : 1));
  const apartItems = new Set(own(before, "order_items").map((i) => i.id));
  for (const t of ["order_items", "order_packages", "order_tags", "order_categories", "media_images"]) if (!same(own(before, t), own(after, t))) add(`分开留着的单 ${t} 变了`, [own(before, t), own(after, t)]);
  const alloc = (d: Dump) => list(d, "order_item_allocations").filter((x) => apartItems.has(x.order_item_id));
  if (!same(alloc(before), alloc(after))) add("分开留着的单分配变了");
  const pages = (d: Dump) => own(d, "notion_mirrors").filter((x) => x.notion_page_id).map((x) => [x.order_id, x.notion_page_id]);
  if (!same(pages(before), pages(after))) add("分开留着的单 Notion 页变了");
  const facts = (d: Dump) => own(d, "orders", "id").map(({ updated_at: _u, row_version: _v, status: _s, ...o }) => o);
  const [x, y] = [facts(before), facts(after)] as Row[][];
  for (const [i, o] of x!.entries()) for (const c of Object.keys(o)) if (!same(o[c], y![i]?.[c])) add(`分开留着的单 ${c} 变了`, [o[c], y![i]?.[c]]);
  for (const f of Object.keys(k0.field_locks as Row)) if (!(k1.field_locks as Row)[f]) add("锁没了", f);
}

/** 库存和订单对得上：不多不少 */
async function checkStock(d: Dump, orderIds: string[], add: (sig: string, detail?: unknown) => void, when: string) {
  const twins = new Map(repeated(list(d, "order_items")).flatMap((l) => l.map((i) => [i.id, l] as const)));
  const at = (i: Row) => list(d, "stock_units").filter((u) => u.order_item_id === i.id && !u.surplus).length;
  for (const i of list(d, "order_items")) {
    if (!orderIds.includes(String(i.order_id))) continue;
    // 记重复了的几行只算一份，按多的那行，件都在一行下面
    const all = twins.get(i.id) ?? [i];
    const cancelled = i.cancelled || /已取消/.test(String(d.get("orders")!.get(String(i.order_id))!.status));
    const sent = sentApart(d, all);
    const most = (l: Row[]) => Math.max(0, ...l.map((x) => Number(x.quantity)));
    // 分开买的：各有各的件，没分配的那几行并在编号最小的那行里
    const first = [...sent].sort((a, b) => (String(a.id) < String(b.id) ? -1 : 1))[0];
    const want = cancelled ? 0 : first ? sent.reduce((n, x) => n + (x === first ? most([x, ...all.filter((y) => !sent.includes(y))]) : Number(x.quantity)), 0) : most(all);
    if (all.reduce((n, x) => n + at(x), 0) !== want || all.filter((x) => at(x)).length > (cancelled ? 0 : sent.length || 1)) add(`${when}：件数不对`, { 商品: all, 件: all.map(at), 应有: want });
  }
  if (await reconcileStock(db)) add(`${when}：对完账再对还有变化`);
}

/** 恢复以后允许不一样的：时间、版本号、流水、Notion 排队、AI 解释的缓存。 */
const FREE_COLS = new Set(["updated_at", "row_version"]);
const FREE_TABLES = new Set(["audit_logs", "order_list_changes", "ai_explanations", "stock_settings"]);
const MIRROR_KEEP = new Set(["order_id", "notion_page_id", "notion_url"]);
/** 对账算出来的列：同一件商品里哪一件算在哪个包裹是随便排的，按整件商品合起来比。 */
const COMPUTED = ["package_id", "place", "item_cost_cny", "fees_cny", "cost_cny", "cost_approx", "fees_by_count"];
function checkRestored(before: Dump, after: Dump, add: (sig: string, detail?: unknown) => void) {
  const acted = ACTED(before);
  for (const item of list(before, "order_items")) {
    const [x, y] = [before, after].map((d) => list(d, "stock_units").filter((u) => u.order_item_id === item.id));
    const show = { 原来: x, 现在: y };
    const count = (l: Row[], cols: string[]) => l.map((u) => cols.map((c) => String(u[c])).join("|")).sort();
    if (!same(count(x!, ["surplus", "sale_state"]), count(y!, ["surplus", "sale_state"]))) add("恢复后：一件商品的件数、状态变了", show);
    const live = (l: Row[]) => l.filter((u) => !u.surplus);
    if (!same(count(live(x!), ["package_id", "place"]), count(live(y!), ["package_id", "place"]))) add("恢复后：件所在的包裹、位置变了", show);
    const sum = (l: Row[], c: string) => Math.round(l.reduce((n, u) => n + Number(u[c] ?? 0), 0) * 100);
    // 摊费用的零头每件差一分，跟着件走
    for (const c of ["item_cost_cny", "fees_cny"]) if (Math.abs(sum(live(x!), c) - sum(live(y!), c)) > Math.max(5, live(x!).length)) add(`恢复后：件的 ${c} 合计变了`, { 前: sum(live(x!), c), 后: sum(live(y!), c), 件: live(x!).length });
    for (const u of x!.filter((v) => v.surplus)) for (const c of COMPUTED) if (!same(u[c], after.get("stock_units")!.get(String(u.id))?.[c])) add(`恢复后：多出来的件 ${c} 变了`, [u, after.get("stock_units")!.get(String(u.id))]);
  }
  for (const d of diffOf(before, after)) {
    if (FREE_TABLES.has(d.t) || FREE_COLS.has(d.col)) continue;
    const row = (d.from ?? d.to) as Row;
    // 没动过的件是重新生成的，编号会换；算出来的列上面比过了
    if (d.t === "stock_units" && (!acted.has(d.key) || COMPUTED.includes(d.col))) continue;
    // 没动过的件重新生成，系统记的「物流更新」跟着重来；动过的件多一条「成本变动」是照实记的
    if (d.t === "stock_moves" && (d.col === "多了" || d.col === "少了") && row.actor === "system" && (d.col === "多了" || !acted.has(String(row.stock_unit_id)))) continue;
    if (d.t === "notion_mirrors") {
      if ((d.col === "多了" || d.col === "少了") && !row.notion_page_id) continue;
      if (d.col !== "少了" && d.col !== "多了" && !MIRROR_KEEP.has(d.col)) continue;
    }
    // 「自动分类没分出来」的空行：和没有这一行一个意思
    if (d.t === "order_categories" && row.category_id == null && row.source === "auto") continue;
    add(`恢复后：${d.t}.${d.col}`, d);
  }
}

/** 合掉的里永久删了 gone，再把别的都恢复：gone 带来的归保留的单，别的单和原来一样 */
function checkAfterPurge(before: Dump, merged: Dump, after: Dump, keepId: string, gone: string, backIds: string[], apart: string[], base: string | null, told: string, add: (sig: string, detail?: unknown) => void) {
  for (const t of ["sales", "sale_lines"]) for (const d of diffOf(before, after).filter((x) => x.t === t)) add(`清掉一张后 ${t} 变了：${d.col}`, d);
  // 清掉的那张的件，保留的单没有空位子：上过架、卖过的一件不少；只记过钱的，钱算在别的件上（下面看）；标过验货的，记号留不下要说一声
  const sold = new Set(list(before, "sale_lines").map((l) => String(l.stock_unit_id)));
  for (const id of ACTED(before)) {
    if (after.get("stock_units")!.has(id)) continue;
    const u = before.get("stock_units")!.get(id)!;
    const traded = u.sale_state !== "unlisted" || u.listing_id || sold.has(id);
    if (traded || ((u.needs_check || u.checked_at) && !told.includes("这个记号没留下"))) add("清掉一张后：动过的件没了", u);
  }
  for (const t of ["tasks", "media_images"]) if (after.get(t)!.size !== before.get(t)!.size) add(`清掉一张后 ${t} 条数变了`, [before.get(t)!.size, after.get(t)!.size]);
  // 费用：恢复的那张和原来一样；归了保留的单的，和别的单记过的同一笔，只算一笔
  const onKeep = list(after, "cost_entries").filter((c) => c.scope_type === "package" && ownersOf(after, String(c.scope_id)).includes(keepId));
  for (const c of list(before, "cost_entries")) {
    const now = after.get("cost_entries")!.get(String(c.id));
    if (now) continue;
    const by = c.scope_type === "package" ? ownersOf(before, String(c.scope_id)) : [];
    if (!by.length || by.some((o) => o !== keepId && o !== gone)) add("清掉一张后：别的单的费用没了", c);
    else if (!list(after, "cost_entries").some((x) => x.scope_type === "package" && feeKey(x) === feeKey(c))) add("清掉一张后：费用没了", c);
  }
  for (const c of list(after, "cost_entries")) if (!before.get("cost_entries")!.has(String(c.id))) add("清掉一张后：多出一笔费用", c);
  for (const t of tables) if (!["audit_logs", "order_list_changes"].includes(t) && JSON.stringify(list(after, t)).includes(gone)) add(`清掉一张后 ${t} 还指着它`);
  const boxesOf = (d: Dump, id: string) => list(d, "order_packages").filter((l) => l.order_id === id).map((l) => d.get("packages")!.get(String(l.package_id))!);
  const linked = new Set(list(after, "order_packages").map((l) => l.package_id));
  for (const p of list(after, "packages")) if (!linked.has(p.id)) add("清掉一张后：包裹没有主人", p);
  for (const c of list(after, "cost_entries")) if (c.scope_type === "package" && !linked.has(c.scope_id)) add("清掉一张后：费用没地方看", c);
  const nos = (ps: Row[]) => ps.map((p) => track(p.tracking_no)).filter(Boolean).sort();
  // 保留的单和为准的那张都已取消，已取消的包裹才会带过来
  const dead = base != null && [keepId, base].every((id) => /已取消/.test(String(before.get("orders")!.get(id)!.status)));
  const now = nos(boxesOf(after, keepId));
  // 和分开留着的单同单号的，合并时就归了那张
  const theirs = apart.flatMap((id) => nos(boxesOf(before, id)));
  // 包裹和分开留着的单共用、同单号的，费用也归那张
  const away = (id: string) => ownersOf(before, id).some((o) => apart.includes(o)) || theirs.includes(track(before.get("packages")!.get(id)!.tracking_no));
  for (const o of [keepId, gone]) for (const key of new Set(list(before, "cost_entries").map(feeKey))) {
    const had = list(before, "cost_entries").filter((c) => c.scope_type === "package" && feeKey(c) === key && ownersOf(before, String(c.scope_id)).includes(o) && !away(String(c.scope_id)));
    const has = onKeep.filter((c) => feeKey(c) === key);
    if (has.length < had.length) add("清掉一张后：保留的单少了费用", { 应有: had, 现在: has });
  }
  for (const p of [...boxesOf(before, keepId), ...boxesOf(before, gone)]) if (p.tracking_no && (p.stage !== "cancelled" || dead) && !theirs.includes(track(p.tracking_no)) && !now.includes(track(p.tracking_no))) add("清掉一张后：保留的单少了包裹", { p, now });
  // 各自在箱里的，合并时就两个都留着；保留的单原来就有两个的也算
  const twice = (l: string[]) => l.filter((x, i) => l.indexOf(x) !== i);
  // 保留的单自己已取消的包裹，和分开留着的单共用：没并掉，只是合并时摘下来，恢复后挂回去
  const hungBack = boxesOf(before, keepId).filter((p) => p.stage === "cancelled" && apart.some((id) => boxesOf(before, id).includes(p)));
  const were = [...[merged, before].flatMap((d) => twice(nos(boxesOf(d, keepId)))), ...nos(hungBack)];
  if (twice(now).some((x) => !were.includes(x))) add("清掉一张后：保留的单有两个同单号的包裹", now);
  const goods = (d: Dump, id: string) => list(d, "order_items").filter((i) => i.order_id === id).map((i) => `${i.id}×${i.quantity}${i.cancelled}`).sort();
  if (base && !same(goods(after, keepId), goods(before, backIds.includes(base) ? keepId : base))) add("清掉一张后：保留的单商品不对", [goods(after, keepId), goods(before, keepId)]);
  const tagsOf = (d: Dump, id: string) => list(d, "order_tags").filter((x) => x.order_id === id).map((x) => String(x.tag_id)).sort();
  for (const t of [...tagsOf(before, keepId), ...tagsOf(before, gone)]) if (!tagsOf(after, keepId).includes(t)) add("清掉一张后：保留的单少了标签");
  const prints = (d: Dump, id: string) => new Set(list(d, "events").filter((e) => e.object_id === id && e.fingerprint).map((e) => e.fingerprint));
  for (const f of [...prints(before, keepId), ...prints(before, gone)]) if (!prints(after, keepId).has(f)) add("清掉一张后：保留的单少了轨迹", f);
  for (const id of backIds) {
    if (!same(goods(after, id), goods(before, id))) add("清掉一张后：恢复的那张商品不对", [goods(before, id), goods(after, id)]);
    // 它自己就有两个同单号的、其中一个和保留的或清掉的那张共用：合并时并成了一个，清掉后就这样定下来
    const own = boxesOf(before, id);
    const joinedUp = own.filter((p) => p.tracking_no && [keepId, gone].some((x) => boxesOf(before, x).includes(p)) && own.some((q) => q !== p && track(q.tracking_no) === track(p.tracking_no)));
    if (![own, own.filter((p) => !joinedUp.includes(p))].some((l) => same(nos(boxesOf(after, id)), nos(l)))) add("清掉一张后：恢复的那张包裹不对", [nos(own), nos(boxesOf(after, id))]);
    if (!same(tagsOf(after, id), tagsOf(before, id))) add("清掉一张后：恢复的那张标签不对");
    const [x, y] = [before.get("orders")!.get(id)!, after.get("orders")!.get(id)!];
    for (const c of Object.keys(x)) if (!["updated_at", "row_version", "status", "merge_key"].includes(c) && !same(x[c], y[c])) add(`清掉一张后：恢复的那张 ${c} 变了`, [x[c], y[c]]);
  }
}

/** 一张单的钱：实付、记在它的件上的（退款、另外记的）、它的包裹上的、件的成本 */
function moneyOf(d: Dump, id: string) {
  const o = d.get("orders")!.get(id)!;
  const units = list(d, "stock_units").filter((u) => d.get("order_items")!.get(String(u.order_item_id))?.order_id === id);
  const boxes = list(d, "order_packages").filter((l) => l.order_id === id).map((l) => l.package_id);
  const booked = (type: string, on: unknown[]) => list(d, "cost_entries").filter((c) => c.scope_type === type && on.includes(c.scope_id)).map((c) => `${c.id} ${c.kind} ${Number(c.amount)} ${c.currency}`).sort();
  return {
    实付: `${o.amount == null ? "没填" : Number(o.amount)} ${o.currency}`, 退款和另外记的: booked("unit", units.map((u) => u.id)), 包裹费用: booked("package", boxes),
    // 和别的单共用包裹的，那一张还合着时分到的运费不一样
    成本: boxes.some((b) => ownersOf(d, String(b)).length > 1) ? null : Number(units.filter((u) => !u.surplus).reduce((n, u) => n + Number(u.cost_cny ?? 0), 0).toFixed(2)),
  };
}
/**
 * 每恢复一张以后的钱：看板上的几张，除了还有单合在里面的那张，都和合并前一样；记在件上的跟着自己那张单；一笔都没少。
 * 还合着的单的包裹，合并时认成了和这一张的是同一个的（同一个单号、还没填单号的）：那个包裹的费用在这一张上也看得到，它拆开了才拿走。
 */
function checkMoney(before: Dump, was: Dump, now: Dump, add: (sig: string, detail?: unknown) => void) {
  const into = new Map(mergedAway(now).map((t) => [t.orderId, t.into]));
  const at = (id: string): string => (now.get("orders")!.has(id) || !into.has(id) ? id : at(into.get(id)!));
  for (const c of list(was, "cost_entries")) if (!now.get("cost_entries")!.has(String(c.id))) add("拆出一张后：少了一笔费用", c);
  const holds = new Set([...into.keys()].map(at));
  const joined = new Map(list(now, "deleted_shipments").flatMap((t) => ((t.payload as { merged?: { swap: [string, string | null][] }[] }).merged ?? []).flatMap((m) => m.swap)));
  const place = (box: string): string => (joined.get(box) ? place(joined.get(box)!) : box);
  for (const id of before.get("orders")!.keys()) {
    if (!now.get("orders")!.has(id) || holds.has(id)) continue;
    const [x, y] = [moneyOf(before, id), moneyOf(now, id)];
    const mine = list(now, "order_packages").filter((l) => l.order_id === id).map((l) => String(l.package_id));
    const guests = y.包裹费用.filter((f) => !x.包裹费用.includes(f) && mine.includes(place(String(before.get("cost_entries")!.get(f.split(" ")[0]!)?.scope_id))));
    y.包裹费用 = y.包裹费用.filter((f) => !guests.includes(f));
    for (const k of Object.keys(x) as (keyof typeof x)[]) if (!same(x[k], y[k]) && (k !== "成本" || (x[k] != null && y[k] != null && !guests.length))) add(`拆出一张后：${k}和合并前不一样`, { 单: id, 原来: x[k], 现在: y[k] });
  }
  const orderOf = (d: Dump, c: Row | undefined) => d.get("order_items")!.get(String(d.get("stock_units")!.get(String(c?.scope_id))?.order_item_id))?.order_id as string | undefined;
  for (const c of list(before, "cost_entries")) {
    const own = c.scope_type === "unit" ? orderOf(before, c) : undefined;
    if (own && orderOf(now, now.get("cost_entries")!.get(String(c.id))) !== at(own)) add("拆出一张后：记在件上的钱在别的单上", { c, 应在: at(own) });
  }
}

type Round = { seed: number; merged: boolean; switched: boolean; apart: boolean; purged?: boolean; findings: Finding[]; log: string[] };
async function round(seed: number): Promise<Round> {
  const r = rng(seed);
  await client.exec(clear);
  const findings: Finding[] = [];
  const add = (sig: string, detail?: unknown) => {
    if (!findings.some((f) => f.sig === sig)) findings.push({ sig, detail: JSON.stringify(detail ?? null).slice(0, 600) });
  };
  const { ids, log } = await build(r, seed);
  await deletedBefore(seed, log);
  const order = r.shuffle(ids);
  const keepId = order[0]!;
  // 三张以上时，一半的轮次有几张分开留着
  const apart = order.length > 2 && r.chance(0.5) ? order.splice(r.int(2, order.length - 1)) : [];
  const body = { keepId, dropIds: order.slice(1), itemsFrom: r.chance(0.5) ? keepId : r.pick(order), ...(apart.length ? { separateIds: apart } : {}) };
  log.push(`留 单${ids.indexOf(keepId)}，件数以 单${ids.indexOf(body.itemsFrom)} 为准，合掉 ${body.dropIds.map((d) => `单${ids.indexOf(d)}`).join("、")}${apart.length ? `，分开留 ${apart.map((d) => `单${ids.indexOf(d)}`).join("、")}` : ""}`);
  const before = await dump();
  const res = await call(db, "POST", "/api/orders/merge", body);
  const after = await dump();
  if (res.status !== 200) {
    log.push(`没合：${res.text.slice(0, 200)}`);
    if (res.status !== 409 || !/没有合并/.test(res.text)) add(`合并出错 ${res.status}`, res.text);
    for (const d of diffOf(before, after)) add(`没合并却改了 ${d.t}.${d.col}`, d);
    return { seed, merged: false, switched: false, apart: false, findings, log };
  }
  checkMerged(before, after, keepId, order, apart, add);
  await checkStock(after, [keepId, ...apart], add, "合并后");
  if (apart.length && JSON.stringify((await call(db, "GET", "/api/orders/duplicates")).json.groups) !== "[]") add("分开留着的又列出来了");

  const again = await call(db, "POST", "/api/orders/merge", body);
  if (again.status !== 200 || !again.json.already) add("第二次请求没认出来", again.text);
  for (const d of diffOf(after, await dump())) add(`第二次请求改了 ${d.t}.${d.col}`, d);

  const trash = mergedAway(await dump());
  const side = rng(seed + 1_000_000);
  if (trash.length > 1 && side.chance(0.35)) {
    const [gone, ...rest] = side.shuffle(trash) as [(typeof trash)[number], ...typeof trash];
    const expired = side.chance(0.5);
    const was = await dump();
    log.push(`${expired ? "到期清掉" : "永久删除"} 单${ids.indexOf(gone.orderId)}，再恢复 ${rest.map((t) => `单${ids.indexOf(t.orderId)}`).join("、")}`);
    if (expired) {
      await db.execute(sql`update deleted_shipments set purge_at = ${AT(1).toISOString()} where id = ${gone.id}`);
      await purgeExpiredTrash(db, AT(2));
    } else await call(db, "POST", "/api/trash/purge", { ids: [gone.id] });
    for (const d of diffOf(was, await dump())) if (!["deleted_shipments", "audit_logs"].includes(d.t)) add(`永久删除改了 ${d.t}.${d.col}`, d);
    let told = "";
    for (const t of rest) {
      const x = await call(db, "POST", "/api/trash/restore", { ids: [t.id] });
      told += x.text;
      if (x.status !== 200 || x.json.failed.length) {
        add("清掉一张后恢复失败", x.text);
        return { seed, merged: true, switched: false, apart: apart.length > 0, purged: true, findings, log };
      }
    }
    await ensureStock(db);
    const now = await dump();
    const base = (list(after, "audit_logs").find((a) => a.action === "order.merge")!.diff as { itemsFrom: string }).itemsFrom;
    checkAfterPurge(before, after, now, keepId, gone.orderId, rest.map((t) => t.orderId), apart, base, told, add);
    await checkStock(now, [keepId, ...apart, ...rest.map((t) => t.orderId)], add, "清掉一张后");
    return { seed, merged: true, switched: false, apart: apart.length > 0, purged: true, findings, log };
  }
  const back = r.shuffle(trash);
  const oneByOne = r.chance(0.5);
  log.push(oneByOne ? `一张一张恢复：${back.map((t) => `单${ids.indexOf(t.orderId)}`).join("、")}` : "一次全部恢复");
  let restored = after;
  for (const batch of oneByOne ? back.map((t) => [t]) : [back]) {
    const x = await call(db, "POST", "/api/trash/restore", { ids: batch.map((t) => t.id) });
    if (x.status !== 200 || x.json.failed.length) add("恢复失败", x.text);
    await ensureStock(db);
    const now = await dump();
    checkMoney(before, restored, now, add);
    restored = now;
  }
  checkRestored(before, restored, add);
  await checkStock(restored, ids, add, "恢复后");
  return { seed, merged: true, switched: /改成以那张为准/.test(res.text), apart: apart.length > 0, findings, log };
}

/** 另一张单和其中一张共用包裹，早先已经删掉、在最近删除里：它记着的包裹编号，合并时跟着换，恢复后要换回来。 */
async function deletedBefore(seed: number, log: string[]) {
  const r = rng(seed + 2_000_000);
  if (!r.chance(0.35)) return;
  const [p] = r.shuffle([...new Set((await rowsOf<{ id: string }>("select package_id as id from order_packages order by 1")).map((x) => x.id))]);
  if (!p) return;
  const id = r.id();
  await db.insert(orders).values({ id, platform: "Amazon.co.jp", orderNo: "250-9300009-1000009", mergeKey: "Amazon.co.jp｜250-9300009-1000009", createdAt: AT(9) });
  await db.insert(orderItems).values({ id: r.id(), orderId: id, name: "DEMO 别的单", quantity: 2 });
  await db.insert(orderPackages).values({ orderId: id, packageId: p, createdAt: AT(9) });
  await ensureStock(db);
  const x = await call(db, "POST", "/api/shipments/delete", { items: [{ orderId: id, packageId: p }] });
  if (x.status !== 200 || x.json.deleted.length !== 1) throw new Error(`造数据失败 ${x.text}`);
  await ensureStock(db);
  log.push(`  别的单共用包裹 ${p.slice(0, 4)}，已经删掉`);
}
/** 最近删除里合掉的那几张 */
const mergedAway = (d: Dump) => list(d, "deleted_shipments").filter((t) => t.state === "merged").map((t) => ({ id: String(t.id), orderId: String(t.order_id), into: (t.payload as { merged: { keepId: string }[] }).merged[0]!.keepId }));

/** 都合成一张了：只有一个人填的金额时，分几次合也不能丢。 */
function checkPaid(before: Dump, after: Dump, keepId: string, add: (sig: string, detail?: unknown) => void) {
  const all = list(before, "orders").filter((o) => o.id === keepId || !after.get("orders")!.has(String(o.id)));
  if (all.some((o) => ["amount", "currency"].some((f) => f in (o.field_locks as Row)))) return;
  const byUser = new Set(list(before, "audit_logs").filter((a) => a.action === "order.create" && a.actor === "user").map((a) => a.object_id));
  const paid = all.filter((o) => o.amount != null);
  if (!paid.length || paid.some((o) => !byUser.has(o.id)) || new Set(paid.map((o) => `${Number(o.amount)}|${o.currency}`)).size > 1) return;
  const now = after.get("orders")!.get(keepId)!;
  if (Number(now.amount) !== Number(paid[0]!.amount)) add("分几次合，人填的金额丢了", [now.amount, paid[0]!.amount]);
}

/** 一张一张分几次合进同一张（像是隔几天又多出来一张），再清掉一张或都恢复。 */
async function severalMerges(seed: number): Promise<Round> {
  const r = rng(seed);
  await client.exec(clear);
  const findings: Finding[] = [];
  const add = (sig: string, detail?: unknown) => {
    if (!findings.some((f) => f.sig === sig)) findings.push({ sig, detail: JSON.stringify(detail ?? null).slice(0, 600) });
  };
  const { ids, log } = await build(r, seed);
  await deletedBefore(seed, log);
  const name = (id: string) => `单${ids.indexOf(id)}`;
  const [first, ...rows] = r.shuffle(ids) as [string, ...string[]];
  let keepId = first;
  const before = await dump();
  /** 合掉的 → 合它的时候还在看板上的别的几张 */
  const done = new Map<string, string[]>();
  const side = rng(seed + 3_000_000);
  const chained = side.chance(0.5);
  for (const next of rows) {
    // 一半的轮次，留下的那张自己又合进新来的
    const [keep, d] = chained && side.chance(0.6) ? [next, keepId] : [keepId, next];
    const itemsFrom = r.pick([keep, d]);
    const x = await call(db, "POST", "/api/orders/merge", { keepId: keep, dropIds: [d], itemsFrom });
    log.push(`${name(d)} 合进 ${name(keep)}，件数以 ${name(itemsFrom)} 为准：${x.status === 200 ? "合了" : "没合"}`);
    if (x.status !== 200) continue;
    done.set(d, ids.filter((id) => id !== keep && id !== d && !done.has(id)));
    keepId = keep;
  }
  if (done.size < 2) return { seed, merged: false, switched: false, apart: false, findings, log };
  const merged = await dump();
  if (done.size === rows.length) checkPaid(before, merged, keepId, add);
  let left = r.shuffle(mergedAway(merged));
  // 合进中间那张的不单独清：中间那张回来后才是保留的单，下面的检查只认最后留下的
  let gone = r.chance(0.6) && left[0]!.into === keepId ? left[0] : undefined;
  if (gone) {
    const x = await call(db, "POST", "/api/trash/purge", { ids: [gone.id] });
    log.push(`永久删除 ${name(gone.orderId)}：${x.status === 200 ? "删了" : "没删"}`);
    if (x.status === 200) left = left.slice(1);
    else {
      gone = undefined;
      if (x.status !== 409 || !/才恢复得了/.test(x.text)) add("永久删除失败", x.text);
      for (const d of diffOf(merged, await dump())) add(`没删却改了 ${d.t}.${d.col}`, d);
    }
  }
  const rest = left.map((t) => t.orderId);
  const together = r.chance(0.4);
  // 一张一张来时，说要先恢复别的，就换下一张，回头再来；全都不行才算坏了
  let last = merged;
  let told = "";
  for (let stuck = 0; left.length && stuck < left.length; ) {
    const batch = together ? left : [left[0]!];
    const x = await call(db, "POST", "/api/trash/restore", { ids: batch.map((t) => t.id) });
    told += x.text;
    const failed = x.json.failed as { id: string; reason: string }[];
    if (x.status !== 200 || (together && failed.length) || failed.some((f) => !/先恢复那一[张单]/.test(f.reason))) add("恢复失败", x.text);
    log.push(`恢复 ${batch.map((t) => name(t.orderId)).join("、")}${failed.length ? "：要先恢复别的" : ""}`);
    if (findings.length) return { seed, merged: true, switched: false, apart: false, purged: Boolean(gone), findings, log };
    if (!gone && !failed.length) {
      await ensureStock(db);
      const now = await dump();
      checkMoney(before, last, now, add);
      last = now;
    }
    if (together) break;
    stuck = failed.length ? stuck + 1 : 0;
    left = failed.length ? [...left.slice(1), left[0]!] : left.slice(1);
    if (failed.length && stuck === left.length) add("互相等，谁都恢复不了", x.text);
  }
  await ensureStock(db);
  const now = await dump();
  // 合它的时候还在看板上的那几张，同单号的包裹当时归了它们
  if (gone) checkAfterPurge(before, merged, now, keepId, gone.orderId, rest, done.get(gone.orderId)!, null, told, add);
  else checkRestored(before, now, add);
  await checkStock(now, [keepId, ...rest], add, "恢复后");
  return { seed, merged: true, switched: false, apart: false, purged: Boolean(gone), findings, log };
}

describe("合并重复订单 · 随机", () => {
  const title = ONLY != null ? `第 ${ONLY} 轮` : `${ROUNDS} 轮`;
  it.each([["一次合好", round], ["分几次合", severalMerges]] as const)(`%s，${title}：合并不丢东西，合不了的不动，恢复后和原来一样`, async (_, one) => {
    const seen = new Map<string, { n: number; first: Round; detail: string }>();
    const tally = { 合了: 0, 换了为准的单: 0, 有分开留着的: 0, 清掉过一张: 0, 没合: 0 };
    const crashed: string[] = [];
    for (const seed of ONLY != null ? [ONLY] : Array.from({ length: ROUNDS }, (_, i) => FROM + i)) {
      let x: Round;
      try {
        x = await one(seed);
      } catch (e) {
        crashed.push(`${seed}: ${e instanceof Error ? `${e.message} ${(e.cause as Error | undefined)?.message ?? ""}`.slice(0, 500) : e}`);
        continue;
      }
      tally[x.merged ? "合了" : "没合"]++;
      if (x.switched) tally["换了为准的单"]++;
      if (x.apart) tally["有分开留着的"]++;
      if (x.purged) tally["清掉过一张"]++;
      for (const f of x.findings) {
        const s = seen.get(f.sig) ?? seen.set(f.sig, { n: 0, first: x, detail: f.detail }).get(f.sig)!;
        s.n++;
        if (x.log.length < s.first.log.length) Object.assign(s, { first: x, detail: f.detail });
      }
    }
    const report = [...seen].sort((a, b) => b[1].n - a[1].n).map(([sig, s]) => `${sig} ×${s.n}（种子 ${s.first.seed}）\n    ${s.first.log.join("\n    ")}\n    ${s.detail}`);
    if (ONLY != null || process.env.MERGE_FUZZ_ROUNDS) console.log([JSON.stringify(tally), ...report, ...crashed].join("\n"));
    expect(crashed).toEqual([]);
    expect(report.join("\n")).toBe("");
    if (ONLY == null) expect(tally.合了).toBeGreaterThan(0);
  }, 3_600_000);
});

/** 每条都是上面随机测试抓到过的，缩到最小。 */
describe("合并重复订单 · 抓到的问题", () => {
  const seedOf = async (no: string, o: { items?: { name: string; quantity: number; unitPrice?: string; sku?: string }[]; pkgs?: { no: string | null; stage: string; legs?: number; eta?: string }[] } = {}) => {
    const platform = "Amazon.co.jp";
    const [row] = await db.insert(orders).values({ platform, orderNo: no, mergeKey: `${platform}｜${no}`, currency: "CNY" }).returning();
    const items = await db.insert(orderItems).values((o.items ?? [{ name: NAMES[0]!, quantity: 1 }]).map((i) => ({ orderId: row!.id, ...i }))).returning();
    const pkgs: string[] = [];
    for (const p of o.pkgs ?? []) {
      const [x] = await db.insert(packages).values({ carrier: "京东", trackingNo: p.no, stage: p.stage, expectedDeliveryDate: p.eta }).returning();
      pkgs.push(x!.id);
      await db.insert(orderPackages).values({ orderId: row!.id, packageId: x!.id });
      for (let i = 1; i <= (p.legs ?? 0); i++) await db.insert(packageLegs).values({ packageId: x!.id, seq: i, carrier: "京东", trackingNo: i === p.legs ? p.no : `DEMOLEG${i}`, stage: i === p.legs ? p.stage : "at_warehouse", closedAt: i === p.legs ? null : AT(20) });
    }
    await refreshOrderStatus(db, row!.id);
    return { id: row!.id, items, pkgs };
  };
  const [A, B, C] = [NO, `订单编号 ${NO}`, `\u202b${NO}`] as const;
  const fresh = () => client.exec(clear);
  const merge = async (keep: string, drops: string[], itemsFrom = keep) => {
    const x = await call(db, "POST", "/api/orders/merge", { keepId: keep, dropIds: drops, itemsFrom });
    if (x.status !== 200) throw new Error(`前提不成立：${x.text}`);
  };
  const restore = async (orderId: string) => {
    const t = list(await dump(), "deleted_shipments").find((x) => x.order_id === orderId)!;
    const x = await call(db, "POST", "/api/trash/restore", { ids: [t.id] });
    if (x.json.failed.length) throw new Error(`前提不成立：${x.text}`);
  };
  const row = async (t: string, id: string) => (await dump()).get(t)!.get(id)!;

  it("1 合掉的那张包裹是「已取消」的，保留的还没包裹：保留的单不该跟着变成已取消、库存件不该没了", async () => {
    await fresh();
    const a = await seedOf(A, { items: [{ name: NAMES[0]!, quantity: 2 }] });
    const b = await seedOf(B, { pkgs: [{ no: TRACKS[0]!, stage: "cancelled" }] });
    await merge(a.id, [b.id]);
    const d = await dump();
    expect([d.get("orders")!.get(a.id)!.status, d.get("stock_units")!.size]).toEqual(["待发货", 2]);
  });

  it("2 同一个单号，一边已签收、一边已取消：合完应该还是已签收", async () => {
    await fresh();
    const a = await seedOf(A, { pkgs: [{ no: TRACKS[0]!, stage: "delivered" }] });
    const b = await seedOf(B, { pkgs: [{ no: TRACKS[0]!, stage: "cancelled", legs: 1 }] });
    await merge(a.id, [b.id]);
    expect(list(await dump(), "packages").map((p) => p.stage)).toEqual(["delivered"]);
  });

  it("3 同单号的包裹并过又恢复：留下的那个包裹的状态、预计日期要退回去", async () => {
    await fresh();
    const a = await seedOf(A, { pkgs: [{ no: TRACKS[0]!, stage: "in_transit", legs: 1 }] });
    const b = await seedOf(B, { pkgs: [{ no: TRACKS[0]!, stage: "delivered", eta: "2026-12-20" }] });
    const before = await row("orders", a.id);
    await merge(a.id, [b.id]);
    await restore(b.id);
    const p = await row("packages", a.pkgs[0]!);
    expect([p.stage, p.expected_delivery_date, (await row("orders", a.id)).status]).toEqual(["in_transit", null, before.status]);
  });

  it("4 三张合成一张，先合的先恢复：来信记录、核实项要回到原来的单上", async () => {
    await fresh();
    const [a, b, c] = [await seedOf(A), await seedOf(B), await seedOf(C)];
    const linked = { action: "linked", linkedOrderIds: [b.id, c.id] };
    await db.insert(sourceRecords).values({ source: "qq_mail", externalId: "m", receivedAt: AT(5), dedupeKey: "m", processResult: linked });
    await db.insert(reviewItems).values({ reason: "ambiguous_duplicates", candidates: [{ id: b.id }, { id: c.id }] });
    await merge(a.id, [b.id, c.id]);
    await restore(b.id);
    await restore(c.id);
    const d = await dump();
    expect([list(d, "source_records")[0]!.process_result, list(d, "review_items")[0]!.candidates]).toEqual([linked, [{ id: b.id }, { id: c.id }]]);
  });

  it("5 以保留的单为准时，从合掉的那张补来的标价、SKU，恢复后要退掉", async () => {
    await fresh();
    const a = await seedOf(A);
    const b = await seedOf(B, { items: [{ name: NAMES[0]!, quantity: 1, unitPrice: "50", sku: "DEMO-1" }] });
    await merge(a.id, [b.id]);
    await restore(b.id);
    const i = await row("order_items", a.items[0]!.id);
    expect([i.unit_price, i.sku]).toEqual([null, null]);
  });

  it("6 三张合成一张，保留的单的包裹并进了第二张的：恢复后那个包裹还要挂在保留的单上", async () => {
    await fresh();
    const a = await seedOf(A, { pkgs: [{ no: TRACKS[0]!, stage: "in_transit" }] });
    const b = await seedOf(B);
    const c = await seedOf(C, { pkgs: [{ no: TRACKS[0]!, stage: "in_transit", legs: 1 }] });
    await merge(a.id, [b.id, c.id]);
    await restore(c.id);
    await restore(b.id);
    expect(list(await dump(), "order_packages").filter((l) => l.order_id === a.id).map((l) => l.package_id)).toEqual(a.pkgs);
  });

  it("7 同单号的包裹，并掉的那个多走过一段：合完那一段还要看得到", async () => {
    await fresh();
    const a = await seedOf(A, { pkgs: [{ no: TRACKS[0]!, stage: "in_transit", legs: 1 }] });
    const b = await seedOf(B, { pkgs: [{ no: TRACKS[0]!, stage: "in_transit", legs: 2 }] });
    const [box] = await db.insert(consolidations).values({ status: "packed" }).returning();
    await db.insert(consolidationPackages).values({ consolidationId: box!.id, packageId: a.pkgs[0]!, role: "inbound" });
    await merge(a.id, [b.id]);
    expect(list(await dump(), "package_legs").map((l) => l.tracking_no)).toContain("DEMOLEG1");
  });

  it("8 已到手的件合过又恢复：到手日期还是原来那天", async () => {
    await fresh();
    const a = await seedOf(A, { pkgs: [{ no: TRACKS[1]!, stage: "pending_ship" }] });
    const b = await seedOf(B, { pkgs: [{ no: TRACKS[0]!, stage: "delivered" }] });
    await ensureStock(db);
    const [u] = await db.select().from(stockUnits).where(sql`order_item_id = ${b.items[0]!.id}`);
    await call(db, "POST", "/api/stock/check", { unitIds: [u!.id], state: "done" });
    await db.execute(sql`update stock_units set received_at = ${AT(60).toISOString()} where id = ${u!.id}`);
    await merge(a.id, [b.id]);
    await restore(b.id);
    await ensureStock(db);
    expect(new Date(String((await row("stock_units", u!.id)).received_at)).getTime()).toBe(AT(60).getTime());
  });

  it("9 丙合进乙、乙合进甲、丁也合进甲：先恢复乙、丙，再恢复丁，核实项里的几张候选单一张不少", async () => {
    await fresh();
    const [a, b, c, d] = [await seedOf(A), await seedOf(B), await seedOf(C), await seedOf(`${NO} `)];
    const candidates = [d, c, b, a].map((x) => ({ id: x.id, orderNo: NO }));
    const [item] = await db.insert(reviewItems).values({ reason: "ambiguous_duplicates", candidates } as never).returning();
    const now = async () => ((await row("review_items", item!.id)).candidates as { id: string }[]).map((x) => x.id);
    await merge(b.id, [c.id]);
    await merge(a.id, [b.id]);
    await merge(a.id, [d.id]);
    expect(await now()).toEqual([a.id]);
    await restore(b.id);
    await restore(c.id);
    expect(await now(), "丁还合着").toEqual([a.id, c.id, b.id]);
    await restore(d.id);
    expect(await now()).toEqual([d.id, c.id, b.id, a.id]);
  });

  it("10 两个没单号的包裹记过同一笔运费，并成一个：只有一边写着前一段的单号，合着的时候也看得到；恢复后各归各的", async () => {
    await fresh();
    const a = await seedOf(A, { pkgs: [{ no: null, stage: "in_transit", legs: 1 }] });
    const b = await seedOf(B, { pkgs: [{ no: null, stage: "in_transit", legs: 3 }] });
    for (const id of [a.pkgs[0]!, b.pkgs[0]!]) await db.insert(costEntries).values({ kind: "forwarding_fee", scopeType: "package", scopeId: id, amount: "30", currency: "CNY", paidAt: AT(50) });
    const legs = async () => list(await dump(), "package_legs").map(({ updated_at: _, ...l }) => JSON.stringify(l)).sort();
    const before = await legs();
    await merge(a.id, [b.id]);
    expect(list(await dump(), "package_legs").sort((x, y) => Number(x.seq) - Number(y.seq)).map((l) => l.tracking_no)).toEqual(["DEMOLEG1", "DEMOLEG2", null]);
    await restore(b.id);
    expect(await legs()).toEqual(before);
  });
});
