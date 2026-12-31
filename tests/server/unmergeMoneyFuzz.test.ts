/**
 * 合并过的单再拆开，钱不能少、不能留错单：随机造几张同号的单（有的共用一个包裹），记运费、退款（货退没退回去都有），
 * 合并，合着时改件数、再记几笔、删几笔，然后一张张拆开，有时候永久删除一张，每一步都看钱。数据全是编的。
 *
 * 规矩：
 * - 记在件上的退款、费用跟着那件走：拆出去的那张带走自己的，还合着的都在保留的单上，没有一笔挂在没了的件上。
 * - 记在包裹上的费用：拆出去的那张，自己的包裹上还是合并前那几笔。
 * - 每拆一次，几张加起来的费用不比拆之前少。
 * - 件数没改过的，每拆一次，退回商家的还是退回商家，不变回库存。
 * - 都拆开了，每张的实付、成本和合并前一样（合着时记的、删的另算）；件数没改过的，每一笔还在原来那一件上，退回商家的还是原来那件；几张的件数都没改过的，验货记号和记录也还在原来那件上。
 * - 永久删除的那张，它的钱从此算保留的单的。
 *
 * 「挤」的那种：只有一张单件数多，合并时件数照它的，别的单只有一两件、件件动过。它先拆走，剩下的就坐不下了。
 *
 * 再有一种：同样几个包裹，一张单全没填单号，一张单都有单号，各写了一部分，合并后每个单号上该是它自己的那几笔（见 blanks）。
 *
 * 已知的一种还没改（很少见，如「挤」的种子 9237，9001–9300 里只有这一轮）：标过验货的件，合着时退回了商家、又被对账去掉，
 * 拆开时照操作记录重新建一件，退回商家和退款都在，验货记号和它的记录没跟回来。钱没错。
 *
 * 每一轮只由种子决定，失败时报种子：UNMERGE_SEED=123 npx vitest run tests/server/unmergeMoneyFuzz.test.ts。多跑几轮：UNMERGE_ROUNDS=300（从 UNMERGE_FROM 开始）
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { sql } from "drizzle-orm";
import { createMemoryDb, type AppDb } from "../../server/db/client.ts";
import { applyMigrations } from "../../server/db/migrate.ts";
import { costEntries, deletedShipments, events, orderItemAllocations, orderItems, orderPackages, orders, packageLegs, packages, salesChannels, stockUnits } from "../../server/db/schema.ts";
import { refreshOrderStatus } from "../../server/services/orders/lifecycle.ts";
import { ensureStock, reconcileStock } from "../../server/services/stock/reconcile.ts";
import { call } from "./googleFake.ts";

const ROUNDS = Number(process.env.UNMERGE_ROUNDS || 30);
const FROM = Number(process.env.UNMERGE_FROM || 1);
const ONLY = process.env.UNMERGE_SEED ? Number(process.env.UNMERGE_SEED) : null;
const NO = "250-9380001-1000001";
const NOS = [NO, `订单编号 ${NO}`, `Order # ${NO}`, `\u202b${NO}`];
const NAMES = ["DEMO 保温杯 480ml", "DEMO 折叠台灯 暖光"];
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
  clear = `truncate ${empty.join(", ")} cascade; delete from sales_channels where name_key = 'demo 渠道'`;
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
  const hex = (n: number) => Array.from({ length: n }, () => int(0, 15).toString(16)).join("");
  return {
    int, chance: (p: number) => next() < p, pick: <T>(list: readonly T[]): T => list[int(0, list.length - 1)]!,
    shuffle: <T>(list: readonly T[]): T[] => list.map((v) => [next(), v] as const).sort((x, y) => x[0] - y[0]).map((x) => x[1]),
    id: () => `${hex(8)}-${hex(4)}-4${hex(3)}-a${hex(3)}-${hex(12)}`,
  };
}

type Fee = typeof costEntries.$inferSelect;
type Unit = typeof stockUnits.$inferSelect;
const isBack = (f: Fee) => f.kind === "deposit_refund";
const sum = (list: readonly (string | number | null)[]) => Math.round(list.reduce<number>((n, x) => n + Number(x ?? 0), 0) * 100) / 100;

const tally = { 合了: 0, 没合: 0, 改过件数: 0, 拆开: 0, 永久删除: 0, 比过成本: 0 };
const crowded = { ...tally };
async function round(seed: number, tight = false): Promise<void> {
  const counts = tight ? crowded : tally;
  const r = rng(seed);
  await client.exec(clear);
  const log: string[] = [];
  const channelId = r.id();
  await db.insert(salesChannels).values({ id: channelId, name: "DEMO 渠道", nameKey: "demo 渠道" });
  const ids: string[] = [];
  /** 哪张单的商品、件、包裹 */
  const itemOf = new Map<string, string>();
  const boxesOf = new Map<string, string[]>();
  const noOf = new Map<string, string | null>();
  const split = new Set<string>();
  const name = (id: string | undefined) => (id ? `单${ids.indexOf(id)}` : "没有");
  const bad = (what: string, detail?: unknown) => new Error(`${what}（种子 ${seed}）\n    ${JSON.stringify(detail ?? null).slice(0, 900)}\n    ${log.join("\n    ")}`);
  const api = async (method: string, path: string, body?: object) => {
    const x = await call(db, method, path, body);
    if (x.status >= 200 && x.status < 300 && x.json?.ok !== false) return x.json;
    if (x.status === 400 || x.status === 409) return null;
    throw bad(`${method} ${path} 出错 ${x.status}`, x.text);
  };

  // —— 造单 ——
  const n = r.pick(tight ? [3, 3, 4] : [2, 2, 3, 3, 4]);
  /** 挤的那种：件数多的那张 */
  const big = tight ? r.int(0, n - 1) : -1;
  for (let i = 0; i < n; i++) {
    const id = r.id();
    ids.push(id);
    await db.insert(orders).values({ id, platform: "Amazon.co.jp", orderNo: NOS[i]!, mergeKey: `Amazon.co.jp｜${NOS[i]}`, currency: "CNY", amount: String(r.int(2, 6) * 100), createdAt: AT(i) });
    const items = (r.chance(0.7) ? [NAMES[0]!] : r.shuffle(NAMES).slice(0, r.pick([1, 2]))).map((x) => ({ id: r.id(), orderId: id, name: x, quantity: tight ? (i === big ? r.int(3, 5) : r.pick([1, 1, 2])) : r.int(1, 3) }));
    await db.insert(orderItems).values(items);
    for (const it of items) itemOf.set(it.id, id);
    const mine: string[] = [];
    const all = [...new Set([...boxesOf.values()].flat())];
    if (all.length && r.chance(0.35)) mine.push(r.pick(all));
    for (const box of mine) await db.insert(orderPackages).values({ orderId: id, packageId: box, createdAt: AT(i) });
    const nos = r.shuffle(["JD9380000001", "JD9380000001", "JD9380000002", null]);
    log.push(`单${i} [${items.map((x) => `${x.name.slice(5, 8)}×${x.quantity}`).join("、")}]${mine.length ? ` 和前面的共用包裹 ${mine[0]!.slice(0, 4)}` : ""}`);
    for (let k = r.pick([0, 1, 1, 1, 2]); k > 0; k--) {
      const no = nos.pop()!;
      const pid = r.id();
      const stage = r.pick(["in_transit", "in_transit", "delivered"]);
      await db.insert(packages).values({ id: pid, carrier: "京东", trackingNo: no, stage, createdAt: AT(i) });
      await db.insert(orderPackages).values({ orderId: id, packageId: pid, createdAt: AT(i) });
      const legs = r.int(1, 3);
      for (let s = 1; s <= legs; s++) await db.insert(packageLegs).values({ packageId: pid, seq: s, carrier: "京东", trackingNo: s === legs ? no : `DEMOLEG${i}${k}${s}`, stage: s === legs ? stage : "at_warehouse" });
      if (no && r.chance(0.4)) await db.insert(events).values({ objectType: "package", objectId: pid, occurredAt: AT(20), summary: `轨迹${i}` });
      const fees = r.pick([[], ["30"], ["30"], ["50"], ["30", "50"]]);
      for (const [f, amount] of fees.entries()) await db.insert(costEntries).values({ id: r.id(), kind: "forwarding_fee", scopeType: "package", scopeId: pid, amount, currency: "CNY", paidAt: AT(50), createdAt: AT(50 + f) });
      mine.push(pid);
      noOf.set(pid, no);
      log.push(`  包裹 ${pid.slice(0, 4)} ${no ?? "没单号"} ${stage} ${legs} 段，运费 ${fees.join("、") || "没有"}`);
    }
    boxesOf.set(id, mine);
    if (mine.length && r.chance(0.35)) for (const it of items) {
      let room = it.quantity;
      for (const packageId of mine) {
        const quantity = Math.min(room, r.int(0, 2));
        if (quantity < 1) continue;
        room -= quantity;
        split.add(id);
        await db.insert(orderItemAllocations).values({ orderItemId: it.id, packageId, quantity });
        log.push(`  ${it.name.slice(5, 8)} 分 ${quantity} 件到 ${packageId.slice(0, 4)}`);
      }
    }
    await refreshOrderStatus(db, id);
  }
  await ensureStock(db);

  // —— 钱现在是什么样 ——
  const read = async () => {
    await ensureStock(db);
    const units = (await db.select().from(stockUnits)).sort((a, b) => (a.orderItemId + a.seq < b.orderItemId + b.seq ? -1 : 1));
    const fees = await db.select().from(costEntries);
    const at = new Map((await db.select().from(orderItems)).map((i) => [i.id, i.orderId]));
    const links = await db.select().from(orderPackages);
    /** 只有这几个包裹，也只有它自己用 */
    const alone = (id: string, boxes: readonly string[]) => links.filter((l) => l.orderId === id || boxes.includes(l.packageId)).every((l) => l.orderId === id && boxes.includes(l.packageId));
    return { units, fees, alone, orderOf: (u: Unit) => at.get(u.orderItemId)!, orders: new Map((await db.select().from(orders)).map((o) => [o.id, o])) };
  };
  type Now = Awaited<ReturnType<typeof read>>;
  const unitFees = (now: Now, id: string) => {
    const mine = new Set(now.units.filter((u) => now.orderOf(u) === id).map((u) => u.id));
    return now.fees.filter((f) => f.scopeType === "unit" && mine.has(f.scopeId));
  };
  const costOf = (now: Now, id: string) => sum(now.units.filter((u) => now.orderOf(u) === id && !u.surplus).map((u) => u.costCny));
  const sentBack = (now: Now, id: string) => now.units.filter((u) => now.orderOf(u) === id && u.saleState === "written_off").length;
  /** 摊到货上的费用，不算退款 */
  const landed = (now: Now) => sum([...now.units.filter((u) => !u.surplus).map((u) => u.feesCny), ...now.fees.filter(isBack).map((f) => f.amount)]);
  const label = (now: Now, u: Unit) => `${name(now.orderOf(u))}第 ${u.seq} 件(${u.id.slice(0, 4)})`;

  /** 记在件上的每一笔是哪张单的 */
  const owner = new Map<string, string>();
  /** 每一件原来是哪张单的 */
  const born = new Map<string, string>();
  const whose = (now: Now, u: Unit) => born.get(u.id) ?? itemOf.get(u.orderItemId) ?? now.orderOf(u);
  /** 合着时又记的、删的，按单加减 */
  const later = new Map<string, number>();
  const book = async (now: Now, units: Unit[], amount: string, how: "refund" | "return" | "other", merged: boolean) => {
    const had = new Set((await db.select().from(costEntries)).map((f) => f.id));
    const on = now.orderOf(units[0]!);
    const done = how === "other"
      ? await api("POST", `/api/stock/units/${units[0]!.id}/costs`, { kind: "other", amount, currency: "CNY", paidDay: "2026-12-03" })
      : await api("POST", `/api/stock/refunds/${on}`, { amount, currency: "CNY", paidDay: "2026-12-03", unitIds: units.map((u) => u.id), back: how === "return" });
    log.push(`${merged ? "合着时" : "  "}${{ refund: "退款", return: "退货退款", other: "单独记" }[how]} ${amount}：${units.map((u) => label(now, u)).join("、")}${done ? "" : "，没记成"}`);
    if (!done) return;
    for (const f of await db.select().from(costEntries)) {
      if (had.has(f.id)) continue;
      const o = whose(now, units.find((u) => u.id === f.scopeId)!);
      owner.set(f.id, o);
      if (merged) later.set(o, (later.get(o) ?? 0) + Number(f.amount) * (isBack(f) ? -1 : 1));
    }
  };

  // —— 合并前：记几笔，上架几件 ——
  {
    const now = await read();
    for (const u of now.units) born.set(u.id, now.orderOf(u));
    for (const id of ids) {
      if (!r.chance(tight ? 0.95 : 0.65)) continue;
      const free = r.shuffle(now.units.filter((u) => now.orderOf(u) === id));
      for (let k = r.pick(tight ? [1, 2, 3] : [1, 1, 2]); k > 0 && free.length; k--) {
        const how = r.pick(["refund", "refund", "return", "return", "other", "list"] as const);
        const u = free.pop()!;
        if (how === "list") {
          await api("POST", "/api/stock/list", { unitIds: [u.id], price: "199", channelIds: [channelId] });
          log.push(`  上架 ${label(now, u)}`);
        } else await book(now, how !== "other" && free.length && r.chance(0.25) ? [u, free.pop()!] : [u], String(r.int(2, 9) * 2), how, false);
      }
    }
  }
  // 有几件标过验货：单独一套随机数，别的都和没有它时一样
  const marks = rng(seed + 9_000_000);
  for (const u of (await read()).units) {
    if (!marks.chance(0.2)) continue;
    const state = marks.pick(["need", "done"] as const);
    await api("POST", "/api/stock/check", { unitIds: [u.id], state });
    log.push(`  ${state === "done" ? "验过货" : "标着要验货"} ${name(born.get(u.id))}第 ${u.seq} 件(${u.id.slice(0, 4)})`);
  }
  const before = await read();
  const history = async () => new Map((await rowsOf<{ id: string; n: number }>("select stock_unit_id as id, count(*)::int as n from stock_moves where reason in ('验货完成', '标记需验货') group by 1")).map((r) => [r.id, r.n]));
  const checkedBefore = await history();

  // —— 合并 ——
  const line = r.shuffle(ids);
  // 挤的那种，件数多的那张多半不留着，头一个合进来
  if (tight && r.chance(0.9)) line.splice(0, n, line.find((x) => x !== ids[big])!, ids[big]!, ...line.filter((x) => x !== ids[big]).slice(1));
  const [keep, ...drops] = line as [string, ...string[]];
  const inside = new Set([keep]);
  /** 永久删除了的 */
  const gone = new Set<string>();
  for (const batch of r.chance(0.6) ? [drops] : drops.map((d) => [d])) {
    const itemsFrom = tight && batch.includes(ids[big]!) ? ids[big]! : r.pick([keep, ...batch]);
    const x = await call(db, "POST", "/api/orders/merge", { keepId: keep, dropIds: batch, itemsFrom });
    log.push(`${batch.map(name).join("、")} 合进 ${name(keep)}，件数照 ${name(itemsFrom)}：${x.status === 200 ? "合了" : x.text.slice(0, 60)}`);
    if (x.status === 409) continue;
    if (x.status !== 200) throw bad("合并出错", x.text);
    for (const d of batch) inside.add(d);
  }
  if (inside.size < 2) return void counts.没合++;
  counts.合了++;

  /** 件数改过的那几张 */
  const recounted = new Set<string>();
  /** 合着时又动几下 */
  const meddle = async () => {
    const now = await read();
    const mine = now.units.filter((u) => now.orderOf(u) === keep && !u.surplus);
    const what = r.pick(["count", "count", "count", "count", "refund", "return", "other", "remove"] as const);
    if (what === "count") {
      const view = (await api("GET", `/api/orders/${keep}/parcels`))!.view as { rowVersion: number; items: { id: string; name: string; quantity: number; cancelled?: boolean }[]; parcels: { id: string; items: { itemId: string; quantity: number }[] }[] };
      const it = r.pick(view.items.filter((i) => !i.cancelled));
      const quantity = r.pick([1, 2, 3, 4].filter((q) => q !== it.quantity && q <= it.quantity + 1));
      let left = quantity;
      const parcels = view.parcels.map((p) => ({ id: p.id, items: p.items.flatMap((s) => {
        const n = s.itemId === it.id ? Math.min(left, s.quantity) : s.quantity;
        if (s.itemId === it.id) left -= n;
        return n ? [{ itemId: s.itemId, quantity: n }] : [];
      }) }));
      const done = await api("PUT", `/api/orders/${keep}/parcels`, { expectedVersion: view.rowVersion, counts: [{ itemId: it.id, quantity }], parcels });
      log.push(`合着时 ${it.name.slice(5, 8)} 从 ${it.quantity} 件改成 ${quantity} 件${done ? "" : "，没改成"}`);
      if (!done) return;
      recounted.add(itemOf.get(it.id)!);
      counts.改过件数++;
    } else if (what === "remove") {
      const f = r.pick(now.fees.filter((x) => x.scopeType === "unit" && mine.some((u) => u.id === x.scopeId)));
      if (!f) return;
      await api("DELETE", `/api/costs/${f.id}`);
      const o = owner.get(f.id)!;
      later.set(o, (later.get(o) ?? 0) - Number(f.amount) * (isBack(f) ? -1 : 1));
      owner.delete(f.id);
      log.push(`合着时删掉 ${name(o)} 的一笔 ${Number(f.amount)}`);
    } else {
      const free = mine.filter((u) => u.saleState === "unlisted");
      if (free.length) await book(now, [r.pick(free)], String(r.int(2, 9) * 2), what, true);
    }
    await ensureStock(db);
  };
  for (let k = r.pick([0, 1, 1, 2, 3]); k > 0; k--) await meddle();

  // —— 每一步都要成立的 ——
  let last = await read();
  const check = async (when: string) => {
    const now = await read();
    const alive = new Map(now.units.map((u) => [u.id, u]));
    for (const f of now.fees.filter((x) => x.scopeType === "unit")) {
      const u = alive.get(f.scopeId);
      if (!u) throw bad(`${when}：有一笔挂在没了的件上`, f);
      const o = owner.get(f.id)!;
      const want = inside.has(o) ? keep : o;
      if (now.orderOf(u) !== want) throw bad(`${when}：记在件上的${isBack(f) ? "退款" : "费用"}留在别的单上`, { 金额: f.amount, 应在: name(want), 现在: name(now.orderOf(u)), 备注: f.note });
    }
    for (const id of owner.keys()) if (!now.fees.some((f) => f.id === id)) throw bad(`${when}：记在件上的少了一笔`, before.fees.find((f) => f.id === id));
    for (const id of ids) {
      if (inside.has(id) || gone.has(id)) continue;
      // 永久删除过一张的，它碰过的包裹定在保留的单上，别的单拆出来挂的可能是并进去的那个
      for (const box of gone.size ? [] : boxesOf.get(id)!) {
        const on = (n: Now) => n.fees.filter((f) => f.scopeId === box).map((f) => f.id).sort();
        const [had, has] = [on(before), on(now)];
        if (had.some((f) => !has.includes(f))) throw bad(`${when}：${boxesOf.get(id)!.some((b) => ids.some((o) => o !== id && inside.has(o) && boxesOf.get(o)!.includes(b))) ? "共用的" : "自己的"}包裹上少了运费`, { 单: name(id), 包裹: box.slice(0, 4), 原来: had.length, 现在: has.length });
      }
      if (now.orders.get(id)!.amount !== before.orders.get(id)!.amount) throw bad(`${when}：实付变了`, [before.orders.get(id)!.amount, now.orders.get(id)!.amount]);
      if (!recounted.has(id) && now.units.some((u) => now.orderOf(u) === id && u.surplus)) throw bad(`${when}：冒出多出来的件`, name(id));
    }
    // 分过包裹的，运费那个包裹里合并前就可能没货、没算进成本，拆开又回到那样：不比
    if (!split.size && landed(now) < landed(last) - 0.5) throw bad(`${when}：几张加起来的费用比拆之前少`, { 之前: landed(last), 现在: landed(now) });
    const returned = (n: Now) => n.units.filter((u) => u.saleState === "written_off").length;
    // 挤的那种，剩下的坐不下时，退回商家的先不算，都拆开了再看
    if (!tight && !recounted.size && returned(now) < returned(last)) throw bad(`${when}：退回商家的变回了库存`, { 之前: returned(last), 现在: returned(now) });
    if (await reconcileStock(db)) throw bad(`${when}：对完账再对还有变化`);
    last = now;
  };
  await check("合着");

  // —— 一张张拆开 ——
  const goods = new Map(ids.map((id) => [id, sentBack(before, id)]));
  for (let left = r.shuffle(drops.filter((d) => inside.has(d))).sort((a, b) => (tight ? Number(b === ids[big]) - Number(a === ids[big]) : 0)), stuck = 0; left.length; ) {
    const [d, ...rest] = left as [string, ...string[]];
    const [t] = (await db.select().from(deletedShipments)).filter((x) => x.orderId === d);
    if (r.chance(0.25)) {
      const x = await call(db, "POST", "/api/trash/purge", { ids: [t!.id] });
      log.push(`永久删除 ${name(d)}${x.status === 200 ? "" : "：没删成"}`);
      if (x.status !== 200 && x.status !== 409) throw bad("永久删除出错", x.text);
      if (x.status === 200) {
        left = rest;
        inside.delete(d);
        gone.add(d);
        for (const [f, o] of owner) if (o === d) owner.set(f, keep);
        for (const [u, o] of born) if (o === d) born.set(u, keep);
        counts.永久删除++;
        await check("永久删除一张后");
        continue;
      }
    }
    const x = await call(db, "POST", "/api/trash/restore", { ids: [t!.id] });
    if (x.status !== 200) throw bad("拆开出错", x.text);
    log.push(`拆出 ${name(d)}${x.json.failed.length ? "：要先拆别的" : ""}`);
    if (x.json.failed.length) {
      if (!/先恢复那一/.test(x.text) || ++stuck > left.length) throw bad("拆不开", x.text);
      left = [...rest, d];
      continue;
    }
    stuck = 0;
    left = rest;
    inside.delete(d);
    counts.拆开++;
    await check(`拆出 ${name(d)} 后`.replace(/单\d/, "一张"));
    if (left.length && r.chance(0.3)) {
      await meddle();
      last = await read();
      await check("拆出一张、又动过后");
    }
  }

  // —— 都拆开了 ——
  const now = await read();
  const checkedNow = await history();
  /** 合并前标过验货的，记号、记录还在不在 */
  const seen = (n: Now, id: string, lines: Map<string, number>) => before.units.filter((u) => before.orderOf(u) === id && (u.needsCheck || u.checkedAt)).map((was) => {
    const u = n.units.find((x) => x.orderItemId === was.orderItemId && x.seq === was.seq);
    return `第 ${was.seq} 件 ${u?.needsCheck ? "要验货" : ""}${u?.checkedAt?.toISOString() ?? ""} ${lines.get(u?.id ?? "") ?? 0} 条记录`;
  }).join("；");
  /** 合并前记着东西的那几件，现在是什么样：退回商家没有，记着哪几笔（合着时记的、删掉的不算） */
  const each = (n: Now, id: string) => before.units.filter((u) => before.orderOf(u) === id).flatMap((was) => {
    const fees = (x: Now, u?: Unit) => x.fees.filter((f) => f.scopeId === u?.id && owner.has(f.id) && before.fees.some((b) => b.id === f.id)).map((f) => `${Number(f.amount)}(${f.id.slice(0, 4)})`).sort().join("、");
    const back = was.saleState === "written_off";
    const u = n.units.find((x) => x.orderItemId === was.orderItemId && x.seq === was.seq);
    return back || fees(before, was) ? [`第 ${was.seq} 件${back && u?.saleState === "written_off" ? "（退回商家）" : ""} ${fees(n, u)}`] : [];
  });
  for (const id of ids) {
    // 永久删除过一张的，保留的单就多了它的件和钱，包裹也定下来了：只看别的几张
    if (gone.has(id) || (gone.size && id === keep)) continue;
    if (now.orders.get(id)!.amount !== before.orders.get(id)!.amount) throw bad("都拆开后：实付变了", name(id));
    if (!recounted.has(id) && !gone.size && each(before, id).join("；") !== each(now, id).join("；")) throw bad("都拆开后：不在原来那一件上", { 单: name(id), 原来: each(before, id), 现在: each(now, id) });
    if (!recounted.size && !gone.size && seen(before, id, checkedBefore) !== seen(now, id, checkedNow)) throw bad("都拆开后：验货记号不在原来那一件上", { 单: name(id), 原来: seen(before, id, checkedBefore), 现在: seen(now, id, checkedNow) });
    const [had, has] = [before, now].map((n) => n.fees.filter((f) => f.scopeType === "package").map((f) => `${f.id} ${f.scopeId}`).sort());
    if (!gone.size && JSON.stringify(had) !== JSON.stringify(has)) throw bad("都拆开后：包裹上的运费和合并前不一样", { had, has });
    // 件数改过、又分过包裹的：运费那个包裹里可能没货了；和件数改过的、永久删除了的单共用包裹的：运费照货值分，分到的跟着变。成本不比
    if (recounted.has(id) && split.has(id)) continue;
    if (gone.size && [before, now].some((n) => !n.alone(id, boxesOf.get(id)!))) continue;
    // 永久删除了的那张有同一个单号的包裹：是同一个包裹，它的运费归了这一张
    if ([...gone].some((g) => boxesOf.get(g)!.some((b) => noOf.get(b) && boxesOf.get(id)!.some((x) => noOf.get(x) === noOf.get(b))))) continue;
    if (ids.some((o) => o !== id && recounted.has(o) && boxesOf.get(o)!.some((b) => boxesOf.get(id)!.includes(b)))) continue;
    const [x, y] = [costOf(before, id) + (later.get(id) ?? 0), costOf(now, id)];
    if ([before, now].some((n) => n.units.some((u) => n.orderOf(u) === id && u.surplus))) continue;
    if (Math.abs(x - y) > 0.05) throw bad("都拆开后：成本和合并前不一样", { 单: name(id), 应该是: x, 现在: y, 退款: [sum(unitFees(before, id).map((f) => f.amount)), sum(unitFees(now, id).map((f) => f.amount))] });
    counts.比过成本++;
    if (!recounted.has(id) && sentBack(now, id) < goods.get(id)!) throw bad("都拆开后：退回商家的变回了库存", { 单: name(id), 原来: goods.get(id), 现在: sentBack(now, id) });
  }
}

const paired = { 配过: 0, 只有一种对法: 0, 说过分不清: 0 };
const KINDS = ["forwarding_fee", "import_tax"] as const;
/**
 * 真的有几个包裹：一张单全没填单号，一张单都填了，有一张可能漏录几个；快递、费用各写了一部分。
 * 哪个对哪个说得通，把所有对法都试一遍：分了商品的、都记着同一笔费用的只能是它；两家快递的、同一种费用记得不一样的不会是它。
 * 只有一种结果的，运费要正好是那样，不用说；有几种结果的，要是其中一种，哪个单号上的费用换一种对法就不是这样，要说一声。
 */
async function blanks(seed: number): Promise<void> {
  const r = rng(seed + 7_000_000);
  await client.exec(clear);
  const n = r.int(2, 4);
  const byGoods = r.chance(0.25);
  const real = Array.from({ length: n }, (_, i) => ({ no: `JD938000000${i + 1}`, name: `DEMO 第${i + 1}样`, quantity: r.int(1, 3), carrier: r.pick(["京东", "京东", "顺丰"]), fees: KINDS.map((_, k) => (r.chance(k ? 0.35 : 0.85) ? String((k ? 11 : 30) + i * 20) : null)) }));
  const short = r.chance(0.3) ? r.int(0, 1) : -1;
  const log = [byGoods ? "商品都分过" : "商品没分过"];
  /** seen = 这张单上录了的包裹：是真的第几个，写着哪家快递、哪几笔费用 */
  const made: { id: string; seen: { i: number; box: string; carrier: string | null; fees: (string | null)[] }[] }[] = [];
  for (const side of [0, 1] as const) {
    const id = r.id();
    await db.insert(orders).values({ id, platform: "Amazon.co.jp", orderNo: NOS[side]!, mergeKey: `Amazon.co.jp｜${NOS[side]}`, currency: "CNY", amount: "600", createdAt: AT(side) });
    const items = real.map((x) => ({ id: r.id(), orderId: id, name: x.name, quantity: x.quantity }));
    await db.insert(orderItems).values(items);
    const order = r.shuffle(real.map((_, i) => i)).slice(side === short ? 1 : 0);
    const seen = order.map((i) => ({ i, box: r.id(), carrier: r.chance(0.7) ? real[i]!.carrier : null, fees: real[i]!.fees.map((f) => (r.chance(side ? 0.5 : 0.8) ? f : null)) }));
    for (const [k, b] of seen.entries()) {
      const no = side ? real[b.i]!.no : null;
      await db.insert(packages).values({ id: b.box, carrier: b.carrier, trackingNo: no, stage: "in_transit", createdAt: AT(side + k * 2) });
      await db.insert(orderPackages).values({ orderId: id, packageId: b.box, createdAt: AT(side) });
      await db.insert(packageLegs).values({ packageId: b.box, seq: 1, carrier: b.carrier, trackingNo: no, stage: "in_transit" });
      if (byGoods) await db.insert(orderItemAllocations).values({ orderItemId: items[b.i]!.id, packageId: b.box, quantity: real[b.i]!.quantity });
      for (const [f, amount] of b.fees.entries()) if (amount) await db.insert(costEntries).values({ id: r.id(), kind: KINDS[f]!, scopeType: "package", scopeId: b.box, amount, currency: "CNY", paidAt: AT(50), createdAt: AT(50) });
    }
    log.push(`${side ? "有单号" : "没单号"}的那张，按录入先后：${seen.map((b) => `第${b.i + 1}个 ${b.carrier ?? "没写快递"} ${b.fees.filter(Boolean).join("+") || "没记"}`).join("、")}`);
    await refreshOrderStatus(db, id);
    made.push({ id, seen });
  }
  await ensureStock(db);
  const bad = (what: string, detail?: unknown) => new Error(`${what}（种子 ${seed}）\n    ${JSON.stringify(detail ?? null)}\n    ${log.join("\n    ")}`);

  // —— 说得通的对法，各自每个单号上该有哪几笔 ——
  type Seen = (typeof made)[number]["seen"][number];
  const [empty, known] = [made[0]!.seen, made[1]!.seen];
  const both = (x: Seen, q: Seen) => x.fees.some((f, k) => f && f === q.fees[k]);
  const fits = (x: Seen, q: Seen) => {
    if (byGoods || both(x, q)) return x.i === q.i;
    if ([...empty, ...known].some((y) => (known.includes(y) ? y !== q && both(x, y) : y !== x && both(y, q)))) return false;
    return (!x.carrier || !q.carrier || x.carrier === q.carrier) && !x.fees.some((f, k) => f && q.fees[k]);
  };
  const feesOf = (list: readonly (string | null)[]) => [...new Set(list.filter(Boolean))].sort().join("+");
  const ways = new Set<string>();
  const size = Math.min(empty.length, known.length);
  const tryAll = (at: number, used: ReadonlyMap<Seen, Seen>) => {
    if (used.size === size) return void ways.add(known.map((q) => feesOf([...q.fees, ...(used.get(q)?.fees ?? [])])).join(" | "));
    if (at === empty.length) return;
    for (const q of known) if (!used.has(q) && fits(empty[at]!, q)) tryAll(at + 1, new Map([...used, [q, empty[at]!]]));
    tryAll(at + 1, used);
  };
  tryAll(0, new Map());

  const dump = async () => JSON.stringify((await rowsOf<{ j: object }>("select to_jsonb(c) as j from cost_entries c")).map((x) => JSON.stringify(x.j)).sort());
  const before = await dump();
  const [keep, drop] = r.shuffle(made) as [(typeof made)[number], (typeof made)[number]];
  const x = await call(db, "POST", "/api/orders/merge", { keepId: keep.id, dropIds: [drop.id], itemsFrom: r.pick(made).id });
  if (x.status !== 200) throw bad("合并出错", x.text);
  const fees = await db.select().from(costEntries);
  const now = known.map((q) => fees.filter((f) => f.scopeId === q.box).map((f) => String(Number(f.amount))).sort().join("+")).join(" | ");
  if (!ways.has(now)) throw bad("运费对调了，或者多了少了", { 说得通的: [...ways], 现在: now });
  const said = (x.json.notes as string[]).some((s) => /看不出是哪个单号/.test(s));
  const doubt = known.filter((q, i) => now.split(" | ")[i] !== feesOf(q.fees) && [...ways].some((w) => w.split(" | ")[i] !== now.split(" | ")[i]));
  if (said !== doubt.length > 0) throw bad(said ? "认得出，却说分不清" : "分不清，却没说", { 说得通的: [...ways], 现在: now });
  const [t] = await db.select().from(deletedShipments);
  const back = await call(db, "POST", "/api/trash/restore", { ids: [t!.id] });
  if (back.status !== 200 || back.json.failed.length) throw bad("拆开出错", back.text);
  if ((await dump()) !== before) throw bad("拆开后费用和合并前不一样");
  paired.配过++;
  if (!said && ways.size < 2) paired.只有一种对法++;
  if (said) paired.说过分不清++;
}

const HALVES = [
  ["合并、合着时改件数、一张张拆开，钱不少、不留错单", (seed: number) => round(seed), tally],
  ["挤：件数多的那张先拆走，剩下的坐不下，钱也不少", (seed: number) => round(seed, true), crowded],
  ["几个没单号的包裹对几个单号，运费不对调", blanks, paired],
] as const;
describe("随机", () => {
  const seeds = ONLY != null ? [ONLY] : Array.from({ length: ROUNDS }, (_, i) => FROM + i);
  it.each(HALVES)(`%s，${seeds.length} 轮`, async (_, one, counts) => {
    const seen = new Map<string, { n: number; first: string }>();
    for (const seed of seeds) {
      await one(seed).catch((e: Error) => {
        const what = e.message.split("（种子")[0]!;
        if (!e.message.includes("（种子")) e.message += `（种子 ${seed}）${e.stack?.split("\n").slice(1, 5).join(" ")}`;
        const s = seen.get(what) ?? seen.set(what, { n: 0, first: e.message }).get(what)!;
        s.n++;
        if (e.message.length < s.first.length) s.first = e.message;
      });
    }
    const report = [...seen.values()].sort((a, b) => b.n - a.n).map((s) => `×${s.n} ${s.first}`);
    if (ONLY != null || process.env.UNMERGE_ROUNDS) console.log([JSON.stringify(counts), ...report].join("\n\n"));
    expect(report.join("\n\n")).toBe("");
    if (ONLY == null) expect(Math.min(...Object.values(counts)), "每种情形都碰到过").toBeGreaterThan(seeds.length / 10);
  }, 3_600_000);
});
