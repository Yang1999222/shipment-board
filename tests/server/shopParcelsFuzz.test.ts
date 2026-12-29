/**
 * 亚马逊的信里只有它自己的包裹编号（v3.13.0）：一单随机分一到三个包裹发，信随机来（先后打乱、重新识别、有的带单号、有的只写快递公司、有的没列商品、有的没有编号），
 * 人随机插手（先记了单、填单号、删包裹）。每走一步都核对：不多建，删了的不回来，单号和商品都在对的那个包裹里。单号、商品、信全是编的。
 *
 * 每一轮只由种子决定。平时只跑写死的几个，都是抓到过毛病的：多建、删了又回来、单号填错、东西装错、没分全。
 * 出错时打印种子和做过的步骤，单独重跑：
 *   SHOP_FUZZ_SEED=123 npx vitest run tests/server/shopParcelsFuzz.test.ts
 * 多跑：SHOP_FUZZ_ROUNDS=500（从 SHOP_FUZZ_FROM 开始，默认 1）。
 */
import { afterAll, beforeAll, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { asc, eq, sql } from "drizzle-orm";
import { createMemoryDb, type AppDb } from "../../server/db/client.ts";
import { applyMigrations } from "../../server/db/migrate.ts";
import { events, orderItemAllocations, orderItems, orderPackages, orders, packages, sourceRecords } from "../../server/db/schema.ts";
import { processSourceRecord } from "../../server/services/mailIngest/process.ts";
import { upsertSourceRecord } from "../../server/services/mailIngest/sourceStore.ts";
import { appendPackageEvent, correctPackageStage, createOrder, unlinkPackageFromOrder } from "../../server/services/orders.ts";
import { setPackageTracking } from "../../server/services/packageLegs.ts";
import { call } from "./googleFake.ts";

const env = (name: string) => (process.env[`SHOP_FUZZ_${name}`] ? Number(process.env[`SHOP_FUZZ_${name}`]) : undefined);
const CAUGHT = [3, 6, 24, 41, 45, 69, 98, 145];
const SEEDS = env("SEED") != null ? [env("SEED")!] : env("ROUNDS") ? Array.from({ length: env("ROUNDS")! }, (_, i) => (env("FROM") ?? 1) + i) : CAUGHT;

let db: AppDb;
let client: PGlite;
let n = 0;
beforeAll(async () => {
  process.env.FX_REFRESH = "0";
  ({ db, client } = await createMemoryDb());
  await applyMigrations(db);
}, 60_000);
afterAll(() => client.close());

const NO = "250-9600001-1000001";
const NAMES = ["DEMO 保温杯 480ml", "DEMO 折叠台灯 暖光", "DEMO 收纳盒 大号"];
const SUBJECT = { 确认: "已订购：“DEMO”", 发货: "已发货：“DEMO”", 派送: "配送途中：“DEMO”", 签收: "已送达：“DEMO”" } as const;
const ago = (days: number) => new Date(Date.now() - days * 24 * 3_600_000);
const numberOf = (i: number) => `JD960000010${i}`;
type Goods = Map<string, number>;
const text = (goods: Goods) => [...goods].map(([name, q]) => `${name.slice(5, 8)}×${q}`).sort().join("、");
const count = (goods: Iterable<number>) => [...goods].reduce((a, b) => a + b, 0);

/** 第 `shop` 个包裹的信（空的：信里没有编号）；`more`：快递单号、快递公司 */
async function mail(kind: keyof typeof SUBJECT, days: number, goods: Goods, shop?: number, more = ""): Promise<string> {
  const link = shop === undefined ? "" : `追踪包裹\n[https://www.amazon.co.jp/progress-tracker/package?_encoding=UTF8&orderId=${NO}&packageIndex=0&shipmentId=DEMOp${shop}&vt=NOTIFICATIONS]\n`;
  const r = await upsertSourceRecord(db, {
    source: "qq_mail", externalId: `f${++n}`, receivedAt: new Date(ago(days).getTime() + n * 1000), subject: SUBJECT[kind], sender: "shipment-tracking@amazon.co.jp",
    rawText: `amazon.co.jp\n订单编号 ${NO}\n${[...goods].map(([name, q]) => `* ${name}\n数量: ${q}\n900 JPY\n`).join("\n")}\n${link}${more}`,
  });
  await read(r.record.id);
  return r.record.id;
}
async function read(id: string) {
  await db.update(sourceRecords).set({ processStatus: "pending" }).where(eq(sourceRecords.id, id));
  const done = await processSourceRecord(db, id);
  expect(done, JSON.stringify(done)).toMatchObject({ ok: true });
}
const orderId = async () => (await db.select({ id: orders.id }).from(orders))[0]!.id;
const boxes = async () => (await db.select({ p: packages }).from(orderPackages).innerJoin(packages, eq(packages.id, orderPackages.packageId)).orderBy(asc(orderPackages.createdAt), asc(packages.id))).map((r) => r.p);
const inside = async (packageId: string): Promise<Goods> => new Map((await db.select({ name: orderItems.name, q: orderItemAllocations.quantity }).from(orderItemAllocations).innerJoin(orderItems, eq(orderItems.id, orderItemAllocations.orderItemId)).where(eq(orderItemAllocations.packageId, packageId))).map((r) => [r.name, r.q]));
/** 看板里的包裹是第几个：照信上记着的 */
async function whose(): Promise<Map<string, number>> {
  const rows = await db.select({ text: sourceRecords.rawText, box: sql<string | null>`${sourceRecords.processResult}->>'packageId'` }).from(sourceRecords);
  return new Map(rows.flatMap((r) => { const m = /shipmentId=DEMOp(\d)/.exec(r.text ?? ""); return m && r.box ? [[r.box, Number(m[1])] as const] : []; }));
}

async function round(seed: number): Promise<void> {
  let s = seed * 104729 + 7;
  const rnd = (k: number) => ((s = (s * 1103515245 + 12345) & 0x7fffffff), Math.floor((s / 0x7fffffff) * k) % k);
  const chance = (p: number) => rnd(1000) < p * 1000;
  const add = (goods: Goods, name: string, q: number) => goods.set(name, (goods.get(name) ?? 0) + q);

  /** 每个包裹里真正装的 */
  const truth = Array.from({ length: 1 + rnd(3) }, () => { const goods: Goods = new Map(); for (let i = 1 + rnd(2); i; i--) add(goods, NAMES[rnd(3)]!, 1); return goods; });
  const total: Goods = new Map();
  for (const goods of truth) for (const [name, q] of goods) add(total, name, q);
  const more = chance(0.25);
  if (more) add(total, NAMES[rnd(3)]!, 1);

  const sentDays = (i: number) => 12 - 3 * i;
  const withNumbers = chance(0.5);
  const carrier = chance(0.3) ? "Carrier: UPS\n" : "";
  type Letter = { kind: keyof typeof SUBJECT; i: number; days: number; goods: boolean; numbered: boolean };
  const letters = truth.flatMap((_, i): Letter[] => [
    { kind: "发货", i, days: sentDays(i), goods: true, numbered: withNumbers && chance(0.15) },
    ...(chance(0.6) ? [{ kind: "派送" as const, i, days: sentDays(i) - 2, goods: chance(0.7), numbered: withNumbers && chance(0.5) }] : []),
    ...(chance(0.4) ? [{ kind: "签收" as const, i, days: sentDays(i) - 2.5, goods: chance(0.7), numbered: withNumbers && chance(0.5) }] : []),
  ]).sort((a, b) => b.days - a.days);

  await client.exec("TRUNCATE orders, packages, source_records, audit_logs, events, consolidations, cost_entries, stock_units, sales, review_items, deleted_shipments CASCADE");
  /** 怎么开始的：确认信建的单；人记的单（没有包裹、加了一个还没单号的包裹、填了第 1 个的单号） */
  const start = (["mail", "mail", "bare", "waiting", "numbered"] as const)[rnd(5)]!;
  const oneBox = start === "waiting" || start === "numbered";
  if (!oneBox && chance(0.5)) for (let i = letters.length - 1; i > 0; i--) { const k = rnd(i + 1); [letters[i], letters[k]] = [letters[k]!, letters[i]!]; }
  const steps = [`${truth.map((goods, i) => `第 ${i + 1} 个 ${text(goods)}`).join("；")}${more ? "；还有没发的" : ""}。${{ mail: "确认信", bare: "人记的单", waiting: "人记的单，加了一个还没单号的包裹", numbered: "人记的单，填了第 1 个的单号" }[start]}${carrier ? "。信里写快递公司" : ""}`];
  if (start === "mail") await mail("确认", 13, total);
  else {
    await createOrder(db, { platform: "Amazon.co.jp", orderNo: NO, actor: "user", items: [...total].map(([name, quantity]) => ({ name, quantity })), ...(start === "numbered" ? { package: { carrier: "京东", trackingNo: numberOf(0), stage: "in_transit" } } : {}) });
    if (start === "waiting") await call(db, "POST", `/api/orders/${await orderId()}/packages`, { stage: "pending_ship", carrier: "" });
    expect(await boxes()).toHaveLength(oneBox ? 1 : 0);
    if (oneBox && chance(0.5)) {
      steps.push("人早就改成了运输中");
      await correctPackageStage(db, (await boxes())[0]!.id, { toStage: "in_transit", reason: "DEMO", actor: "user" });
      await db.update(events).set({ occurredAt: ago(16), receivedAt: ago(16) });
    }
  }

  const told = new Set<number>(start === "numbered" ? [0] : []);
  const gone = new Set<number>();
  const check = async (last = false) => {
    const bad = new Set<string>();
    const [list, known] = [await boxes(), await whose()];
    const numbers = list.flatMap((p) => p.trackingNo ?? []);
    if (new Set(numbers).size < numbers.length) bad.add("同一个单号挂了两个包裹");
    if (list.length > Math.max(told.size - gone.size, oneBox ? 1 : 0)) bad.add(`有 ${list.length} 个包裹，信里只说过 ${told.size} 个，删了 ${gone.size} 个`);
    if (last && !gone.size && list.length !== truth.length) bad.add(`最后有 ${list.length} 个包裹，应该是 ${truth.length} 个`);
    for (const p of list) {
      const numbered = p.trackingNo ? Number(p.trackingNo.slice(-1)) : undefined;
      const i = known.get(p.id) ?? numbered;
      if (i === undefined) continue;
      if (gone.has(i)) bad.add(`删掉的第 ${i + 1} 个又回来了`);
      // 装的一模一样、信里又没有编号的，填哪个都算对
      if (numbered !== undefined && text(truth[numbered]!) !== text(truth[i]!)) bad.add(`第 ${i + 1} 个包裹填成了第 ${numbered + 1} 个的单号`);
      const goods = await inside(p.id);
      for (const [name, q] of goods) if ((truth[i]!.get(name) ?? 0) < q) bad.add(`第 ${i + 1} 个包裹里多了 ${name}`);
      if (last && !gone.size && truth.length > 1 && list.length === truth.length && count(goods.values()) !== count(truth[i]!.values())) bad.add(`第 ${i + 1} 个包裹没分全`);
    }
    if (bad.size) throw new Error(`种子 ${seed}\n${steps.join("\n")}\n现在：${(await Promise.all(list.map(async (p) => `${p.trackingNo ?? "待填"} ${text(await inside(p.id))}`))).join(" ／ ")}\n${[...bad].join("；")}`);
  };

  const ids: string[] = [];
  for (const l of letters) {
    // 没有编号、只写了单号的：说的那个包裹，以前照编号认出来过
    const bare = l.numbered && !gone.has(l.i) && [...(await whose()).values()].includes(l.i) && chance(0.4);
    steps.push(`${l.kind}：第 ${l.i + 1} 个${l.goods ? "" : "，没列商品"}${l.numbered ? "，带单号" : ""}${bare ? "，没有编号" : ""}`);
    ids.push(await mail(l.kind, l.days, l.goods ? truth[l.i]! : new Map(), bare ? undefined : l.i, l.numbered ? `运单号: ${numberOf(l.i)}\n` : carrier));
    if (l.goods || l.numbered || carrier) told.add(l.i);
    await check();
    if (chance(0.3)) {
      const k = rnd(ids.length);
      steps.push(`再识别第 ${k + 1} 封`);
      await read(ids[k]!);
      await check();
    }
    const known = await whose();
    const waiting = (await boxes()).filter((p) => !p.trackingNo && known.has(p.id));
    const p = waiting[rnd(waiting.length || 1)];
    if (p && chance(0.3)) {
      const i = known.get(p.id)!;
      steps.push(`人填好第 ${i + 1} 个的单号`);
      expect(await setPackageTracking(db, p.id, { trackingNo: numberOf(i), actor: "user" })).toMatchObject({ ok: true });
      if (chance(0.5)) await appendPackageEvent(db, p.id, { occurredAt: ago(sentDays(i) - 0.3).toISOString(), summary: "DEMO 已揽收", eventType: "track_poll" });
      await check();
    } else if (p && (await boxes()).length > 1 && chance(0.12)) {
      const i = known.get(p.id)!;
      steps.push(`人删掉第 ${i + 1} 个`);
      gone.add(i);
      if (chance(0.5)) await unlinkPackageFromOrder(db, await orderId(), p.id);
      else expect((await call(db, "POST", "/api/shipments/delete", { items: [{ orderId: await orderId(), packageId: p.id }] })).json).toMatchObject({ ok: true });
      await check();
    }
  }
  await check(true);
}

it(`随机 ${SEEDS.length} 轮`, async () => {
  const failed: string[] = [];
  for (const seed of SEEDS) await round(seed).catch((e: Error) => failed.push(e.message));
  expect(failed.length, `错了 ${failed.length} 轮\n\n${failed.slice(0, 3).join("\n\n")}`).toBe(0);
}, 60_000 + SEEDS.length * 4_000);
