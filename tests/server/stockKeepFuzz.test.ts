/**
 * 同一串随机写入，做在两个库上：一个照平时那样（没动过的表不重读、没变就不对账），
 * 一个什么都不记（没装写入计数，每次整本重读重对）。每一步之后逐行比：件、流水、卖出、费用、首页、整理、品牌……必须一字不差。
 * 平时跑一小段；KEEP_FUZZ_ROUNDS、KEEP_FUZZ_SEED 可以多跑。单号、金额、商品全是编的。
 */
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { sql, type SQL } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";
import { drizzle } from "drizzle-orm/pglite";
import { createMemoryDb, type AppDb } from "../../server/db/client.ts";
import { applyMigrations } from "../../server/db/migrate.ts";
import * as schema from "../../server/db/schema.ts";
import { tablesEpoch } from "../../server/db/writeEpoch.ts";
import { listBrands } from "../../server/services/brands.ts";
import { unknownPlaces } from "../../server/services/customPlaces.ts";
import { customsPorts } from "../../server/services/customsPorts.ts";
import { deliverySamples } from "../../server/services/estimator.ts";
import { shanghaiDay } from "../../server/services/fxRates.ts";
import { duplicateGroups } from "../../server/services/orders/duplicates.ts";
import { unpricedOrders } from "../../server/services/orders/fillAmounts.ts";
import { mailFixes } from "../../server/services/orders/mailCheck.ts";
import { ensureStock, reconcileStats } from "../../server/services/stock/reconcile.ts";
import { boardToday, loadStock, querySales, salesSummary } from "../../server/services/stock/view.ts";
import { tidySummary } from "../../server/services/tidy.ts";
import { previewTidyNames } from "../../server/services/tidyNames.ts";
import { transitMap } from "../../server/services/transitMap.ts";

const [ROUNDS, FIRST, STEPS] = [Number(process.env.KEEP_FUZZ_ROUNDS || 3), Number(process.env.KEEP_FUZZ_SEED || 1), Number(process.env.KEEP_FUZZ_STEPS || 30)];
const DAY = 86_400_000;
const T0 = Date.parse("2026-12-10T03:00:00Z");
let kept: AppDb;
let plain: AppDb;
const clients: PGlite[] = [];

beforeAll(async () => {
  const a = await createMemoryDb();
  const b = await createMemoryDb();
  clients.push(a.client, b.client);
  await applyMigrations(a.db);
  await applyMigrations(b.db);
  kept = a.db;
  // 同一个库另包一层没登记过的：读写都不记，每次现算
  plain = drizzle({ client: b.client, schema }) as AppDb;
  expect(tablesEpoch(kept, ["orders"])).not.toBeNull();
  expect(tablesEpoch(plain, ["orders"])).toBeNull();
  vi.useFakeTimers({ toFake: ["Date"] });
}, 90_000);
afterAll(async () => {
  vi.useRealTimers();
  await Promise.all(clients.map((c) => c.close()));
});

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

type Rows = Record<string, unknown>[];
const rowsOf = async (db: AppDb, q: SQL) => ((await db.execute(q)) as unknown as { rows: Rows }).rows;

/** 两个库里件、品牌的编号各是各的：换成「哪一行第几件」「哪个牌子」再比。 */
async function look(db: AppDb) {
  await ensureStock(db);
  const data = await loadStock(db);
  const all = {
    件: await rowsOf(db, sql`SELECT * FROM stock_units ORDER BY order_item_id, seq`),
    流水: await rowsOf(db, sql`SELECT u.order_item_id, u.seq, (to_jsonb(m) - 'id' - 'stock_unit_id')::text AS m FROM stock_moves m JOIN stock_units u ON u.id = m.stock_unit_id ORDER BY 1, 2, 3`),
    费用: await rowsOf(db, sql`SELECT id, kind, scope_type, scope_id, amount, currency, note FROM cost_entries ORDER BY id`),
    卖出: await rowsOf(db, sql`SELECT id, status, realized_at FROM sales ORDER BY id`),
    挪费用: await rowsOf(db, sql`SELECT object_id, summary FROM audit_logs WHERE action = 'cost.move' ORDER BY summary, object_id`),
    总表: data.units, 卖出单: data.sales, 可选: data.facets,
    首页: await boardToday(db), 整理: await tidySummary(db), 没价格: await unpricedOrders(db, data), 卖出页: querySales(data, {}), 利润: salesSummary(data),
    重复: await duplicateGroups(db), 核对: await mailFixes(db), 写法: await previewTidyNames(db),
    品牌: await listBrands(db), 口岸: await customsPorts(db), 样本: await deliverySamples(db), 地名: await unknownPlaces(db, shanghaiDay()), 地图: await transitMap(db),
  };
  const names = new Map<string, string>();
  for (const u of await rowsOf(db, sql`SELECT id, order_item_id, seq FROM stock_units`)) names.set(String(u.id), `${String(u.order_item_id).slice(0, 8)}#${String(u.seq)}`);
  for (const b of await rowsOf(db, sql`SELECT id, name FROM brands`)) names.set(String(b.id), `牌子${String(b.name)}`);
  const text = (k: string, v: unknown) => (k === "created_at" || k === "updated_at" || k === "createdAt" || k === "updatedAt" || k === "generatedAt" ? undefined : v instanceof Map ? [...v] : v);
  return Object.fromEntries(Object.entries(all).map(([k, v]) => [k, JSON.stringify(v, text, 1).replace(/[0-9a-f]{8}-[0-9a-f-]{27}/g, (id) => names.get(id) ?? id).split("\n")]));
}

/** 随机的一步写入：先定好写什么，两个库各做一遍。 */
function steps(seed: number) {
  const r = dice(seed);
  const have = { orders: [] as string[], items: [] as string[], packages: [] as string[], boxes: [] as string[], costs: [] as string[], sales: [] as string[], listings: [] as string[], legs: [] as string[], mails: [] as string[], cats: [] as string[], channels: [] as string[] };
  let n = 0;
  const at = (days: number) => sql`${new Date(Date.now() + days * DAY + r.int(0, 999)).toISOString()}::timestamptz`;
  const money = () => r.pick(["10", "99.99", "1000", "33.33", "0.05"]);
  const cur = () => r.pick(["CNY", "JPY", "EUR", "JPY"]);
  /** 第几件：编号两边不一样，按排好的次序挑 */
  const unit = (where: SQL = sql`true`) => { const k = r.int(0, 30); return sql`(SELECT id FROM (SELECT id, row_number() OVER (ORDER BY order_item_id, seq) - 1 AS k, count(*) OVER () AS c FROM stock_units WHERE ${where}) x WHERE k = ${k} % c)`; };
  const NAMES = ["DEMO Anker 充电器 65W", "DEMO ANKER 数据线", "DEMO 保温杯 480ml", "DEMO Sony 耳机 WH", "DEMO 折叠台灯 暖光"];

  const addItem = (orderId: string): SQL[] => {
    const id = r.id();
    have.items.push(id);
    return [sql`INSERT INTO order_items (id, order_id, name, quantity, unit_price, sku, raw) VALUES (${id}, ${orderId}, ${r.pick(NAMES)}, ${r.int(0, 3)}, ${r.pick([null, "100", "200.5"])}, ${r.pick([null, null, "DEMO-1"])}, ${r.pick([null, '{"apart":true}', '{"apart":false}', '"x"'])}::jsonb)`];
  };
  const addOrder = (): SQL[] => {
    const id = r.id();
    have.orders.push(id);
    const no = `250-970000${r.int(1, 3)}-100000${r.int(1, 3)}`;
    return [
      sql`INSERT INTO orders (id, platform, order_no, account_key, status, currency, amount, ordered_at, created_at, updated_at) VALUES (${id}, ${r.pick(["Amazon.co.jp", "amazon.de", "本地录入", "DemoShop"])}, ${no}, ${`k${n}`}, ${r.pick(["运输中", "已签收", "已取消", "已下单"])}, ${cur()}, ${r.pick([null, money(), money()])}, ${r.chance(0.6) ? at(-r.int(1, 20)) : sql`NULL`}, ${at(-r.int(0, 3))}, ${at(0)})`,
      ...addItem(id), ...(r.chance(0.5) ? addItem(id) : []),
    ];
  };
  const addPackage = (): SQL[] => {
    const [id, leg] = [r.id(), r.id()];
    have.packages.push(id);
    have.legs.push(leg);
    const no = `JD97000${String(++n).padStart(4, "0")}1`;
    const carrier = r.pick(["京东", "DHL Express", "Yamato", "jd"]);
    return [
      sql`INSERT INTO packages (id, carrier, tracking_no, stage, latest_summary) VALUES (${id}, ${carrier}, ${no}, ${r.pick(["in_transit", "delivered", "at_warehouse", "cancelled"])}, ${r.pick([null, "运输中", "已到集运仓"])})`,
      sql`INSERT INTO package_legs (id, package_id, seq, carrier, tracking_no, created_at) VALUES (${leg}, ${id}, 1, ${carrier}, ${no}, ${at(-15)})`,
      ...(have.orders.length ? [link(id)] : []),
    ];
  };
  const link = (pkg = r.pick(have.packages)) => sql`INSERT INTO order_packages (order_id, package_id, created_at) VALUES (${r.pick(have.orders)}, ${pkg}, ${at(-r.int(0, 5))}) ON CONFLICT DO NOTHING`;
  const event = (): SQL => sql`INSERT INTO events (id, object_type, object_id, package_leg_id, event_type, occurred_at, received_at, summary, source_record_id) SELECT ${r.id()}::uuid, 'package', l.package_id, l.id, ${r.pick(["track", null, "user_complete"])}, ${at(r.pick([-12, -9, -5, -3, -1, 0.02, 0.3, 2]))}, ${at(-r.int(0, 8))}, ${r.pick(["已签收", "清关中 上海", "清关放行 上海", "到仓 入库", "离开 大阪", "在 DEMO不认识的地方"])}, ${have.mails.length && r.chance(0.3) ? r.pick(have.mails) : null}::uuid FROM package_legs l WHERE l.id = ${r.pick(have.legs)}`;
  const cost = (): SQL => {
    const id = r.id();
    have.costs.push(id);
    const scope = r.pick(["unit", "unit", "package", "package", ...(have.boxes.length ? ["consolidation"] : [])]);
    const target = scope === "unit" ? unit() : scope === "package" ? sql`${r.pick(have.packages)}::uuid` : sql`${r.pick(have.boxes)}::uuid`;
    return sql`INSERT INTO cost_entries (id, kind, scope_type, scope_id, amount, currency, paid_at) SELECT ${id}, ${r.pick(["forwarding_fee", "tax", "deposit_refund"])}, ${scope}, t.id, ${money()}, ${cur()}, ${at(-r.int(0, 6))} FROM (SELECT ${target} AS id) t WHERE t.id IS NOT NULL`;
  };
  const sell = (): SQL[] => {
    const id = r.id();
    have.sales.push(id);
    const free = sql`surplus = false AND sale_state IN ('unlisted', 'listed')`;
    const which = unit(free);
    return [
      sql`INSERT INTO sales (id, channel_id, sold_at, price, platform_fee, shipping_fee, shipped_at, status, source) SELECT ${id}, ${have.channels.length ? r.pick(have.channels) : null}::uuid, ${at(-r.int(0, 14))}, ${money()}, 1, 2, ${r.chance(0.6) ? at(-r.int(0, 12)) : sql`NULL`}, 'expected', ${r.pick(["manual", "manual", "import"])} WHERE ${which} IS NOT NULL`,
      sql`INSERT INTO sale_lines (sale_id, stock_unit_id) SELECT ${id}, u.id FROM (SELECT ${which} AS id) u WHERE u.id IS NOT NULL`,
      sql`UPDATE stock_units SET sale_state = 'sold', sold_at = ${at(0)} WHERE id IN (SELECT stock_unit_id FROM sale_lines WHERE sale_id = ${id})`,
    ];
  };

  const all: [number, () => boolean, () => SQL[]][] = [
    [5, () => true, addOrder],
    [4, () => have.orders.length > 0, () => addItem(r.pick(have.orders))],
    [6, () => have.orders.length > 0, () => [r.pick([
      () => sql`UPDATE orders SET amount = ${r.pick([null, money()])}, currency = ${cur()} WHERE id = ${r.pick(have.orders)}`,
      () => sql`UPDATE orders SET status = ${r.pick(["运输中", "已签收", "已取消"])} WHERE id = ${r.pick(have.orders)}`,
      () => sql`UPDATE orders SET ordered_at = ${at(-r.int(1, 30))}, fx_rate = ${r.pick([null, "0.05"])} WHERE id = ${r.pick(have.orders)}`,
      () => sql`UPDATE orders SET platform = ${r.pick(["Amazon.co.jp", "DemoShop", "Demo Shop"])}, notes = ${r.pick([null, "集运 MyUS"])}, expected_delivery_date = '2026-12-20', field_locks = ${r.pick(["{}", '{"expectedDeliveryDate":{"locked":true}}'])}::jsonb WHERE id = ${r.pick(have.orders)}`,
    ])()]],
    [6, () => have.items.length > 0, () => [r.pick([
      () => sql`UPDATE order_items SET quantity = ${r.int(0, 4)} WHERE id = ${r.pick(have.items)}`,
      () => sql`UPDATE order_items SET unit_price = ${r.pick([null, "50", "199.99"])}, name = ${r.pick(NAMES)} WHERE id = ${r.pick(have.items)}`,
      () => sql`UPDATE order_items SET cancelled = NOT cancelled WHERE id = ${r.pick(have.items)}`,
      () => sql`UPDATE order_items SET raw = '{"apart":true}' WHERE id = ${r.pick(have.items)}`,
    ])()]],
    [2, () => have.orders.length > 2, () => [sql`DELETE FROM orders WHERE id = ${r.pick(have.orders)}`]],
    [1, () => have.items.length > 2, () => [sql`DELETE FROM order_items WHERE id = ${r.pick(have.items)}`]],
    [5, () => have.orders.length > 0, addPackage],
    [2, () => have.packages.length > 0 && have.orders.length > 0, () => [link()]],
    [5, () => have.packages.length > 0, () => [sql`UPDATE packages SET stage = ${r.pick(["in_transit", "delivered", "delivered", "at_warehouse", "cancelled"])}, latest_summary = ${`第 ${n} 次`} WHERE id = ${r.pick(have.packages)}`]],
    [1, () => have.packages.length > 0, () => [sql`UPDATE packages SET route = ${r.pick([null, "direct", "forwarding"])}, carrier = ${r.pick(["jd", "黑猫", "DHL"])} WHERE id = ${r.pick(have.packages)}`]],
    [3, () => have.packages.length > 1, () => [sql`DELETE FROM packages WHERE id = ${r.pick(have.packages)}`]],
    [1, () => have.packages.length > 0, () => [sql`DELETE FROM order_packages WHERE package_id = ${r.pick(have.packages)}`]],
    [4, () => have.items.length > 0 && have.packages.length > 0, () => [sql`INSERT INTO order_item_allocations (order_item_id, package_id, quantity) SELECT i.id, p.id, ${r.int(1, 2)} FROM order_items i, packages p WHERE i.id = ${r.pick(have.items)} AND p.id = ${r.pick(have.packages)} ON CONFLICT (order_item_id, package_id) DO UPDATE SET quantity = excluded.quantity`]],
    [1, () => have.items.length > 0, () => [sql`DELETE FROM order_item_allocations WHERE order_item_id = ${r.pick(have.items)}`]],
    [2, () => have.packages.length > 1, () => { const id = r.id(); have.boxes.push(id); return [sql`INSERT INTO consolidations (id, forwarder, warehouse) VALUES (${id}, ${r.pick(["myus", null])}, ${r.pick(["DEMO-1", null])})`, ...[r.pick(have.packages), r.pick(have.packages)].map((p) => sql`INSERT INTO consolidation_packages (consolidation_id, package_id, role) SELECT ${id}, id, 'inbound' FROM packages WHERE id = ${p} ON CONFLICT DO NOTHING`)]; }],
    [5, () => have.packages.length > 0, () => [cost()]],
    [1, () => have.costs.length > 0, () => [r.chance(0.5) ? sql`DELETE FROM cost_entries WHERE id = ${r.pick(have.costs)}` : sql`UPDATE cost_entries SET amount = ${money()} WHERE id = ${r.pick(have.costs)}`]],
    [7, () => have.legs.length > 0, () => [event()]],
    [1, () => have.legs.length > 0, () => [sql`UPDATE package_legs SET created_at = ${at(-r.int(0, 9))} WHERE id = ${r.pick(have.legs)}`]],
    [1, () => have.legs.length > 0, () => [sql`DELETE FROM events WHERE package_leg_id = ${r.pick(have.legs)}`]],
    [2, () => have.packages.length > 0, () => [sql`INSERT INTO package_inbound (package_id, inbound_at) SELECT id, ${at(-r.int(0, 5))} FROM packages WHERE id = ${r.pick(have.packages)} ON CONFLICT (package_id) DO UPDATE SET inbound_at = excluded.inbound_at`]],
    [1, () => have.packages.length > 0, () => [sql`INSERT INTO package_forwarding (package_id, forwarder, warehouse) SELECT id, ${r.pick(["myus", "other"])}, ${r.pick([null, "DEMO-W"])} FROM packages WHERE id = ${r.pick(have.packages)} ON CONFLICT (package_id) DO UPDATE SET forwarder = excluded.forwarder`]],
    [1, () => true, () => [sql`INSERT INTO forwarding_warehouses (id, code, name, country, city, address, recipient, phone) VALUES (${r.id()}, 'DEMO-W', ${`演示仓 ${n}`}, 'US', 'DEMO', 'DEMO', 'DEMO', '000') ON CONFLICT (code) DO UPDATE SET name = excluded.name`]],
    [4, () => have.items.length > 0, sell],
    [3, () => have.sales.length > 0, () => [r.pick([
      () => sql`UPDATE sales SET shipped_at = ${at(-r.int(0, 12))} WHERE id = ${r.pick(have.sales)} AND status = 'expected'`,
      () => sql`UPDATE sales SET price = ${money()}, status = ${r.pick(["expected", "returned", "cancelled"])} WHERE id = ${r.pick(have.sales)}`,
      () => sql`DELETE FROM sales WHERE id = ${r.pick(have.sales)}`,
      () => sql`UPDATE sale_lines SET active = false WHERE sale_id = ${r.pick(have.sales)}`,
    ])()]],
    [3, () => have.items.length > 0, () => { const id = r.id(); have.listings.push(id); return [sql`INSERT INTO listings (id, sku_code, title, title_key, list_price) VALUES (${id}, ${`DEMO-${++n}`}, 'DEMO', 'demo', ${money()})`, sql`UPDATE stock_units SET sale_state = 'listed', listing_id = ${id}, listed_at = ${at(-r.int(0, 40))} WHERE id = ${unit(sql`sale_state = 'unlisted'`)}`]; }],
    [1, () => have.listings.length > 0, () => [r.chance(0.5) ? sql`UPDATE listings SET list_price = ${money()} WHERE id = ${r.pick(have.listings)}` : sql`DELETE FROM listings WHERE id = ${r.pick(have.listings)}`]],
    [2, () => have.items.length > 0, () => [r.pick([sql`UPDATE stock_units SET needs_check = NOT needs_check WHERE id = ${unit()}`, sql`UPDATE stock_units SET sale_state = 'written_off' WHERE id = ${unit()}`, sql`UPDATE stock_units SET received_at = NULL WHERE id = ${unit(sql`NOT surplus`)}`])]],
    [1, () => true, () => [sql`UPDATE stock_settings SET realize_days = ${r.int(3, 12)}, unsold_days = ${r.int(5, 30)}, started_at = ${at(-r.int(0, 3))}`]],
    [2, () => true, () => [r.pick([
      sql`INSERT INTO brands (name, name_key, aliases, source) VALUES ('Sony', 'sony', '{}', 'manual') ON CONFLICT (name_key) DO UPDATE SET ignored = NOT brands.ignored`,
      sql`UPDATE brands SET unsold_days = ${r.int(1, 20)}`,
      sql`DELETE FROM brands WHERE name_key = 'anker'`,
      sql`INSERT INTO product_brands (name_key, name, brand_id) SELECT 'demo 保温杯 480ml', 'DEMO 保温杯 480ml', id FROM brands ORDER BY name_key LIMIT 1 ON CONFLICT (name_key) DO UPDATE SET brand_id = excluded.brand_id`,
    ])]],
    [3, () => true, () => [sql`INSERT INTO fx_rates (day, source, rates, fetched_at) VALUES (${shanghaiDay(new Date(Date.now() - r.int(0, 20) * DAY))}, 'live', ${JSON.stringify({ CNY: "1", JPY: r.pick(["20", "21.5"]), EUR: "0.13", USD: "0.14" })}::jsonb, ${at(0)}) ON CONFLICT (day) DO UPDATE SET rates = excluded.rates`]],
    [2, () => have.orders.length > 0, () => { const id = r.id(); have.cats.push(id); return [sql`INSERT INTO categories (id, name, name_key, unsold_days) VALUES (${id}, ${`DEMO 类 ${++n}`}, ${`demo${n}`}, ${r.pick([null, 3])})`, sql`INSERT INTO order_categories (order_id, category_id) SELECT o.id, ${id} FROM orders o WHERE o.id = ${r.pick(have.orders)} ON CONFLICT (order_id) DO UPDATE SET category_id = excluded.category_id`]; }],
    [1, () => have.cats.length > 0, () => [r.chance(0.5) ? sql`DELETE FROM categories WHERE id = ${r.pick(have.cats)}` : sql`UPDATE categories SET unsold_days = 2 WHERE id = ${r.pick(have.cats)}`]],
    [1, () => true, () => { const id = r.id(); have.channels.push(id); return [sql`INSERT INTO sales_channels (id, name, name_key) VALUES (${id}, ${`DEMO 渠道 ${++n}`}, ${`demo${n}`})`]; }],
    [1, () => have.orders.length > 0, () => [sql`INSERT INTO media_images (id, order_id, kind, is_main, mime_type, byte_size, data) SELECT ${r.id()}, id, 'product', ${r.chance(0.5)}, 'image/png', 1, 'x' FROM orders WHERE id = ${r.pick(have.orders)}`]],
    [2, () => true, () => { const id = r.id(); have.mails.push(id); return [sql`INSERT INTO source_records (id, source, external_id, received_at, subject, sender, raw_text, process_status, dedupe_key, process_result) VALUES (${id}, 'mail', ${id}, ${at(-1)}, ${r.pick(["DEMO 发货通知", "MyUS 集运 入库通知"])}, 'demo@example.com', '商品小计 10 元', 'processed', ${id}, ${JSON.stringify({ action: "order_known", orderId: have.orders.length ? r.pick(have.orders) : null })}::jsonb)`]; }],
    // 和库存无关的
    [3, () => true, () => [sql`INSERT INTO tasks (id, type, title) VALUES (${r.id()}, 'manual', 'DEMO 待办')`, sql`INSERT INTO audit_logs (actor, action, object_type, summary) VALUES ('demo', 'task.create', 'task', 'DEMO')`]],
    [2, () => true, () => [sql`INSERT INTO tags (id, name, name_key) VALUES (${r.id()}, ${`DEMO ${++n}`}, ${`demo${n}`})`]],
    [2, () => have.mails.length > 0, () => [sql`INSERT INTO review_items (id, reason, source_record_id, status) VALUES (${r.id()}, 'DEMO', ${r.pick(have.mails)}, ${r.pick(["open", "ignored"])})`]],
    [1, () => have.orders.length > 1, () => { const ids = [...new Set([r.pick(have.orders), r.pick(have.orders)])].sort(); return [sql`INSERT INTO audit_logs (actor, action, object_type, object_id, summary, diff) VALUES ('demo', ${r.pick(["order.not_duplicate", "order.create", "order.fill_cost"])}, 'order', ${ids[0]}, 'DEMO', ${JSON.stringify({ orderIds: ids })}::jsonb)`]; }],
    [1, () => true, () => [sql`INSERT INTO custom_places (id, alias, ignored) VALUES (${r.id()}, 'DEMO不认识的地方', true) ON CONFLICT (alias) DO UPDATE SET ignored = NOT custom_places.ignored`]],
  ];
  return () => {
    const open = all.filter(([, can]) => can());
    let k = r.int(1, open.reduce((sum, [w]) => sum + w, 0));
    const [, , make] = open.find(([w]) => (k -= w) <= 0)!;
    return { write: make(), how: r.pick(["一条条", "一条条", "事务", "事务里嵌一层", "退回"] as const), wait: r.chance(0.2) ? r.pick([1_800_000, 7_200_000, DAY, 3 * DAY]) : 1000, look: r.chance(0.6) };
  };
}

class Undo extends Error {}
/** 写进去：一条条写、放在事务里、事务里再嵌一层、写了又整个退回。单已经删掉的会写不进去，返回数据库的错误号。 */
async function apply(db: AppDb, write: SQL[], how: "一条条" | "事务" | "事务里嵌一层" | "退回"): Promise<string[]> {
  const codes: string[] = [];
  const refused = (err: unknown) => {
    const code = (err as { cause?: { code?: string } }).cause?.code;
    if (!code?.startsWith("23")) throw err;
    codes.push(code);
  };
  if (how === "一条条") for (const q of write) await db.execute(q).catch(refused);
  else
    await db
      .transaction(async (tx) => {
        for (const q of write) await (how === "事务里嵌一层" ? tx.transaction((inner) => inner.execute(q)).catch(refused) : tx.execute(q));
        if (how === "退回") throw new Undo();
      })
      .catch((err) => (err instanceof Undo ? undefined : refused(err)));
  return codes;
}

it(`随机 ${ROUNDS} 轮，每轮 ${STEPS} 步`, async () => {
  let skipped = 0;
  for (let seed = FIRST; seed < FIRST + ROUNDS; seed++) {
    vi.setSystemTime(T0);
    for (const db of [kept, plain]) {
      await db.execute(sql`TRUNCATE orders, packages, consolidations, cost_entries, sales, events, brands, product_brands, listings, categories, sales_channels, source_records, review_items, audit_logs, tasks, tags, custom_places, forwarding_warehouses, fx_rates CASCADE`);
      await db.execute(sql`UPDATE stock_settings SET realize_days = 10, unsold_days = 30, started_at = ${new Date(T0 - 30 * DAY).toISOString()}`);
    }
    const next = steps(seed);
    const log: string[] = [];
    for (let i = 0; i < STEPS; i++) {
      const { write, how, wait, look: see } = next();
      log.push(`${how} ${write.map((q) => new PgDialect().sqlToQuery(q).sql.replace(/\s+/g, " ").slice(0, 60)).join(" ; ")}`);
      expect(await apply(kept, write, how)).toEqual(await apply(plain, write, how));
      vi.setSystemTime(Date.now() + wait);
      if (!see) continue;
      const before = reconcileStats.runs;
      const mine = await look(kept);
      if (reconcileStats.runs === before) skipped++;
      expect(mine, `第 ${seed} 轮第 ${i} 步\n${log.slice(-6).join("\n")}`).toEqual(await look(plain));
    }
  }
  // 真的有不用重对的时候，不然这条测试什么也没比
  expect(skipped).toBeGreaterThan(ROUNDS);
}, 600_000);
