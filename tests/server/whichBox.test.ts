/**
 * 一单有几个包裹在等单号，人要自己填的时候，看得出哪个是哪个：
 * 「包裹和商品」卡片写着各自记过的费用、到货方式、转运商、入仓重量；请人自己填的那句话写着差在哪，能直接打开那一单。
 * 数字和单位之间是不断行的空格（\u00a0）：手机上不会拆成两行。单号、商品、费用全是编的。
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { and, asc, eq } from "drizzle-orm";
import { createMemoryDb, type AppDb } from "../../server/db/client.ts";
import { applyMigrations } from "../../server/db/migrate.ts";
import { orderItems, packages } from "../../server/db/schema.ts";
import { runAs } from "../../server/identity.ts";
import { replaceOrderAllocations } from "../../server/services/allocations.ts";
import { setPackageForwarding } from "../../server/services/forwarding.ts";
import { addNumbered } from "../../server/services/orders/addByHand.ts";
import { createOrder, linkPackage } from "../../server/services/orders.ts";
import { openPackageLeg } from "../../server/services/packageLegs.ts";
import { setPackageInbound } from "../../server/services/packageInbound.ts";
import { setPackageRoute } from "../../server/services/packageRoute.ts";
import { createReviewItem } from "../../server/services/reviewItems.ts";
import { projectForRole } from "../../server/services/stock/redact.ts";
import type { ParcelsView } from "../../shared/domain/parcels.ts";
import { call } from "./googleFake.ts";

let db: AppDb;
let client: PGlite;
beforeAll(async () => {
  vi.stubEnv("FX_REFRESH", "0");
  ({ db, client } = await createMemoryDb());
  await applyMigrations(db);
}, 60_000);
afterAll(async () => {
  vi.unstubAllEnvs();
  await client.close();
});
beforeEach(() => client.exec("TRUNCATE orders, packages, source_records, audit_logs, consolidations, cost_entries, stock_units, review_items, tasks CASCADE"));

const NO = "250-9620001-1000001";
const [CUP, LAMP] = ["DEMO 保温杯", "DEMO 折叠台灯 暖光 可调节 三档"] as const;
const T1 = "JD9620000001";
type Fee = [kind: "forwarding_fee" | "import_tax" | "other", amount: number, currency?: string];
type Box = { no?: string; carrier?: string; items?: [name: string, quantity: number][]; fees?: Fee[]; route?: "direct" | "forwarding"; forwarder?: "myus" | "jchere"; warehouse?: string; kg?: number; at?: string; stage?: "delivered" | "cancelled" };

const fee = async (packageId: string, [kind, amount, currency = "CNY"]: Fee) => expect((await call(db, "POST", `/api/packages/${packageId}/costs`, { kind, amount, currency, paidDay: "2026-12-01" })).status).toBe(200);
/** 一单几个包裹，按先后就是「包裹 1、2……」 */
async function order(...boxes: Box[]) {
  const id = (await createOrder(db, { platform: "Amazon.co.jp", orderNo: NO, items: [{ name: CUP, quantity: 4 }, { name: LAMP, quantity: 2 }], actor: "user" })).order!.id;
  const items = await db.select().from(orderItems).orderBy(asc(orderItems.id));
  const ids: string[] = [];
  const allocations: { orderItemId: string; packageId: string; quantity: number }[] = [];
  for (const b of boxes) {
    const packageId = (await linkPackage(db, id, { stage: "pending_ship", carrier: b.carrier, trackingNo: b.no, linkSource: "manual", another: true }))!.id;
    ids.push(packageId);
    for (const [name, quantity] of b.items ?? []) allocations.push({ orderItemId: items.find((i) => i.name === name)!.id, packageId, quantity });
    for (const f of b.fees ?? []) await fee(packageId, f);
    if (b.route) await setPackageRoute(db, packageId, b.route);
    if (b.forwarder) await setPackageForwarding(db, packageId, { forwarder: b.forwarder, warehouse: b.warehouse });
    if (b.kg || b.at) expect(await setPackageInbound(db, packageId, { ...(b.kg ? { weightKg: b.kg } : {}), ...(b.at ? { inboundAt: b.at } : {}) })).toMatchObject({ ok: true });
    if (b.stage) await db.update(packages).set({ stage: b.stage }).where(eq(packages.id, packageId));
  }
  expect(new Set(ids).size, "前提：几个包裹").toBe(boxes.length);
  if (allocations.length) await replaceOrderAllocations(db, id, { allocations, actor: "user" });
  return { id, ids };
}
const viewOf = async (id: string) => (await call(db, "GET", `/api/orders/${id}/parcels`)).json.view as ParcelsView;
/** 卡片上每个包裹写着的那几样 */
const written = async (id: string) => (await viewOf(id)).parcels.map((p) => [...(p.marks?.costLines ?? []), ...(p.marks?.lines ?? [])]);

describe("「包裹和商品」卡片", () => {
  it.each<[string, Box[], string[][]]>([
    ["运费不一样", [{ fees: [["forwarding_fee", 30]] }, { fees: [["forwarding_fee", 50.5]] }], [["转运费 30\u00a0CNY"], ["转运费 50.5\u00a0CNY"]]],
    ["一个记了几笔，一个没记", [{ fees: [["forwarding_fee", 30], ["forwarding_fee", 50], ["import_tax", 1200, "JPY"]] }, {}], [["转运费 2 笔：30、50\u00a0CNY", "进口税 1,200\u00a0JPY"], []]],
    ["有一笔都一样：只写不一样的那笔", [{ fees: [["forwarding_fee", 30]] }, { fees: [["forwarding_fee", 30], ["import_tax", 60]] }], [[], ["进口税 60\u00a0CNY"]]],
    ["一个走转运、一个直邮", [{ forwarder: "myus" }, {}], [["转运（MyUS）"], ["直邮"]]],
    ["转运商不一样", [{ forwarder: "myus" }, { forwarder: "jchere" }], [["转运（MyUS）"], ["转运（JChere）"]]],
    ["转运商一样、仓库不一样", [{ forwarder: "myus", warehouse: "DEMO-A" }, { forwarder: "myus", warehouse: "DEMO-B" }], [["转运（MyUS · DEMO-A）"], ["转运（MyUS · DEMO-B）"]]],
    ["没人选过，从快递名认出是转运的：和详情页说的一样", [{ carrier: "MyUS" }, {}], [["转运（MyUS）"], ["直邮"]]],
    ["人选了直邮的，不写记过的转运商", [{ route: "direct", forwarder: "myus" }, { forwarder: "myus" }], [["直邮"], ["转运（MyUS）"]]],
    ["都算直邮，有一个是人选的", [{ route: "direct" }, {}], [["到货方式选了直邮"], []]],
    ["入仓重量不一样", [{ kg: 1.5 }, { kg: 2 }], [["入仓 1.5\u00a0kg"], ["入仓 2\u00a0kg"]]],
    ["入仓日子不一样", [{ forwarder: "myus", at: "2026-12-03T04:00:00Z" }, { forwarder: "myus", at: "2026-12-05T04:00:00Z" }], [["12 月 3 日入仓"], ["12 月 5 日入仓"]]],
    ["几样都不一样", [{ fees: [["forwarding_fee", 30]], forwarder: "myus", kg: 1.5 }, { fees: [["other", 8]] }], [["转运费 30\u00a0CNY", "转运（MyUS）", "入仓 1.5\u00a0kg"], ["其他费用 8\u00a0CNY", "直邮"]]],
  ])("%s：写出来", async (_, boxes, lines) => {
    expect(await written((await order(...boxes)).id)).toEqual(lines);
  });

  it.each<[string, Box[]]>([
    ["什么都没记", [{}, {}]],
    ["记的一模一样", [{ fees: [["forwarding_fee", 30]], forwarder: "myus", kg: 1.5 }, { fees: [["forwarding_fee", 30]], forwarder: "myus", kg: 1.5 }]],
    ["只有一个在等单号", [{ fees: [["forwarding_fee", 30]] }]],
    ["另一个已经有单号了", [{ fees: [["forwarding_fee", 30]] }, { no: T1, fees: [["forwarding_fee", 50]] }]],
    ["另一个签收了", [{ fees: [["forwarding_fee", 30]] }, { stage: "delivered" }]],
    ["另一个取消了", [{ fees: [["forwarding_fee", 30]] }, { stage: "cancelled" }]],
  ])("%s：分得清，或者写了也没用，不写", async (_, boxes) => {
    const view = await viewOf((await order(...boxes)).id);
    expect(view.parcels.map((p) => p.marks)).toEqual(boxes.map(() => undefined));
  });

  it("等的是转运那一段的单号：不是等商家的，不写", async () => {
    const { id, ids } = await order({ fees: [["forwarding_fee", 30]] }, {});
    expect(await openPackageLeg(db, ids[0]!, { stage: "in_transit" })).toMatchObject({ ok: true });
    expect((await viewOf(id)).parcels.map((p) => p.marks)).toEqual([undefined, undefined]);
  });

  it("编辑框开着的时候记了一笔费用：不算别处改过，存得上", async () => {
    const { id, ids } = await order({}, {});
    const v = await viewOf(id);
    await fee(ids[0]!, ["forwarding_fee", 30]);
    expect((await viewOf(id)).stamp).toBe(v.stamp);
    const r = await call(db, "PUT", `/api/orders/${id}/parcels`, { expectedVersion: v.rowVersion, expectedStamp: v.stamp, parcels: [{ id: ids[0], trackingNo: T1, items: [] }, { id: ids[1], items: [] }] });
    expect([r.status, r.json.view.parcels.map((p: { marks?: unknown }) => p.marks)]).toEqual([200, [undefined, undefined]]);
  });

  it("看不到钱的角色：费用那几样整个不给，别的照旧", async () => {
    const view = await viewOf((await order({ fees: [["forwarding_fee", 30]], kg: 1.5 }, { fees: [["forwarding_fee", 50]] })).id);
    const seen = projectForRole(view, "helper");
    expect(JSON.stringify(seen)).not.toMatch(/转运费|30\u00a0CNY|50\u00a0CNY/);
    expect(seen.parcels[0]!.marks?.lines).toEqual(["入仓 1.5\u00a0kg"]);
  });
});

describe("请人自己填的那句话：写出差在哪", () => {
  const TAIL = "打开这一单，在「包裹和商品」里填到对应的包裹";
  const queue = async (id: string, by: { carrier?: string } = {}) => {
    const item = await createReviewItem(db, { reason: "duplicate_merge_key", proposed: { platform: "Amazon.co.jp", orderNo: NO, package: { trackingNo: T1, ...by } }, actor: "user" });
    return call(db, "POST", `/api/review-items/${item.id}/resolve`, { action: "link_existing", targetOrderId: id });
  };

  it.each<[string, Box[], string]>([
    ["运费不一样", [{ fees: [["forwarding_fee", 30]] }, { fees: [["forwarding_fee", 50]] }], "\n包裹 1：转运费 30\u00a0CNY\n包裹 2：转运费 50\u00a0CNY\n"],
    ["只有一个记了", [{}, { fees: [["forwarding_fee", 30]] }], "\n包裹 1：没记这些\n包裹 2：转运费 30\u00a0CNY\n"],
    ["装的不一样", [{ items: [[CUP, 1]] }, { items: [[CUP, 2], [LAMP, 1]] }], `\n包裹 1：装着「${CUP}」×1\n包裹 2：装着「${CUP}」×2 等 2 样\n`],
    ["名字长的截短；有一个还没选", [{ items: [[LAMP, 1]] }, {}], "\n包裹 1：装着「DEMO 折叠台灯 暖光 可…」×1\n包裹 2：还没选商品\n"],
    ["写着的快递不是同一家", [{ carrier: "ヤマト運輸" }, { carrier: "佐川急便" }], "\n包裹 1：写着黑猫（Yamato）\n包裹 2：写着佐川急便\n"],
    ["几样都不一样", [{ fees: [["forwarding_fee", 30]], forwarder: "myus" }, { kg: 2 }], "\n包裹 1：转运费 30\u00a0CNY，转运（MyUS）\n包裹 2：直邮，入仓 2\u00a0kg\n"],
  ])("%s", async (_, boxes, said) => {
    const { id, ids } = await order(...boxes);
    const r = await queue(id);
    expect([r.status, r.json]).toEqual([400, { ok: false, message: `这一单有 2 个包裹在等单号，说不准 ${T1} 是哪一个。${said}${TAIL}，再回来点一次`, open: { orderId: id, packageId: ids[0] } }]);
  });

  it("编号照卡片上的数：前面有填好单号的、取消了的，也占一个号；只说在等单号的那几个", async () => {
    const { id, ids } = await order({ no: "JD9620000009" }, { stage: "cancelled" }, { fees: [["forwarding_fee", 30]] }, { fees: [["forwarding_fee", 50]] });
    const r = await queue(id);
    expect(r.json.message).toContain("这一单有 2 个包裹在等单号");
    expect(r.json.message).toContain("。\n包裹 3：转运费 30\u00a0CNY\n包裹 4：转运费 50\u00a0CNY\n");
    expect(r.json.open).toEqual({ orderId: id, packageId: ids[2] });
  });

  it("在等的太多：只写头 5 个", async () => {
    const { id } = await order(...[1, 2, 3, 4, 5, 6, 7].map((n): Box => ({ fees: [["forwarding_fee", n]] })));
    expect((await queue(id)).json.message).toMatch(/有 7 个包裹在等单号.*\n包裹 1：转运费 1\u00a0CNY\n.*\n包裹 5：转运费 5\u00a0CNY\n还有 2 个\n打开这一单/s);
  });

  it("有别家快递的排除在外：剩下的两个一样的那几样不说", async () => {
    const { id } = await order({ carrier: "佐川急便", fees: [["forwarding_fee", 9]] }, { fees: [["forwarding_fee", 30]], kg: 1 }, { fees: [["forwarding_fee", 50]], kg: 1 });
    const r = await queue(id, { carrier: "ヤマト運輸" });
    expect(r.json.message).toContain("这一单有 2 个包裹在等单号");
    expect(r.json.message).toContain("。\n包裹 2：转运费 30\u00a0CNY\n包裹 3：转运费 50\u00a0CNY\n");
  });

  it("手工加一个有单号的包裹：也写差在哪，带着是哪一单；两条路都一样", async () => {
    const { id, ids } = await order({ fees: [["forwarding_fee", 30]] }, { fees: [["forwarding_fee", 50]] });
    const message = `这一单有 2 个包裹在等单号，说不准是哪一个。\n包裹 1：转运费 30\u00a0CNY\n包裹 2：转运费 50\u00a0CNY\n${TAIL}`;
    const drawer = await call(db, "POST", "/api/forwarding/add-package", { trackingNo: T1, orderId: id });
    expect([drawer.status, drawer.json]).toEqual([400, expect.objectContaining({ ok: false, message, orderId: id, packageId: ids[0] })]);
    const api = await call(db, "POST", `/api/orders/${id}/packages`, { trackingNo: T1 });
    expect([api.status, api.json.message]).toEqual([409, message]);
  });

  it("两个一模一样：没有差别可说，话照旧", async () => {
    const { id } = await order({}, {});
    expect((await call(db, "POST", `/api/orders/${id}/packages`, { trackingNo: T1 })).json.message).toBe(`这一单有 2 个包裹在等单号，说不准是哪一个。${TAIL}`);
  });

  it("看不到钱的角色点到这里：只说记过费用，不写多少", async () => {
    const { id } = await order({ fees: [["forwarding_fee", 30]] }, {});
    const r = await runAs({ kind: "member", id: "00000000-0000-4000-8000-000000000001", name: "DEMO 帮手", role: "helper" }, () => addNumbered(db, id, { trackingNo: T1 }));
    expect(r).toMatchObject({ ok: false, message: expect.stringContaining("\n包裹 1：记过费用\n包裹 2：没记这些\n") });
  });
});

it("填好以后只剩一个在等：卡片上那几样就不写了", async () => {
  const { id, ids } = await order({ fees: [["forwarding_fee", 30]] }, { fees: [["forwarding_fee", 50]] });
  expect(await written(id)).toEqual([["转运费 30\u00a0CNY"], ["转运费 50\u00a0CNY"]]);
  await db.update(packages).set({ trackingNo: T1 }).where(and(eq(packages.id, ids[0]!)));
  expect(await written(id)).toEqual([[], []]);
});
