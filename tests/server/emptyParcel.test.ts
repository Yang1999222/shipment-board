/** 先建了「待填单号」的包裹，发货信来了：单号填进去，不多建一个（v3.11.0）。单号、商品、信全是编的。 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { asc, eq } from "drizzle-orm";
import type { MailFix } from "../../shared/contracts/stock.ts";
import { createMemoryDb, type AppDb } from "../../server/db/client.ts";
import { applyMigrations } from "../../server/db/migrate.ts";
import { consolidationPackages, consolidations, orderItemAllocations, orderItems, orderPackages, orders, packages, sourceRecords, stockUnits } from "../../server/db/schema.ts";
import { processSourceRecord } from "../../server/services/mailIngest/process.ts";
import { upsertSourceRecord } from "../../server/services/mailIngest/sourceStore.ts";
import { createOrder, linkPackage } from "../../server/services/orders.ts";
import { readParcels, saveParcels } from "../../server/services/orders/parcels.ts";
import { addFollowupLeg, openPackageLeg } from "../../server/services/packageLegs.ts";
import { ensureStock } from "../../server/services/stock/reconcile.ts";
import { call } from "./googleFake.ts";

let db: AppDb;
let client: PGlite;
let n = 0;
let no = "";
beforeAll(async () => {
  process.env.FX_REFRESH = "0";
  ({ db, client } = await createMemoryDb());
  await applyMigrations(db);
}, 60_000);
afterAll(() => client.close());

/** 看板里黑猫的统一写法 */
const YAMATO = "黑猫（Yamato）";
const [CUP, LAMP, BOX] = ["DEMO 保温杯 480ml", "DEMO 折叠台灯 暖光", "DEMO 收纳盒 大号"] as const;
/** 每条测试一张新单、几个新单号 */
let T1 = "", T2 = "", T3 = "";
beforeEach(() => {
  n += 1;
  const seq = String(n).padStart(3, "0");
  no = `250-9700${seq}-1000001`;
  [T1, T2, T3] = [1, 2, 3].map((i) => `JD9700${seq}00${i}`) as [string, string, string];
});

type Line = [name: string, quantity: number, price?: number];
const SUBJECT = { 发货: "已发货：“DEMO”", 派送: "正在派送：“DEMO”", 签收: "已送达：“DEMO”", 确认: "已订购：“DEMO”", 退货: "您的退货已送达：“DEMO”", 延误: "派送延误：“DEMO”" };
let letters = 0;
async function mail(track: string, lines: Line[], o: { kind?: keyof typeof SUBJECT; carrier?: string; sender?: string; subject?: string; /** 信里没写订单号 */ bare?: boolean } = {}) {
  letters += 1;
  const r = await upsertSourceRecord(db, {
    source: "qq_mail", externalId: `e${letters}`, receivedAt: new Date(Date.UTC(2026, 11, 5, 0, letters)), subject: o.subject ?? SUBJECT[o.kind ?? "发货"], sender: o.sender ?? "shipment-tracking@amazon.co.jp",
    rawText: `amazon.co.jp\n${o.bare ? "" : `订单编号 ${no}\n`}${lines.map(([name, q, price]) => `* ${name}\n数量: ${q}\n${price ? `${price} JPY\n` : ""}`).join("\n")}\n运单号: ${track}\n${o.carrier ? `承运商: ${o.carrier}\n` : ""}`,
  });
  if (!r.inserted) throw new Error("没存进去");
  await run(r.record.id);
  return r.record.id;
}
async function run(id: string) {
  await db.update(sourceRecords).set({ processStatus: "pending" }).where(eq(sourceRecords.id, id));
  expect(await processSourceRecord(db, id)).toMatchObject({ ok: true });
}

type P = { trackingNo?: string | null; carrier?: string; items: Line[] };
/** 新增订单时一次填几个包裹：哪件在哪个包裹是人分好的 */
async function order(...parcels: P[]) {
  const r = await createOrder(db, { platform: "Amazon.co.jp", orderNo: no, actor: "user", parcels: parcels.map((p) => ({ trackingNo: p.trackingNo ?? null, carrier: p.carrier ?? "", items: p.items.map(([name, quantity]) => ({ name, quantity, unitPrice: null })) })) });
  return r.order!.id;
}
/** 以前的单：一个包裹，只有承运商、没有单号 */
async function old(carrier: string, items: Line[] = [[CUP, 1]]) {
  const r = await createOrder(db, { platform: "Amazon.co.jp", orderNo: no, actor: "user", items: items.map(([name, quantity]) => ({ name, quantity })), package: { carrier } });
  return r.order!.id;
}
const boxes = async () => (await db.select({ p: packages }).from(orderPackages).innerJoin(packages, eq(packages.id, orderPackages.packageId)).innerJoin(orders, eq(orders.id, orderPackages.orderId)).where(eq(orders.orderNo, no)).orderBy(asc(orderPackages.createdAt), asc(packages.id))).map((r) => r.p);
/** 每个包裹：单号，里面分了哪几样 */
async function seen() {
  const out: string[] = [];
  for (const p of await boxes()) {
    const items = await db.select({ name: orderItems.name, q: orderItemAllocations.quantity }).from(orderItemAllocations).innerJoin(orderItems, eq(orderItems.id, orderItemAllocations.orderItemId)).where(eq(orderItemAllocations.packageId, p.id));
    out.push([p.trackingNo ?? "待填", ...items.map((i) => `${i.name} ×${i.q}`).sort()].join("｜"));
  }
  return out;
}
const setStage = async (at: number, stage: string) => db.update(packages).set({ stage }).where(eq(packages.id, (await boxes())[at]!.id));

describe("只有一个待填单号的", () => {
  it("填进去：不多建，人分好的商品不动，库存在它里面；再读一遍、又来签收信也一样", async () => {
    const id = await order({ trackingNo: T1, items: [[CUP, 1]] }, { items: [[LAMP, 1]] });
    const want = [`${T1}｜${CUP} ×1`, `${T2}｜${LAMP} ×1`];
    const first = await mail(T2, [[LAMP, 1]]);
    expect(await seen()).toEqual(want);
    expect((await boxes())[1]!.stage).toBe("in_transit");
    await run(first);
    await mail(T2, [[LAMP, 1]], { kind: "签收" });
    // 第一个包裹的信晚到，也不动
    await mail(T1, [[CUP, 1]]);
    expect(await seen()).toEqual(want);
    await ensureStock(db);
    const units = await db.select({ name: orderItems.name, no: packages.trackingNo }).from(stockUnits).innerJoin(orderItems, eq(orderItems.id, stockUnits.orderItemId)).innerJoin(packages, eq(packages.id, stockUnits.packageId)).where(eq(orderItems.orderId, id));
    expect(units.map((u) => `${u.no} ${u.name}`).sort()).toEqual([`${T1} ${CUP}`, `${T2} ${LAMP}`]);
  });

  it.each<[string, Line[]]>([["没列商品", []], ["名字对不上", [["DEMO 不认识的东西", 1]]]])("在运单详情里加的也一样；信里%s，也是它", async (_, lines) => {
    const id = await order({ trackingNo: T1, items: [[CUP, 1], [LAMP, 1]] });
    const read = await readParcels(db, id);
    if (!read.ok) throw new Error(read.message);
    const item = (name: string) => ({ itemId: read.view.items.find((i) => i.name === name)!.id, quantity: 1 });
    expect(await saveParcels(db, id, { parcels: [{ id: read.view.parcels[0]!.id, items: [item(CUP)] }, { items: [item(LAMP)] }] })).toMatchObject({ ok: true });
    await mail(T2, lines);
    expect(await seen()).toEqual([`${T1}｜${CUP} ×1`, `${T2}｜${LAMP} ×1`]);
  });

  it("信里的商品都分在别的包裹里：不是它，照旧另建", async () => {
    await order({ trackingNo: T1, items: [[CUP, 1]] }, { items: [[LAMP, 1]] });
    await mail(T3, [[CUP, 1]]);
    expect(await seen()).toEqual([`${T1}｜${CUP} ×1`, `待填｜${LAMP} ×1`, T3]);
    // 有一样在它里面就是它
    await mail(T2, [[CUP, 1], [LAMP, 1]]);
    expect((await seen())[1]).toBe(`${T2}｜${LAMP} ×1`);
  });

  it("没分过商品的空包裹：填进去，再照信分好", async () => {
    const r = await createOrder(db, { platform: "Amazon.co.jp", orderNo: no, actor: "user", items: [{ name: CUP, quantity: 1 }, { name: LAMP, quantity: 1 }], package: { trackingNo: T1 } });
    await linkPackage(db, r.order!.id, { stage: "pending_ship", linkSource: "manual" });
    await mail(T1, [[CUP, 1]]);
    await mail(T2, [[LAMP, 1]]);
    expect(await seen()).toEqual([`${T1}｜${CUP} ×1`, `${T2}｜${LAMP} ×1`]);
  });

  it.each(["delivered", "cancelled"])("已经是 %s 的不填", async (stage) => {
    await order({ trackingNo: T1, items: [[CUP, 1]] }, { items: [[LAMP, 1]] });
    await setStage(1, stage);
    await mail(T2, [[LAMP, 1]]);
    expect(await seen()).toEqual([`${T1}｜${CUP} ×1`, `待填｜${LAMP} ×1`, T2]);
  });

  it("人已经改到「待取件」的，填了单号不退回「运输中」", async () => {
    await order({ trackingNo: T1, items: [[CUP, 1]] }, { items: [[LAMP, 1]] });
    await setStage(1, "awaiting_pickup");
    await mail(T2, [[LAMP, 1]]);
    expect((await boxes()).map((p) => [p.trackingNo, p.stage])).toEqual([[T1, expect.any(String)], [T2, "awaiting_pickup"]]);
  });
});

describe("承运商", () => {
  it("只有承运商、没单号的老单子：同一家的填进去", async () => {
    await old("ヤマト運輸");
    await mail(T1, [[CUP, 1]], { carrier: "Yamato" });
    expect((await boxes()).map((p) => [p.trackingNo, p.carrier])).toEqual([[T1, YAMATO]]);
  });

  it("信里没写承运商：填进去，原来的承运商留着", async () => {
    await old("ヤマト運輸");
    await mail(T1, [[CUP, 1]]);
    expect((await boxes()).map((p) => [p.trackingNo, p.carrier])).toEqual([[T1, YAMATO]]);
  });

  it("信里写的是另一家，或者单号一看就是另一家的：不填，另建一个", async () => {
    await old("ヤマト運輸");
    await mail(T1, [[CUP, 1]], { carrier: "佐川急便" });
    await mail("1Z97000000000001" + String(n).padStart(2, "0"), [[CUP, 1]]);
    const all = await boxes();
    expect(all).toHaveLength(3);
    expect(all[0]).toMatchObject({ trackingNo: null, carrier: YAMATO });
  });

  it("几个空的里，商品对得上、承运商不对的也不填", async () => {
    await order({ carrier: "ヤマト運輸", items: [[CUP, 1]] }, { items: [[LAMP, 1]] });
    await mail(T1, [[CUP, 1]], { carrier: "佐川急便" });
    expect(await seen()).toEqual([`待填｜${CUP} ×1`, `待填｜${LAMP} ×1`, T1]);
  });
});

describe("几个待填单号的", () => {
  it("按信里的商品填进各自那个；两封信谁先来都一样", async () => {
    for (const back of [false, true]) {
      if (back) no = no.replace("250-", "249-");
      const [a, b] = back ? [`${T1}9`, `${T2}9`] : [T1, T2];
      await order({ items: [[CUP, 1]] }, { items: [[LAMP, 1]] });
      const both: [string, Line[]][] = [[a!, [[CUP, 1]]], [b!, [[LAMP, 1]]]];
      for (const [track, lines] of back ? both.reverse() : both) await mail(track, lines);
      expect(await seen()).toEqual([`${a}｜${CUP} ×1`, `${b}｜${LAMP} ×1`]);
    }
  });

  it("件数正好的先选；装得下的只有一个也算", async () => {
    await order({ items: [[CUP, 2]] }, { items: [[CUP, 1]] }, { items: [[LAMP, 1], [BOX, 1]] });
    await mail(T1, [[CUP, 1]]);
    expect(await seen()).toEqual([`待填｜${CUP} ×2`, `${T1}｜${CUP} ×1`, `待填｜${[LAMP, BOX].map((x) => `${x} ×1`).sort().join("｜")}`]);
    await mail(T2, [[BOX, 1]]);
    expect((await boxes()).map((p) => p.trackingNo)).toEqual([null, T1, T2]);
  });

  it("装的一模一样的两个：先填先建的，再填另一个", async () => {
    await order({ items: [[CUP, 1]] }, { items: [[CUP, 1]] });
    await mail(T1, [[CUP, 1]]);
    await mail(T2, [[CUP, 1]]);
    expect(await seen()).toEqual([`${T1}｜${CUP} ×1`, `${T2}｜${CUP} ×1`]);
  });

  it.each<[string, Line[]]>([
    ["没列商品", []],
    ["名字对不上", [["DEMO 不认识的东西", 1]]],
    ["跨了两个包裹", [[CUP, 1], [LAMP, 1]]],
    ["件数比哪个包裹里的都多", [[CUP, 3]]],
    ["两个都装得下、都不正好", [[BOX, 1]]],
  ])("%s：不猜，照旧另建", async (_, lines) => {
    await order({ items: [[CUP, 2], [BOX, 1]] }, { items: [[LAMP, 1], [BOX, 1]] });
    const before = await seen();
    await mail(T1, lines);
    expect(await seen()).toEqual([...before, T1]);
  });
});

describe("不是商家新发的包裹，不往里填", () => {
  const want = () => [`${T1}｜${CUP} ×1`, `待填｜${LAMP} ×1`];

  it("退货信、转运商的信、延误通知", async () => {
    await order({ trackingNo: T1, items: [[CUP, 1]] }, { items: [[LAMP, 1]] });
    await mail(T2, [[LAMP, 1]], { kind: "退货" });
    await mail(`${T2}1`, [[LAMP, 1]], { sender: "notice@buyandship.example", subject: "Buyandship：已发货" });
    await mail(`${T2}2`, [[LAMP, 1]], { kind: "延误" });
    expect((await seen()).slice(0, 2)).toEqual(want());
  });

  it("第一个包裹换了后续单号，又来写着旧单号的信：不填进第二个，也不多建；走到哪了照后面那段的", async () => {
    await order({ trackingNo: T1, items: [[CUP, 1]] }, { items: [[LAMP, 1]] });
    expect(await addFollowupLeg(db, (await boxes())[0]!.id, { trackingNo: T3, carrier: "顺丰" })).toMatchObject({ ok: true });
    // 没列商品，看单号才知道
    await mail(T1, [], { kind: "签收" });
    expect(await seen()).toEqual([`${T3}｜${CUP} ×1`, `待填｜${LAMP} ×1`]);
    expect((await boxes())[0]!.stage).toBe("in_transit");
    // 那个包裹取消了的：又发来就是新的一个
    await setStage(0, "cancelled");
    await mail(T1, [[CUP, 1]]);
    expect((await seen()).at(-1)).toBe(T1);
  });

  it("等着填后面一段单号的、旧做法合箱出库的，是转运商的单号", async () => {
    await order({ trackingNo: T1, items: [[CUP, 1]] }, { items: [[LAMP, 1]] });
    const wait = (await boxes())[1]!.id;
    expect(await openPackageLeg(db, wait, { stage: "in_transit" })).toMatchObject({ ok: true });
    await mail(T2, [[LAMP, 1]]);
    expect(await seen()).toEqual([...want(), T2]);

    no = no.replace("250-", "249-");
    T1 += "9";
    await order({ trackingNo: T1, items: [[CUP, 1]] }, { items: [[LAMP, 1]] });
    const [box] = await db.insert(consolidations).values({}).returning();
    await db.insert(consolidationPackages).values({ consolidationId: box!.id, packageId: (await boxes())[1]!.id, role: "outbound" });
    await mail(`${T2}9`, [[LAMP, 1]]);
    expect(await seen()).toEqual([...want(), `${T2}9`]);
  });
});

describe("人分过的才不动", () => {
  it.each([[false, "只改了价格"], [true, "分过包裹"]])("order.parcels 的 assigned 是 %s（%s）", async (assigned) => {
    const r = await createOrder(db, { platform: "Amazon.co.jp", orderNo: no, actor: "user", items: [{ name: CUP, quantity: 1 }, { name: LAMP, quantity: 1 }], package: { trackingNo: T1 } });
    const id = r.order!.id;
    await linkPackage(db, id, { trackingNo: T2, stage: "in_transit", linkSource: "manual" });
    const read = await readParcels(db, id);
    if (!read.ok) throw new Error(read.message);
    const { items, parcels } = read.view;
    const cup = items.find((i) => i.name === CUP)!.id;
    const saved = await saveParcels(db, id, { parcels: parcels.map((p, i) => ({ id: p.id, items: assigned && i === 1 ? [{ itemId: cup, quantity: 1 }] : [] })), prices: [{ itemId: cup, unitPrice: "900" }] });
    expect(saved, JSON.stringify(saved)).toMatchObject({ ok: true });
    await mail(T1, [[CUP, 1]]);
    await mail(T2, [[LAMP, 1]]);
    expect(await seen()).toEqual(assigned ? [T1, `${T2}｜${CUP} ×1`] : [`${T1}｜${CUP} ×1`, `${T2}｜${LAMP} ×1`]);
  });
});

describe("人在「包裹和商品」里改过件数、补过商品，又来一封发货信", () => {
  const items = async () => (await db.select({ name: orderItems.name, q: orderItems.quantity }).from(orderItems).innerJoin(orders, eq(orders.id, orderItems.orderId)).where(eq(orders.orderNo, no))).map((i) => `${i.name} ×${i.q}`).sort();
  /** 发货信自动建的单，人再改：counts 改件数，add 补一样（装在第一个包裹里） */
  async function edit(o: { counts?: [string, number][]; add?: Line }) {
    const [row] = await db.select({ id: orders.id }).from(orders).where(eq(orders.orderNo, no));
    const read = await readParcels(db, row!.id);
    if (!read.ok) throw new Error(read.message);
    const { view } = read;
    const count = (name: string) => o.counts?.find(([x]) => x === name)?.[1];
    const idOf = (name: string) => view.items.find((i) => i.name === name)!.id;
    const saved = await saveParcels(db, row!.id, {
      counts: o.counts?.map(([name, quantity]) => ({ itemId: idOf(name), quantity })),
      newItems: o.add ? [{ key: "new1", name: o.add[0], quantity: o.add[1] }] : undefined,
      parcels: view.parcels.map((p, n) => ({ id: p.id, items: [
        ...p.items.map((s) => ({ ...s, quantity: view.parcels.length === 1 ? (count(view.items.find((i) => i.id === s.itemId)!.name) ?? s.quantity) : s.quantity })),
        ...(o.add && n === 0 ? [{ itemId: "new1", quantity: o.add[1] }] : []),
      ] })),
    });
    expect(saved, JSON.stringify(saved)).toMatchObject({ ok: true });
  }

  it("先把件数改成 2，第二箱的信来了：还是 2，一箱一件", async () => {
    await mail(T1, [[CUP, 1, 900]]);
    await edit({ counts: [[CUP, 2]] });
    await mail(T2, [[CUP, 1, 900]]);
    expect(await items()).toEqual([`${CUP} ×2`]);
    expect(await seen()).toEqual([`${T1}｜${CUP} ×1`, `${T2}｜${CUP} ×1`]);
  });

  it("改少了的，信再读一遍、又来别的信，也不加回去", async () => {
    await mail(T1, [[CUP, 1, 900]]);
    const second = await mail(T2, [[CUP, 1, 900]]);
    expect(await items()).toEqual([`${CUP} ×2`]);
    const [row] = await db.select({ id: orders.id }).from(orders).where(eq(orders.orderNo, no));
    const read = await readParcels(db, row!.id);
    if (!read.ok) throw new Error(read.message);
    const cup = read.view.items[0]!.id;
    const saved = await saveParcels(db, row!.id, { counts: [{ itemId: cup, quantity: 1 }], parcels: read.view.parcels.map((p, i) => ({ id: p.id, items: i ? [] : [{ itemId: cup, quantity: 1 }] })) });
    expect(saved, JSON.stringify(saved)).toMatchObject({ ok: true });
    await run(second);
    await mail(T3, [[CUP, 1, 900]]);
    expect(await items()).toEqual([`${CUP} ×1`]);
    expect((await seen()).slice(0, 2)).toEqual([`${T1}｜${CUP} ×1`, T2]);
  });

  it("补了一样，那一箱的信来了：对得上的分到那一箱，件数照人写的", async () => {
    await mail(T1, [[CUP, 1, 900]]);
    await edit({ add: [LAMP, 1] });
    await mail(T2, [[LAMP, 1, 700]]);
    expect(await items()).toEqual([`${CUP} ×1`, `${LAMP} ×1`].sort());
    expect(await seen()).toEqual([`${T1}｜${CUP} ×1`, `${T2}｜${LAMP} ×1`]);
    await mail(T3, [[LAMP, 1, 700]]);
    expect(await items()).toEqual([`${CUP} ×1`, `${LAMP} ×1`].sort());
  });

  it.each([["发货", true], ["确认", true], ["发货", false]] as const)("补的那样名字写得不一样：%s信来了不再多登记一行（写着订单号：%s）", async (kind, numbered) => {
    await mail(T1, [[CUP, 1, 900]]);
    await edit({ add: ["灯", 1] });
    if (kind === "确认") await mail(T1, [[CUP, 1, 900], [LAMP, 1, 700]], { kind });
    else await mail(numbered ? T2 : T1, [[LAMP, 1, 700]], { bare: !numbered });
    expect(await items()).toEqual([`${CUP} ×1`, "灯 ×1"].sort());
  });

  it.each([false, true])("新增订单时一个包裹一个包裹填的，名字和信里不一样：不多登记，也不把另一样改成信里的名字（第二箱的信先来：%s）", async (back) => {
    await order({ trackingNo: T1, items: [["送人的礼物", 1]] }, { items: [["床头那个", 1]] });
    const both: [string, Line[]][] = [[T1, [[CUP, 1, 900]]], [T2, [[LAMP, 1, 700]]]];
    for (const [track, lines] of back ? both.reverse() : both) await mail(track, lines);
    expect(await items()).toEqual(["床头那个 ×1", "送人的礼物 ×1"].sort());
    expect(await seen()).toEqual([`${T1}｜送人的礼物 ×1`, `${T2}｜床头那个 ×1`]);
  });

  it("新增订单时一个包裹填了几样，名字和信里不一样：信来了不多登记", async () => {
    await order({ trackingNo: T1, items: [["送人的礼物", 1], ["床头那个", 1]] });
    await mail(T1, [[CUP, 1, 900], [LAMP, 1, 700]]);
    expect(await items()).toEqual(["床头那个 ×1", "送人的礼物 ×1"].sort());
  });

  it("只分过包裹、没动商品的：信里又有新的一样，照旧登记", async () => {
    await mail(T1, [[CUP, 1, 900]]);
    await mail(T2, [[LAMP, 1, 700]]);
    await edit({});
    await mail(T3, [[BOX, 1, 500]]);
    expect(await items()).toEqual([`${CUP} ×1`, `${LAMP} ×1`, `${BOX} ×1`].sort());
  });
});

describe("补过商品的单，信里又多了一样：不自动加，由「按邮件核对」列出来", () => {
  const listed = async (id: string) => ((await call(db, "GET", "/api/stock/mail-check")).json.fixes as MailFix[]).find((f) => f.orderId === id);
  const lines = async (id: string) => (await db.select({ name: orderItems.name, q: orderItems.quantity }).from(orderItems).where(eq(orderItems.orderId, id))).map((i) => `${i.name} ×${i.q}`).sort();
  /** 库存里每一件在哪个包裹（1、2…），没选的写 0 */
  const units = async (id: string) => {
    await ensureStock(db);
    const at = (await boxes()).map((b) => b.id);
    const rows = await db.select({ name: orderItems.name, box: stockUnits.packageId, place: stockUnits.place }).from(stockUnits).innerJoin(orderItems, eq(orderItems.id, stockUnits.orderItemId)).where(eq(orderItems.orderId, id));
    return rows.map((u) => `${u.name} 包裹${at.indexOf(u.box ?? "") + 1} ${u.place}`).sort();
  };
  /** 收信自动建的单，人在「包裹和商品」里补了一样 BOX，装在第一个包裹；`two`：同时加了第二个包裹，把 CUP 挪过去（人分过） */
  async function added(two = false) {
    await mail(T1, [[CUP, 1, 900]]);
    const [row] = await db.select({ id: orders.id }).from(orders).where(eq(orders.orderNo, no));
    const read = await readParcels(db, row!.id);
    if (!read.ok) throw new Error(read.message);
    const [p] = read.view.parcels;
    const box = { itemId: "new1", quantity: 1 };
    const saved = await saveParcels(db, row!.id, {
      newItems: [{ key: "new1", name: BOX, quantity: 1 }],
      parcels: two ? [{ id: p!.id, items: [box] }, { trackingNo: T2, items: p!.items }] : [{ id: p!.id, items: [...p!.items, box] }],
    });
    expect(saved, JSON.stringify(saved)).toMatchObject({ ok: true });
    return row!.id;
  }
  const apply = async (id: string) => {
    expect((await call(db, "POST", "/api/stock/mail-check", { apply: [id] })).json).toMatchObject({ ok: true, changed: 1 });
    expect(await lines(id)).toEqual([`${BOX} ×1`, `${CUP} ×1`, `${LAMP} ×2`].sort());
    expect((await listed(id))?.lines ?? []).toEqual([]);
  };
  const missing = [{ itemId: null, name: LAMP, from: null, to: 2 }];

  it("第二箱的发货信里是新的一样：点了「改」才加进去，照信分到第二箱；签收信再来也不变", async () => {
    const id = await added();
    await mail(T2, [[LAMP, 2, 700]]);
    expect(await lines(id)).toEqual([`${BOX} ×1`, `${CUP} ×1`].sort());
    expect((await listed(id))?.lines).toMatchObject(missing);
    await apply(id);
    const want = [`${T1}｜${CUP} ×1`, `${T2}｜${LAMP} ×2`];
    expect(await seen()).toEqual(want);
    expect(await units(id)).toEqual([`${BOX} 包裹0 transit`, `${CUP} 包裹1 transit`, `${LAMP} 包裹2 transit`, `${LAMP} 包裹2 transit`].sort());
    await mail(T2, [[LAMP, 2, 700]], { kind: "签收" });
    expect(await lines(id)).toEqual([`${BOX} ×1`, `${CUP} ×1`, `${LAMP} ×2`].sort());
    expect(await seen()).toEqual(want);
  });

  it("确认信里多一样、只有一个包裹：加进去就算在这个包裹里", async () => {
    const id = await added();
    await mail(T1, [[CUP, 1, 900], [LAMP, 2, 700]], { kind: "确认" });
    expect(await lines(id)).toEqual([`${BOX} ×1`, `${CUP} ×1`].sort());
    expect((await listed(id))?.lines).toMatchObject(missing);
    await apply(id);
    expect(await seen()).toEqual([T1]);
    expect(await units(id)).toEqual([`${BOX} 包裹1 transit`, `${CUP} 包裹1 transit`, `${LAMP} 包裹1 transit`, `${LAMP} 包裹1 transit`].sort());
  });

  it("人分过包裹的：原来分好的一件不动，新加的写着没选包裹", async () => {
    const id = await added(true);
    const want = [`${T1}｜${BOX} ×1`, `${T2}｜${CUP} ×1`];
    expect(await seen()).toEqual(want);
    await mail(T3, [[LAMP, 2, 700]]);
    expect(await lines(id)).toEqual([`${BOX} ×1`, `${CUP} ×1`].sort());
    expect((await listed(id))?.lines).toMatchObject(missing);
    await apply(id);
    expect(await seen()).toEqual([...want, T3]);
    expect(await units(id)).toEqual([`${BOX} 包裹1 transit`, `${CUP} 包裹2 transit`, `${LAMP} 包裹0 transit`, `${LAMP} 包裹0 transit`].sort());
  });
});
