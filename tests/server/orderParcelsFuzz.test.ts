/**
 * v3.11.0 一单几个包裹：「包裹和商品」和别的功能随机混着做，每做一步都核对一遍。单号、商品、金额、信全是编的。
 *
 * 每一轮只由种子决定（编号也由种子生成），出错时打印种子和做过的步骤，单独重跑：
 *   PARCEL_FUZZ_SEED=123 npx vitest run tests/server/orderParcelsFuzz.test.ts
 * 多跑：PARCEL_FUZZ_ROUNDS=500（从 PARCEL_FUZZ_FROM 开始，默认 1），每轮更长：PARCEL_FUZZ_STEPS=20；跑完列出每种问题出现几次、哪一轮最先出现。
 */
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { asc, eq } from "drizzle-orm";
import type { SaleView } from "../../shared/contracts/stock.ts";
import { isSplit, staysPut, type ParcelsIn, type ParcelsView } from "../../shared/domain/parcels.ts";
import { foldRepeats, nameKey, placeOfStage, slowestPlace } from "../../shared/domain/stock.ts";
import { createMemoryDb, type AppDb } from "../../server/db/client.ts";
import { applyMigrations } from "../../server/db/migrate.ts";
import { costEntries, orderItemAllocations, orderItems, orderPackages, orders, packages, salesChannels, sourceRecords, stockUnits } from "../../server/db/schema.ts";
import { processSourceRecord } from "../../server/services/mailIngest/process.ts";
import { upsertSourceRecord } from "../../server/services/mailIngest/sourceStore.ts";
import { withBoxes } from "../../server/services/orders/boxes.ts";
import { refreshOrderStatus } from "../../server/services/orders/lifecycle.ts";
import { ensureStock, reconcileStock } from "../../server/services/stock/reconcile.ts";
import { call } from "./googleFake.ts";

// 存完会在后台查一次物流：换成查不到的，不然什么时候写进来说不准
vi.mock("../../scripts/providers/index.mjs", async (orig) => ({ ...(await orig<object>()), queryWithActiveProvider: async () => ({ ok: false, provider: "fake", events: [] }) }));

const ONLY = process.env.PARCEL_FUZZ_SEED ? Number(process.env.PARCEL_FUZZ_SEED) : null;
const ROUNDS = ONLY ? 1 : Number(process.env.PARCEL_FUZZ_ROUNDS || 15);
const FROM = ONLY ?? Number(process.env.PARCEL_FUZZ_FROM || 1);
const STEPS = Number(process.env.PARCEL_FUZZ_STEPS || 9);

const NO = "250-9800001-1000001";
const NAMES = ["DEMO 保温杯 480ml", "DEMO 折叠台灯 暖光", "DEMO 收纳盒 大号", "DEMO 录音笔 黑", "DEMO 麦克风 银"];
let db: AppDb;
let client: PGlite;
let channelId = "";

beforeAll(async () => {
  process.env.FX_REFRESH = "0";
  ({ db, client } = await createMemoryDb());
  await applyMigrations(db);
  channelId = (await db.select().from(salesChannels))[0]!.id;
  // 数据库自己起的编号也由种子定，不然同一个种子每次跑出来不一样
  await client.exec("CREATE SEQUENCE fuzz_seq; CREATE TABLE fuzz_seed (n int); INSERT INTO fuzz_seed VALUES (0); CREATE FUNCTION fuzz_id() RETURNS uuid LANGUAGE sql VOLATILE AS $$ SELECT overlay(overlay(md5((SELECT n FROM fuzz_seed) || '/' || nextval('fuzz_seq')) placing '4' from 13) placing 'a' from 17)::uuid $$");
  const cols = await client.query<{ t: string; c: string }>("SELECT table_name t, column_name c FROM information_schema.columns WHERE table_schema = 'public' AND column_default LIKE '%gen_random_uuid()%'");
  await client.exec(cols.rows.map((x) => `ALTER TABLE "${x.t}" ALTER COLUMN "${x.c}" SET DEFAULT fuzz_id()`).join(";"));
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
  return { int, chance: (p: number) => next() < p, pick: <T>(l: readonly T[]): T => l[int(0, l.length - 1)]! };
}
type Dice = ReturnType<typeof dice>;

/** 哪一条没对上；`kind` 一样的归在一起数 */
class Wrong extends Error {
  readonly kind: string;
  constructor(kind: string, detail: string) {
    super(`${kind}：${detail}`);
    this.kind = kind;
  }
}
const must = (fine: boolean, kind: string, detail: () => string) => {
  if (!fine) throw new Wrong(kind, detail());
};
const alike = (kind: string, now: unknown, want: unknown) => {
  const [a, b] = [now, want].map((x) => JSON.stringify(x, null, 1).split("\n"));
  must(a!.join() === b!.join(), kind, () => `多了 ${a!.filter((x) => !b!.includes(x)).slice(0, 8).join(" ")}；少了 ${b!.filter((x) => !a!.includes(x)).slice(0, 8).join(" ")}`);
};

type Reply = { status: number; json: Record<string, unknown>; text: string };
const ask = async (method: string, path: string, body?: unknown) => (await call(db, method, path, body)) as unknown as Reply;
/** 该成的；`allow`：允许的拒绝说明，拒绝了返回 null */
async function done(method: string, path: string, body?: unknown, allow?: RegExp): Promise<Record<string, unknown> | null> {
  const r = await ask(method, path, body);
  if (r.status < 300 && r.json?.ok !== false) return r.json;
  if (r.status < 500 && allow?.test(String(r.json?.message ?? ""))) return null;
  throw new Wrong(`${method} ${path.replace(/[0-9a-f-]{36}/g, "…")} 没成`, `${r.status} ${r.text.slice(0, 300)}`);
}
const viewOf = async (id: string) => (await done("GET", `/api/orders/${id}/parcels`))!.view as ParcelsView;
const asIs = (v: ParcelsView): ParcelsIn => ({ expectedVersion: v.rowVersion, expectedStamp: v.stamp, parcels: v.parcels.map((p) => ({ id: p.id, items: p.items })) });

const texts = async (q: string) => (await client.query<{ x: string }>(q)).rows.map((r) => r.x);
/** 和这几单有关的全部内容。`all`：连版本号、「分开买」的记号、操作记录也算，用来看「什么都没变」 */
async function picture(all = false) {
  await ensureStock(db);
  return {
    单: await texts(`SELECT concat_ws(' ', id, status, amount, currency${all ? ", row_version" : ""}) x FROM orders ORDER BY id`),
    商品: await texts(`SELECT concat_ws(' ', id, order_id, name, quantity, unit_price, cancelled${all ? ", raw" : ""}) x FROM order_items ORDER BY id`),
    包裹: await texts("SELECT concat_ws(' ', p.id, l.order_id, p.stage, p.tracking_no, p.carrier) x FROM packages p LEFT JOIN order_packages l ON l.package_id = p.id ORDER BY p.id, l.order_id"),
    分配: await texts("SELECT concat_ws(' ', order_item_id, package_id, quantity) x FROM order_item_allocations ORDER BY 1"),
    件: await texts("SELECT concat_ws(' ', id, order_item_id, seq, package_id, place, sale_state, surplus, item_cost_cny, fees_cny, cost_cny, received_at) x FROM stock_units ORDER BY id"),
    费用: await texts("SELECT concat_ws(' ', id, kind, scope_type, scope_id, amount) x FROM cost_entries ORDER BY id"),
    ...(all ? { 记录: await texts("SELECT concat_ws(' ', id, action, summary) x FROM audit_logs WHERE action <> 'package.track_refresh' ORDER BY id") } : {}),
  };
}

/** 每样买了几件（重复读出来的几行只算一份） */
async function bought(orderId: string): Promise<Record<string, number>> {
  const out: Record<string, number> = {};
  const rows = await withBoxes(db, await db.select().from(orderItems).where(eq(orderItems.orderId, orderId)).orderBy(asc(orderItems.id)));
  for (const l of foldRepeats(rows)) if (!l.cancelled) out[nameKey(l.name)] = (out[nameKey(l.name)] ?? 0) + l.quantity;
  return Object.fromEntries(Object.entries(out).sort());
}

type World = { r: Dice; id: string; letters: number; numbers: number; /** 卖出、上架着的件 → 该是什么状态 */ used: Map<string, string>; trash: string[]; /** 上一次看时在手的件 */ inhand: Set<string>; /** 两张单正合着：恢复后件回到合并前的样子 */ merging: boolean };

/** 照现在的包裹算，这一单该是什么状态；只看不写 */
async function statusNow(orderId: string): Promise<string | undefined> {
  let now: string | undefined;
  await db.transaction(async (tx) => {
    now = await refreshOrderStatus(tx as unknown as AppDb, orderId);
    tx.rollback();
  }).catch(() => {});
  return now;
}

async function check(w: World) {
  await ensureStock(db);
  must(!(await reconcileStock(db)), "再对一次账还有变化", () => "第二遍不该写库");
  const units = await db.select().from(stockUnits);
  const costs = await db.select().from(costEntries);
  const links = await db.select().from(orderPackages);
  const stage = new Map((await db.select({ id: packages.id, stage: packages.stage }).from(packages)).map((p) => [p.id, p.stage]));
  let itemCents = 0;
  let paidCents = 0;
  let known = true;
  for (const o of await db.select().from(orders).orderBy(asc(orders.id))) {
    const rows = await withBoxes(db, await db.select().from(orderItems).where(eq(orderItems.orderId, o.id)).orderBy(asc(orderItems.id)));
    const boxes = links.filter((l) => l.orderId === o.id).map((l) => l.packageId);
    const lines = foldRepeats(rows);
    const split = rows.some((x) => x.boxes.length || isSplit(x.raw, o.id));
    const own = (ids: string[]) => units.filter((u) => ids.includes(u.orderItemId) && !u.surplus);
    for (const key of new Set(lines.map((l) => nameKey(l.name)))) {
      const mine = lines.filter((l) => nameKey(l.name) === key);
      const want = mine.reduce((n, l) => n + (l.cancelled || o.status === "已取消" ? 0 : l.quantity), 0);
      const have = own(rows.filter((x) => nameKey(x.name) === key).map((x) => x.id));
      must(have.length === want, "① 件数和库存对不上", () => `「${key}」买了 ${want} 件，库存 ${have.length} 件`);
      if (o.status === "已取消") continue;
      // 分好的几件，库存里就在那个包裹
      const put = new Map<string, number>();
      for (const b of mine.flatMap((l) => (l.cancelled ? [] : rows.filter((x) => x.id === l.id || l.repeats.includes(x.id)))).flatMap((x) => x.boxes)) if (stage.get(b.packageId) !== "cancelled") put.set(b.packageId, (put.get(b.packageId) ?? 0) + b.quantity);
      for (const [p, n] of put) {
        const here = have.filter((u) => u.packageId === p).length;
        must(here >= n, "分在包裹里的件，库存没算在那个包裹", () => `「${key}」分了 ${n} 件，库存在那里的 ${here} 件`);
      }
      // 分过的单，没分到那个包裹、却算在里面的，只能是到过手、上架、卖出的
      if (split) for (const p of new Set(have.map((u) => u.packageId))) {
        const inside = p ? have.filter((u) => u.packageId === p) : [];
        must(inside.length - (put.get(p!) ?? 0) <= inside.filter(staysPut).length, "没选包裹的货，算到了一个包裹里", () => `「${key}」在 ${p} 里有 ${inside.length} 件，分了 ${put.get(p!) ?? 0} 件`);
      }
    }
    for (const l of lines) {
      const put = rows.filter((x) => x.id === l.id || l.repeats.includes(x.id)).flatMap((x) => x.boxes);
      const n = put.reduce((s, b) => s + b.quantity, 0);
      must(l.cancelled || n <= l.quantity, "② 分配比买的多", () => `「${l.name}」买了 ${l.quantity} 件，分了 ${n} 件`);
      must(put.every((b) => boxes.includes(b.packageId)), "③ 分到了不在这一单上的包裹", () => `「${l.name}」`);
    }
    const mine = own(rows.map((x) => x.id));
    // 货在哪：选了包裹的跟着包裹；没选的，没分过的单按最慢的包裹算，分过的算在途，原来就在手的还在手
    const signed = /已签收|已完成/.test(o.status);
    const slow = split ? null : slowestPlace(boxes.filter((b) => stage.get(b) !== "cancelled").map((b) => placeOfStage(stage.get(b))));
    for (const u of mine) {
      const want = u.packageId ? placeOfStage(stage.get(u.packageId)) : (slow ?? (signed || (split && u.place === "inhand" && w.inhand.has(u.id)) ? "inhand" : "transit"));
      must(u.place === want, u.packageId ? "件的位置和包裹不一样" : split ? "没选包裹的货，位置不对" : "没分过的单，货的位置不对", () => `${u.id} 该是 ${want}，写着 ${u.place}（订单${o.status}，包裹 ${boxes.map((b) => stage.get(b)).join("、")}）`);
    }
    if (o.amount != null && mine.length) paidCents += Math.round(Number(o.amount) * 100);
    else if (mine.some((u) => u.itemCostCny == null)) known = false;
    else paidCents += Math.round(lines.reduce((n, l) => n + Number(l.unitPrice ?? l.lent ?? 0) * (l.cancelled ? 0 : l.quantity), 0) * 100);
    itemCents += mine.reduce((n, u) => n + Math.round(Number(u.itemCostCny ?? 0) * 100), 0);
    const again = await statusNow(o.id);
    must(again === o.status, "状态再算一遍不一样", () => `${o.status} → ${again}`);
    const v = await viewOf(o.id);
    must(v.parcels.length === boxes.length && v.items.length === lines.length, "⑦ 「包裹和商品」少列了", () => `包裹 ${v.parcels.length}/${boxes.length}，商品 ${v.items.length}/${lines.length}`);
  }
  if (known) must(itemCents === paidCents, "⑤ 件的商品成本加起来不等于实付", () => `件 ${itemCents / 100}，实付 ${paidCents / 100}`);
  // 费用：包裹上的分给里面的件；里面一件都没有的先不分
  const orderOf = new Map((await db.select({ id: orderItems.id, orderId: orderItems.orderId }).from(orderItems)).map((i) => [i.id, i.orderId]));
  const live = units.filter((u) => !u.surplus);
  const owed = costs.reduce((n, c) => {
    const holds = c.scopeType === "unit" ? units.some((u) => u.id === c.scopeId) : live.some((u) => u.packageId === c.scopeId || (u.packageId == null && links.some((l) => l.packageId === c.scopeId && l.orderId === orderOf.get(u.orderItemId))));
    return holds ? n + Math.round(Number(c.amount) * 100) : n;
  }, 0);
  const fees = live.reduce((n, u) => n + Math.round(Number(u.feesCny) * 100), 0);
  must(fees === owed, "⑤ 件摊到的费用加起来不等于记的费用", () => `件 ${fees / 100}，记的 ${owed / 100}`);
  for (const c of costs) if (c.scopeType === "unit") must(units.some((u) => u.id === c.scopeId), "单件费用挂的那件没了", () => c.scopeId);
  for (const [id, state] of w.used) {
    const u = units.find((x) => x.id === id);
    must(Boolean(u) && u!.saleState === state, "⑥ 卖出、上架过的件不对", () => `${id} 该是 ${state}，现在 ${u?.saleState ?? "没了"}`);
    // 卖了又取消的，件数改少时可以算多出来的；正卖着、上架着的不行
    must(state === "unlisted" || !u!.surplus, "⑥ 卖出、上架着的件成了多出来的", () => id);
  }
  for (const u of live) if (u.place === "inhand") w.inhand.add(u.id);
  else if (!w.merging) w.inhand.delete(u.id);
  // ⑦ 照打开时的样子存回去
  for (const o of await db.select({ id: orders.id }).from(orders)) {
    const before = await picture(true);
    await done("PUT", `/api/orders/${o.id}/parcels`, asIs(await viewOf(o.id)));
    alike("⑦ 照原样存回去变了", await picture(true), before);
  }
}

const boxesOf = async (id: string) => (await db.select({ id: packages.id, no: packages.trackingNo, stage: packages.stage }).from(orderPackages).innerJoin(packages, eq(packages.id, orderPackages.packageId)).where(eq(orderPackages.orderId, id)).orderBy(asc(orderPackages.createdAt), asc(packages.id)));
const newNo = (w: World) => `JD98000${String(++w.numbers).padStart(5, "0")}`;
const trashIds = async () => ((await done("GET", "/api/trash"))!.items as { id: string }[]).map((t) => t.id);

const brief = (v: ParcelsView) => JSON.stringify([v.items.map((i) => `${i.id} ${i.name} ×${i.quantity}`), v.parcels.map((p) => [p.id, p.stage, ...p.items.map((s) => `${s.itemId} ×${s.quantity}`)])]);

/** 「包裹和商品」里随便改几处再存 */
async function save(w: World): Promise<string> {
  const { r } = w;
  const v = await viewOf(w.id);
  const said: string[] = [];
  const body: ParcelsIn = asIs(v);
  const amount = new Map(v.items.filter((i) => !i.cancelled).map((i) => [i.id, i.quantity]));
  if (r.chance(0.35) && amount.size) {
    const id = r.pick([...amount.keys()]);
    amount.set(id, r.int(1, 4));
    body.counts = [{ itemId: id, quantity: amount.get(id)! }];
    said.push(`件数改成 ${amount.get(id)}`);
  }
  if (r.chance(0.2)) {
    const name = NAMES.find((x) => !v.items.some((i) => nameKey(i.name) === nameKey(x)));
    if (name) {
      body.newItems = [{ key: "new1", name, quantity: r.int(1, 2), unitPrice: r.pick([null, "150"]) }];
      amount.set("new1", body.newItems[0]!.quantity);
      said.push("补商品");
    }
  }
  if (v.parcels.length < 5 && r.chance(0.4)) {
    const trackingNo = r.chance(0.6) ? newNo(w) : undefined;
    body.parcels.push({ trackingNo, items: [] });
    said.push(trackingNo ? "加包裹" : "加待填单号的包裹");
  }
  if (r.chance(0.7)) {
    said.push("重新分");
    for (const p of body.parcels) p.items = [];
    for (const [itemId, n] of amount) {
      let left = n;
      for (const p of r.chance(0.5) ? body.parcels : [...body.parcels].reverse()) if (left && r.chance(0.6)) {
        const quantity = r.int(1, left);
        p.items.push({ itemId, quantity });
        left -= quantity;
      }
    }
  } else {
    // 没重新分的，件数少了就从后面的包裹里拿掉
    for (const [itemId, n] of amount) {
      let left = n;
      for (const p of body.parcels) p.items = p.items.flatMap((s) => {
        if (s.itemId !== itemId) return [s];
        const quantity = Math.min(s.quantity, left);
        left -= quantity;
        return quantity ? [{ ...s, quantity }] : [];
      });
    }
  }
  if (r.chance(0.3) && v.items.length) {
    body.prices = [{ itemId: r.pick(v.items).id, unitPrice: r.pick([null, "80", "120", "333.33"]) }];
    said.push(`改价 ${body.prices[0]!.unitPrice}`);
  }
  if (r.chance(0.2)) {
    body.amount = r.pick([null, "500", "999.99", "100.01"]);
    said.push(`实付 ${body.amount}`);
  }
  const was = await picture(true);
  const items = await bought(w.id);
  const saved = await done("PUT", `/api/orders/${w.id}/parcels`, body, /件上架、卖出或出库了|有同名的另一样，价格不能清空/);
  if (!saved) {
    alike("没存上，却留下了改动", await picture(true), was);
    return `存（${said.join("、")}）没让`;
  }
  // 存成什么样，和要的一样
  const now = saved.view as ParcelsView;
  const named = new Map([...v.items.map((i) => [i.id, i.name] as const), ["new1", body.newItems?.[0]?.name ?? ""] as const]);
  if (now.parcels.length > 1) {
    const nameOf = new Map(now.items.map((i) => [i.id, i.name]));
    const units = await db.select({ name: orderItems.name, packageId: stockUnits.packageId, state: stockUnits.saleState }).from(stockUnits).innerJoin(orderItems, eq(orderItems.id, stockUnits.orderItemId));
    for (const [i, p] of now.parcels.entries()) for (const name of new Set([...nameOf.values(), ...named.values()])) {
      const [got, asked] = [p.items.map((s) => [nameOf.get(s.itemId), s.quantity] as const), (body.parcels[i]?.items ?? []).map((s) => [named.get(s.itemId), s.quantity] as const)].map((list) => list.reduce((n, [x, q]) => (x === name ? n + q : n), 0)) as [number, number];
      // 上架、卖出的件拿出来了也留在原处，所以可以多出这几件
      const stay = units.filter((u) => u.name === name && u.packageId === p.id && u.state !== "unlisted").length;
      must(got >= asked && got - asked <= stay, "存完分的和要的不一样", () => `第 ${i + 1} 个包裹的「${name}」要 ${asked} 件，写着 ${got} 件\n    改之前 ${brief(v)}\n    存 ${JSON.stringify(body)}\n    存完 ${brief(now)}\n    件 ${was.件.join("\n       ")}`);
    }
  }
  const want = { ...items };
  for (const c of body.counts ?? []) {
    const key = nameKey(named.get(c.itemId)!);
    want[key] = want[key]! - v.items.find((i) => i.id === c.itemId)!.quantity + c.quantity;
  }
  for (const n of body.newItems ?? []) want[nameKey(n.name)] = n.quantity;
  alike("存完每样的件数和要的不一样", await bought(w.id), Object.fromEntries(Object.entries(want).sort()));
  return `存（${said.join("、") || "没改"}）`;
}

/** 旧的「商品分配」：按每一行自己的件数限，读重了的几行里各是各的 */
async function allocate(w: World): Promise<string> {
  const { r } = w;
  const v = await viewOf(w.id);
  const own = new Map((await db.select({ id: orderItems.id, quantity: orderItems.quantity }).from(orderItems)).map((i) => [i.id, i.quantity]));
  const list = v.items.filter((i) => !i.cancelled).flatMap((i) => {
    let left = own.get(i.id)!;
    return v.parcels.flatMap((p) => {
      const quantity = left && r.chance(0.5) ? r.int(1, left) : 0;
      left -= quantity;
      return quantity ? [{ orderItemId: i.id, packageId: p.id, quantity }] : [];
    });
  });
  await done("PUT", `/api/orders/${w.id}/allocations`, { allocations: list }, /无法分配/);
  return `商品分配 ${list.length} 行`;
}

const free = async (w: World) => {
  await ensureStock(db);
  const ids = new Set((await db.select({ id: orderItems.id }).from(orderItems).where(eq(orderItems.orderId, w.id))).map((i) => i.id));
  return (await db.select().from(stockUnits).orderBy(stockUnits.orderItemId, stockUnits.seq)).filter((u) => ids.has(u.orderItemId) && u.saleState === "unlisted" && !u.surplus);
};

async function letter(w: World): Promise<string> {
  const { r } = w;
  const boxes = await boxesOf(w.id);
  const old = boxes.filter((b) => b.no);
  const track = old.length && r.chance(0.4) ? r.pick(old).no! : boxes.length < 5 ? newNo(w) : null;
  if (!track) return "信（不发）";
  const items = (await viewOf(w.id)).items.filter((i) => !i.cancelled && r.chance(0.5)).map((i) => ({ name: i.name, quantity: r.int(1, i.quantity) }));
  const kind = r.pick(["已发货", "正在派送", "已送达"]);
  const before = await bought(w.id);
  const was = new Map((await db.select().from(orderItemAllocations)).map((a) => [`${a.orderItemId} ${a.packageId}`, a.quantity]));
  const human = Number((await texts("SELECT count(*)::text x FROM audit_logs WHERE action = 'order.allocations_replace' OR (action = 'order.parcels' AND diff->'assigned' = 'true'::jsonb)"))[0]) > 0;
  w.letters += 1;
  const input = {
    source: "qq_mail", externalId: `f${w.letters}`, receivedAt: new Date(Date.UTC(2026, 11, 5, 0, w.letters)), subject: `${kind}：“DEMO”`, sender: "shipment-tracking@amazon.co.jp",
    rawText: `amazon.co.jp\n订单编号 ${NO}\n${items.map((i) => `* ${i.name}\n数量: ${i.quantity}\n`).join("\n")}\n运单号: ${track}\n`,
  };
  const rec = await upsertSourceRecord(db, input);
  const run = async () => {
    const x = await processSourceRecord(db, rec.record.id);
    must(x.ok, "信没处理成", () => JSON.stringify(x));
  };
  await run();
  alike("来一封发货信，件数变了", await bought(w.id), before);
  if (human) for (const [k, q] of was) must((await db.select().from(orderItemAllocations)).some((a) => `${a.orderItemId} ${a.packageId}` === k && a.quantity === q), "人分过的，信改了", () => k);
  must((await boxesOf(w.id)).filter((b) => b.no === track).length === 1, "信里的单号没挂上，或者挂了两个", () => track);
  // 同一封再读一遍，什么都不变
  const once = await picture();
  await db.update(sourceRecords).set({ processStatus: "pending" }).where(eq(sourceRecords.id, rec.record.id));
  await run();
  alike("同一封信再读一遍变了", await picture(), once);
  return `信（${kind}，${boxes.some((b) => b.no === track) ? "已有的单号" : "新单号"}，${items.length} 样）`;
}

/** 录重了一张：合掉，有时候合着再改几处，然后恢复 */
async function mergeAndBack(w: World): Promise<string> {
  const { r } = w;
  const [twin] = await db.insert(orders).values({ platform: "亚马逊", orderNo: NO, mergeKey: `亚马逊｜${NO}`, status: "运输中", currency: "CNY", amount: r.pick([null, "700"]) }).returning();
  const view = await viewOf(w.id);
  await db.insert(orderItems).values(Array.from({ length: r.int(1, 2) }, (_, i) => ({ orderId: twin!.id, name: i || r.chance(0.3) ? r.pick(NAMES) : r.pick(view.items).name, quantity: r.int(1, 3), unitPrice: r.pick([null, "90"]) })));
  const own = await boxesOf(w.id);
  const no = own.some((b) => b.no) && r.chance(0.5) ? own.find((b) => b.no)!.no! : newNo(w);
  const [box] = await db.insert(packages).values({ carrier: "京东", trackingNo: no, stage: "in_transit" }).returning();
  await db.insert(orderPackages).values({ orderId: twin!.id, packageId: box!.id });
  await refreshOrderStatus(db, twin!.id);
  await check(w);
  const before = await picture();
  const had = new Set(await trashIds());
  const [keep, drop] = r.chance(0.7) ? [w.id, twin!.id] : [twin!.id, w.id];
  const itemsFrom = r.chance(0.7) ? w.id : twin!.id;
  const merged = await done("POST", "/api/orders/merge", { keepId: keep, dropIds: [drop], itemsFrom }, /没有合并|放不下|先/);
  const said = [`合并（留${keep === w.id ? "原来的" : "录重的"}，件数照${itemsFrom === w.id ? "原来的" : "录重的"}）`];
  if (merged) {
    w.merging = true;
    await check(w);
    const real = w.id;
    w.id = keep;
    let touched = false;
    while (r.chance(0.4)) {
      touched = true;
      said.push(r.chance(0.7) ? await save(w) : await letter(w));
      await check(w);
    }
    w.id = real;
    const ids = (await trashIds()).filter((x) => !had.has(x));
    const back = (await done("POST", "/api/trash/restore", { ids }))!;
    must(!(back.failed as unknown[]).length, "合掉的单恢复不了", () => JSON.stringify(back.failed));
    said.push("恢复");
    if (!touched) alike("合并再恢复，和原来不一样", await picture(), before);
    await check(w);
    w.merging = false;
  } else said.push("没让合");
  // 录重的那张删掉，接着做别的
  const boxes = await boxesOf(twin!.id);
  const now = new Set(await trashIds());
  const gone = await done("POST", "/api/shipments/delete", { items: boxes.length ? boxes.map((b) => ({ orderId: twin!.id, packageId: b.id })) : [{ orderId: twin!.id }] }, IN_USE);
  if (!gone) throw new Stop(said.join("，"));
  await done("POST", "/api/trash/purge", { ids: (await trashIds()).filter((x) => !now.has(x)) });
  return said.join("，");
}
const IN_USE = /上架|卖出|出库/;
/** 这一轮做到这里就够了，不是错 */
class Stop extends Error {}

const ACTIONS: Record<string, [weight: number, run: (w: World) => Promise<string | null>]> = {
  存: [8, save],
  分配: [2, allocate],
  删包裹: [3, async (w) => {
    const boxes = await boxesOf(w.id);
    if (boxes.length < 2) return null;
    const [was, before, had] = [await bought(w.id), await picture(), new Set(await trashIds())];
    const n = w.r.int(0, boxes.length - 1);
    if (!(await done("POST", "/api/shipments/delete", { items: [{ orderId: w.id, packageId: boxes[n]!.id }] }, IN_USE))) {
      alike("没让删，却留下了改动", await picture(), before);
      return `删第 ${n + 1} 个包裹没让`;
    }
    alike("删一个包裹，件数变了", await bought(w.id), was);
    w.trash.push(...(await trashIds()).filter((x) => !had.has(x)));
    if (w.r.chance(0.5)) return `删第 ${n + 1} 个包裹`;
    await check(w);
    await bringBack(w, [w.trash.pop()!]);
    alike("删了马上恢复，和原来不一样", await picture(), before);
    return `删第 ${n + 1} 个包裹又恢复`;
  }],
  恢复: [3, async (w) => {
    if (!w.trash.length) return null;
    const was = await bought(w.id);
    const ids = w.r.chance(0.5) ? w.trash.splice(0) : w.trash.splice(w.r.int(0, w.trash.length - 1), 1);
    await bringBack(w, ids);
    alike("恢复包裹，件数变了", await bought(w.id), was);
    return `恢复 ${ids.length} 个包裹`;
  }],
  解绑: [1, async (w) => {
    const boxes = await boxesOf(w.id);
    if (!boxes.length) return null;
    const was = await bought(w.id);
    const n = w.r.int(0, boxes.length - 1);
    const r = await done("DELETE", `/api/orders/${w.id}/packages/${boxes[n]!.id}`, undefined, /记过税费或转运费|没有解绑/);
    alike("解绑一个包裹，件数变了", await bought(w.id), was);
    return `解绑第 ${n + 1} 个包裹${r ? "" : "没让"}`;
  }],
  上架: [2, async (w) => {
    const u = (await free(w)).at(0);
    if (!u) return null;
    await done("POST", "/api/stock/list", { channelIds: [channelId], unitIds: [u.id], price: "300" });
    w.used.set(u.id, "listed");
    return "上架 1 件";
  }],
  卖出: [3, async (w) => {
    const list = await free(w);
    if (!list.length) return null;
    const u = w.r.pick(list);
    await done("POST", "/api/sales", { channelId, unitIds: [u.id], price: "300" });
    w.used.set(u.id, "sold");
    return "卖出 1 件";
  }],
  取消卖出: [1, async (w) => {
    const sales = ((await done("GET", "/api/sales?size=100"))!.sales as SaleView[]).filter((s) => s.status === "expected");
    if (!sales.length) return null;
    const s = w.r.pick(sales);
    const sold = await texts(`SELECT stock_unit_id::text x FROM sale_lines WHERE sale_id = '${s.id}'`);
    await done("POST", `/api/sales/${s.id}/cancel`, {});
    for (const id of sold) w.used.set(id, "unlisted");
    return "取消卖出";
  }],
  签收: [2, async (w) => {
    const boxes = (await boxesOf(w.id)).filter((b) => b.stage !== "delivered");
    if (!boxes.length) return null;
    await done("POST", `/api/packages/${w.r.pick(boxes).id}/complete`, {});
    return "一个包裹签收";
  }],
  来信: [3, letter],
  合并: [1.5, mergeAndBack],
  记费用: [2, async (w) => {
    const boxes = await boxesOf(w.id);
    const units = await free(w);
    const body = { kind: w.r.pick(["import_tax", "forwarding_fee"]), amount: w.r.pick(["10", "33.33", "100"]), currency: "CNY", paidDay: "2026-12-03" };
    if (boxes.length && w.r.chance(0.8)) {
      await done("POST", `/api/packages/${w.r.pick(boxes).id}/costs`, body);
      return `包裹记${body.kind} ${body.amount}`;
    }
    if (!units.length) return null;
    await done("POST", `/api/stock/units/${w.r.pick(units).id}/costs`, { ...body, kind: "other" });
    return `单件记费用 ${body.amount}`;
  }],
};
async function bringBack(w: World, ids: string[]) {
  const r = (await done("POST", "/api/trash/restore", { ids }))!;
  must(!(r.failed as unknown[]).length, "包裹恢复不了", () => JSON.stringify(r.failed));
}

async function round(seed: number, log: string[]) {
  await client.exec(`TRUNCATE orders, packages, cost_entries, sales, listings, deleted_shipments, audit_logs, source_records, review_items, consolidations CASCADE; UPDATE fuzz_seed SET n = ${seed}; ALTER SEQUENCE fuzz_seq RESTART`);
  const r = dice(seed);
  const [o] = await db.insert(orders).values({ platform: "Amazon.co.jp", orderNo: NO, mergeKey: `Amazon.co.jp｜${NO}`, status: "运输中", currency: "CNY", amount: r.pick([null, "1000", "1000", "88.88"]) }).returning();
  const w: World = { r, id: o!.id, letters: 0, numbers: 0, used: new Map(), trash: [], inhand: new Set(), merging: false };
  // 大多是几样不同的商品；有时有同名的两行（读重了，或者分开买的）
  const names = NAMES.slice(0, r.int(1, 3));
  if (r.chance(0.2)) names.push(names[0]!);
  await db.insert(orderItems).values(names.map((name) => ({ orderId: w.id, name, quantity: r.int(1, 3), unitPrice: r.pick([null, "100", "200"]) })));
  for (let i = r.int(1, 3); i > 0; i--) {
    const [p] = await db.insert(packages).values({ carrier: "京东", trackingNo: newNo(w), stage: r.pick(["in_transit", "in_transit", "delivered"]) }).returning();
    await db.insert(orderPackages).values({ orderId: w.id, packageId: p!.id, createdAt: new Date(Date.UTC(2026, 11, 2, 0, i)) });
  }
  await refreshOrderStatus(db, w.id);
  log.push(`开始（${names.length} 行商品，${(await boxesOf(w.id)).length} 个包裹）`);
  await check(w);
  const bag = Object.entries(ACTIONS).flatMap(([name, [weight]]) => Array.from({ length: weight * 2 }, () => name));
  for (let i = 0; i < STEPS; i++) {
    const name = r.pick(bag);
    log.push(`${name}…`);
    const said = await ACTIONS[name]![1](w);
    if (said === null) {
      log.pop();
      continue;
    }
    log[log.length - 1] = said;
    await check(w);
  }
  // 还在「最近删除」里的，最后都恢复：删了以后又做过别的，最容易对不上
  if (!w.trash.length) return;
  log.push(`最后恢复 ${w.trash.length} 个包裹`);
  const was = await bought(w.id);
  await bringBack(w, w.trash);
  alike("恢复包裹，件数变了", await bought(w.id), was);
  await check(w);
}

it(`随机做 ${ROUNDS} 轮，每轮 ${STEPS} 步`, async () => {
  const wrong = new Map<string, { n: number; first: string }>();
  for (let seed = FROM; seed < FROM + ROUNDS; seed++) {
    const log: string[] = [];
    try {
      await round(seed, log);
    } catch (err) {
      if (err instanceof Stop) continue;
      const kind = err instanceof Wrong ? err.kind : `程序出错：${(err as Error).message.slice(0, 120)}`;
      const seen = wrong.get(kind);
      if (seen) seen.n++;
      else wrong.set(kind, { n: 1, first: `种子 ${seed}：${log.join(" → ")}\n    ${(err as Error).message}${err instanceof Wrong ? "" : `\n${(err as Error).stack}`}` });
    }
  }
  expect([...wrong].map(([kind, x]) => `${kind}（${x.n} 轮）最先是${x.first}`).join("\n\n")).toBe("");
}, 900_000);

