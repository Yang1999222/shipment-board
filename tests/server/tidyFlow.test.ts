/**
 * v3.7 数据整理整套流程：一本乱账，照主界面那张单子一项项点完，数要和手工算的一样。
 * 全走 HTTP 路由；商品、单号、金额、汇率都是编的。
 *
 * 汇率只有一天：1 CNY = 20 JPY = 0.1 EUR = 1 HKD，1 GBP = 14 CNY。
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { eq } from "drizzle-orm";
import type { DuplicateGroup } from "../../shared/contracts/duplicates.ts";
import type { ForwarderFee } from "../../shared/contracts/forwarderFees.ts";
import type { BoardToday, MailFix, StockPage, UnpricedOrders } from "../../shared/contracts/stock.ts";
import type { TidyNames } from "../../shared/contracts/tidyNames.ts";
import type { TidyItem, TidyKind } from "../../shared/domain/tidy.ts";
import { createMemoryDb, type AppDb } from "../../server/db/client.ts";
import { applyMigrations } from "../../server/db/migrate.ts";
import { auditLogs, consolidationPackages, consolidations, fxRates, orderItems, orderPackages, orders, packages, reviewItems, sourceRecords } from "../../server/db/schema.ts";
import { LOCAL_IDENTITY, runAs } from "../../server/identity.ts";
import { ROUTES } from "../../server/routes/index.ts";
import { invalidateFxIndex } from "../../server/services/fxRates.ts";
import { backfillMailAmounts } from "../../server/services/mailIngest/amounts.ts";
import { processSourceRecord } from "../../server/services/mailIngest/process.ts";
import { call } from "./googleFake.ts";
import { forwarderBill } from "./moneyDemo.ts";

let db: AppDb;
let client: PGlite;
let n = 0;
const open = async () => {
  ({ db, client } = await createMemoryDb());
  await applyMigrations(db);
  await db.insert(fxRates).values({ day: "2026-12-01", source: "history", fetchedAt: new Date(), rates: { USD: "1", CNY: "7", JPY: "140", EUR: "0.7", GBP: "0.5", HKD: "7" } });
  invalidateFxIndex();
};
const close = async () => {
  invalidateFxIndex();
  await client.close();
};
beforeEach(open, 60_000);
afterEach(close);

const jp = (i: number) => `250-000000${i}-000000${i}`;
type Item = [name: string, quantity: number];
type Line = [name: string, quantity: number, price: number];
async function order(platform: string, orderNo: string | null, items: Item[], o: { paid?: [string, string]; parcels?: [no: string, carrier: string][]; by?: string } = {}) {
  const at = new Date(Date.UTC(2026, 11, 1, 4, 0, n++));
  const [row] = await db.insert(orders).values({ platform, orderNo, status: "运输中", orderedAt: at, amount: o.paid?.[0], currency: o.paid?.[1] }).returning();
  for (const [name, quantity] of items) await db.insert(orderItems).values({ orderId: row!.id, name, quantity });
  await db.insert(auditLogs).values({ actor: o.by ?? "mail_job", action: "order.create", objectType: "order", objectId: row!.id, summary: "建单" });
  const parcels: string[] = [];
  for (const [trackingNo, carrier] of o.parcels ?? []) {
    const [p] = await db.insert(packages).values({ carrier, trackingNo, stage: "in_transit" }).returning();
    await db.insert(orderPackages).values({ orderId: row!.id, packageId: p!.id });
    parcels.push(p!.id);
  }
  return { id: row!.id, parcels };
}
async function mail(subject: string, sender: string | null, rawText: string, orderId?: string) {
  const key = `flow-${++n}`;
  const [r] = await db.insert(sourceRecords).values({
    source: "qq_mail", externalId: key, dedupeKey: key, receivedAt: new Date(Date.UTC(2026, 11, 3, 0, 0, n)), subject, sender, rawText, classification: "order", processStatus: "processed",
    processResult: { action: "order_updated", ...(orderId ? { orderId } : {}) },
  }).returning();
  return r!.id;
}
const CONFIRM = "auto-confirm@amazon.co.jp";
const SHIP = "shipment-tracking@amazon.co.jp";
const jpMail = (orderNo: string, lines: Line[], total: number, track?: string) => `订单编号\n${orderNo}\n\n${lines.map(([name, q, p]) => `* ${name}\n  数量: ${q}\n  ${p} JPY\n`).join("\n")}\n${track ? `运单号: ${track}\n` : ""}总价\n${total} JPY\n`;

/** 人在窗口里自己填的价格、自己选的平台 */
const TYPED: Record<string, [string, string]> = { "DEMO 茶壶": ["10", "GBP"], "DEMO 收纳盒": ["40", "CNY"] };
const PICKED: Record<string, string> = { "DEMO 手工皂": "DEMO 商店" };

async function mess() {
  // 件数：信里 1 件，记成了 7 件
  const over = await order("Amazon.co.jp", jp(1), [["DEMO 保温杯 480ml", 7]], { paid: ["3300", "JPY"], parcels: [["DEMO10000001", "UPS"]] });
  await mail("已订购：“DEMO 保温杯 480ml”", CONFIRM, jpMail(jp(1), [["DEMO 保温杯 480ml", 1, 3000]], 3300), over.id);
  // 金额：只记了商品价 2 × 500；平台大小写也不一样
  const short = await order("amazon.co.jp", jp(2), [["DEMO 旅行枕", 2]], { paid: ["1000", "JPY"] });
  await mail("已订购：“DEMO 旅行枕”", CONFIRM, jpMail(jp(2), [["DEMO 旅行枕", 2, 500]], 1400), short.id);
  // 没价格：确认信写了；订单号前面多了字
  const auto = await order("Amazon.co.jp", `订单编号 ${jp(3)}`, [["DEMO 咖啡壶", 1]], { by: "user" });
  await mail("已订购：“DEMO 咖啡壶”", CONFIRM, jpMail(jp(3), [["DEMO 咖啡壶", 1, 1800]], 2000));
  // 没价格：信里只有线索（小计加押金；两封发货信各一半）
  await order("Amazon.de", "302-0000004-0000004", [["DEMO Kopfhörer", 1]], { by: "user" });
  await mail("Your Amazon.de order of DEMO", "auto-confirm@amazon.de", "Order # 302-0000004-0000004\nGrand subtotal €40.00\nImport fees deposit: €5.90");
  const half = await order("Amazon.co.jp", jp(5), [["DEMO 毛巾 蓝", 1], ["DEMO 挂钩 四个装", 1]], { parcels: [["DEMO10000005", "UPS"], ["DEMO10000006", "UPS"]] });
  await mail("已发货：“DEMO 毛巾 蓝”", SHIP, jpMail(jp(5), [["DEMO 毛巾 蓝", 1, 900]], 900, "DEMO10000005"), half.id);
  await mail("已发货：“DEMO 挂钩 四个装”", SHIP, jpMail(jp(5), [["DEMO 挂钩 四个装", 1, 700]], 700, "DEMO10000006"), half.id);
  // 没价格：信里也没有
  await order("Amazon.co.uk", "203-0000006-0000006", [["DEMO 茶壶", 1]], { by: "user" });
  // 平台是占位的字：一个从单号看得出，一个看不出
  await order("邮件导入", jp(7), [["DEMO 马克笔", 1]], { paid: ["600", "JPY"], by: "user" });
  await order("本地录入", "DEMO-7700001", [["DEMO 手工皂", 1]], { paid: ["50", "CNY"], by: "user" });
  // 同一家店三种写法、同一个承运商两种写法；两个包裹一箱，运费在一封旧信里
  const a = await order("Demo Shop", "DEMO-8800001", [["DEMO 台灯", 1]], { paid: ["100", "CNY"], parcels: [["DEMO20000001", "ヤマト運輸"]], by: "user" });
  const b = await order("Demo Shop", "DEMO-8800002", [["DEMO 收纳盒", 1]], { parcels: [["DEMO20000002", "yamato"]], by: "user" });
  const [box] = await db.insert(consolidations).values({ status: "packed" }).returning();
  await db.insert(consolidationPackages).values([a, b].map((x) => ({ consolidationId: box!.id, packageId: x.parcels[0]!, role: "inbound" })));
  await mail("货物已準備好派送", null, forwarderBill(["DEMO20000001", "DEMO20000002"], 70));
  await order("demoshop", "DEMO-8800003", [["DEMO 键盘", 1]], { paid: ["28", "CNY"], parcels: [["DEMO20000003", "UPS"]], by: "user" });
  const forwarder = "Buy&Ship <notify@buyandship.example>";
  await mail("货物已准备好派送", forwarder, "入库包裹 DEMO20000003\n重量 2 磅\n运费 HK$ 72");
  await mail("货物已准备好派送", forwarder, "入库包裹 DEMO29999999\n重量 5 磅\n运费 HK$ 90");
  // 待核实：一封不要，一封并进已有的单
  await db.insert(reviewItems).values([{ reason: "missing_keys", proposed: { notes: "DEMO 不相干的信" } }, { reason: "missing_keys", proposed: { notes: "DEMO 键盘的信" } }]);
  return { over: over.id, auto: auto.id };
}

const get = async <T>(path: string) => (await call(db, "GET", path)).json as T;
const tidy = async () => (await get<{ items: TidyItem[] }>("/api/tidy")).items;
const counts = async () => Object.fromEntries((await tidy()).map((i) => [i.kind, i.total])) as Partial<Record<TidyKind, number>>;
const capital = async () => { const t = await get<BoardToday>("/api/board/today"); return { total: Number(t.capital!.total), uncosted: t.uncosted }; };
const units = async () => (await get<StockPage>("/api/stock?size=200")).units;
type Sent = { path: string; body: unknown }[];
/** 照窗口里的默认选择点一遍；返回发出去的请求，好再点一次。 */
const STEPS: Record<TidyKind, () => Promise<Sent>> = {
  dup: async () => {
    const { groups } = await get<{ groups: DuplicateGroup[] }>("/api/orders/duplicates");
    return groups.map((g) => {
      const keepId = g.orders.find((o) => o.recommended)!.id;
      const rest = g.orders.filter((o) => o.id !== keepId);
      return { path: "/api/orders/merge", body: { keepId, dropIds: rest.filter((o) => !o.separate).map((o) => o.id), separateIds: rest.filter((o) => o.separate).map((o) => o.id) } };
    });
  },
  mail: async () => {
    const { fixes } = await get<{ fixes: MailFix[] }>("/api/stock/mail-check");
    return [{ path: "/api/stock/mail-check", body: { apply: fixes.map((f) => f.orderId) } }];
  },
  names: async () => {
    const { unknown } = await get<TidyNames>("/api/tidy/names");
    return [{ path: "/api/tidy/names", body: { apply: true, platforms: Object.fromEntries(unknown.map((u) => [u.orderId, u.suggest ?? PICKED[u.name]!])) } }];
  },
  price: async () => {
    const { orders: list } = await get<UnpricedOrders>("/api/stock/unpriced");
    // 有线索的点一下填上，没有的自己填
    const items = list.map((o) => ({ orderId: o.orderId, amount: o.mailed[0]?.amount ?? TYPED[o.name]![0], currency: o.mailed[0]?.currency ?? TYPED[o.name]![1] }));
    return [{ path: "/api/stock/order-cost", body: { items } }];
  },
  fee: async () => {
    const { items } = await get<{ items: ForwarderFee[] }>("/api/tidy/forwarder-fees");
    return [
      { path: "/api/tidy/forwarder-fees", body: { apply: items.filter((f) => !f.reason).map((f) => f.mailId) } },
      { path: "/api/tidy/forwarder-fees", body: { skip: items.filter((f) => f.reason).map((f) => f.mailId) } },
    ];
  },
  category: async () => {
    const top = (await call(db, "POST", "/api/categories", { name: "DEMO 日用" })).json.category.id;
    const sub = (await call(db, "POST", "/api/categories", { name: "DEMO 杂货", parentId: top })).json.category.id;
    return [{ path: "/api/categories/apply", body: { orderIds: (await db.select({ id: orders.id }).from(orders)).map((o) => o.id), categoryId: sub } }];
  },
  review: async () => {
    const { reviewItems: list } = await get<{ reviewItems: { id: string; proposed: { notes: string } }[] }>("/api/review-items");
    const target = (await units()).find((u) => u.name === "DEMO 键盘")!.orderId;
    return list.map((r) => ({ path: `/api/review-items/${r.id}/resolve`, body: r.proposed.notes.includes("键盘") ? { action: "link_existing", targetOrderId: target } : { action: "ignore" } }));
  },
};
async function send(list: Sent) {
  const out = [];
  for (const { path, body } of list) out.push(await call(db, "POST", path, body));
  return out;
}
async function click(kind: TidyKind): Promise<Sent> {
  const sent = await STEPS[kind]();
  for (const r of await send(sent)) expect(r.json, `${kind}：${r.text}`).toMatchObject({ ok: true });
  return sent;
}

/** 除了操作记录，所有相关的表；改没改过看这个。 */
const TABLES = ["orders", "order_items", "packages", "order_packages", "package_legs", "consolidations", "consolidation_packages", "cost_entries", "stock_units", "stock_moves", "categories", "order_categories", "review_items", "source_records"];
async function dump() {
  const out: Record<string, string[]> = {};
  for (const t of TABLES) out[t] = (await client.query<{ j: string }>(`SELECT (to_jsonb(x) - 'updated_at')::text AS j FROM ${t} x`)).rows.map((r) => r.j).sort();
  return out;
}
/** 看得见的结果，不含随机的 id。 */
async function result() {
  const list = (await units()).map((u) => ({ name: u.name, platform: u.platform, orderNo: u.orderNo, carrier: u.carrier, category: u.category?.name, paid: u.paid, cost: u.cost!.total, approx: u.cost!.approx }));
  return { units: list.sort((x, y) => (JSON.stringify(x) < JSON.stringify(y) ? -1 : 1)), capital: await capital(), tidy: await tidy() };
}

/** 手工算的：原币按上面的汇率折人民币，再加上运费。 */
const COSTS: Record<string, string[]> = {
  "DEMO 保温杯 480ml": ["165.00"], // 3300 ÷ 20
  "DEMO 旅行枕": ["35.00", "35.00"], // 1400 ÷ 20，两件平分
  "DEMO 咖啡壶": ["100.00"], // 2000 ÷ 20
  "DEMO Kopfhörer": ["459.00"], // (40 + 5.9) × 10
  "DEMO 毛巾 蓝": ["40.00"], // (900 + 700) ÷ 20，没标价按件平分
  "DEMO 挂钩 四个装": ["40.00"],
  "DEMO 茶壶": ["140.00"], // 10 × 14
  "DEMO 马克笔": ["30.00"], // 600 ÷ 20
  "DEMO 手工皂": ["50.00"],
  "DEMO 台灯": ["150.00"], // 100 + 70 × 100/140
  "DEMO 收纳盒": ["60.00"], // 40 + 70 × 40/140
  "DEMO 键盘": ["100.00"], // 28 + 72
};
const TOTAL = 1404;
async function expectClean() {
  const by: Record<string, string[]> = {};
  for (const u of await units()) (by[u.name] ??= []).push(u.cost!.total!);
  expect(by).toEqual(COSTS);
  expect(Object.values(COSTS).flat().reduce((s, c) => s + Number(c), 0)).toBe(TOTAL);
  expect(await capital()).toEqual({ total: TOTAL, uncosted: 0 });
  expect(await tidy()).toEqual([]);
}

describe("一本乱账", () => {
  it("照页面顺序一项项点：每项只清自己的，件数、成本、占用资金和手工算的一样；点第二次什么都不改", async () => {
    await mess();
    expect(await counts()).toEqual({ mail: 2, names: 7, price: 5, fee: 3, category: 11, review: 2 });
    // 看板启动时会先把邮件里写清楚的价格补上
    expect(await backfillMailAmounts(db)).toMatchObject({ filled: 1 });
    expect(await tidy()).toEqual([
      { kind: "mail", total: 2, extra: 6 }, { kind: "names", total: 7 }, { kind: "price", total: 4 }, { kind: "fee", total: 3 }, { kind: "category", total: 11 }, { kind: "review", total: 2 },
    ]);
    expect(await units()).toHaveLength(19);
    expect(await capital()).toEqual({ total: 523, uncosted: 5 });

    const after: [TidyKind, Awaited<ReturnType<typeof capital>>][] = [
      ["mail", { total: 543, uncosted: 5 }], // 少记的 400 日元 = 20
      ["names", { total: 543, uncosted: 5 }],
      ["price", { total: 1262, uncosted: 0 }], // 459 + 80 + 140 + 40
      ["fee", { total: TOTAL, uncosted: 0 }], // 70 + 72
      ["category", { total: TOTAL, uncosted: 0 }],
      ["review", { total: TOTAL, uncosted: 0 }],
    ];
    let left = await counts();
    for (const [kind, money] of after) {
      const sent = await click(kind);
      delete left[kind];
      expect(await counts(), `点完 ${kind}`).toEqual(left);
      expect(await capital(), `点完 ${kind}`).toEqual(money);
      expect(await units()).toHaveLength(13);

      const before = await dump();
      const again = await send(sent);
      expect(again.every((r) => r.status === 200 || r.status === 409), `再点 ${kind}：${again.map((r) => r.text).join()}`).toBe(true);
      await units();
      expect(await dump(), `再点 ${kind}`).toEqual(before);
      left = await counts();
    }
    await expectClean();
  }, 120_000);

  it("换几种顺序点（先补价格再核对件数、先统一写法再记转运费、整个倒过来）：最后完全一样", async () => {
    const orderings: TidyKind[][] = [
      ["mail", "names", "price", "fee", "category", "review"],
      ["price", "mail", "names", "fee", "category", "review"],
      ["names", "fee", "price", "review", "category", "mail"],
      ["review", "category", "fee", "price", "names", "mail"],
    ];
    let first: Awaited<ReturnType<typeof result>> | undefined;
    for (const sequence of orderings) {
      if (first) {
        await close();
        await open();
      }
      await mess();
      await backfillMailAmounts(db);
      for (const kind of sequence) await click(kind);
      await expectClean();
      const now = await result();
      expect(now, sequence.join(" → ")).toEqual((first ??= now));
    }
  }, 240_000);
});

describe("里面还有一组重复的单", () => {
  /** 同一个保温杯，自己先录过一张：没填价格、没填包裹，单号前面多了字 */
  const twice = async () => {
    const by = await order("amazon.co.jp", `订单编号 ${jp(1)}`, [["DEMO 保温杯 480ml", 1]], { by: "user" });
    await mess();
    await backfillMailAmounts(db);
    return by.id;
  };

  it("先核对件数、再合并、再往下做：保温杯只剩一件，成本和占用资金跟没重复过一样；每步点第二次不改东西", async () => {
    const mine = await twice();
    expect((await tidy()).find((i) => i.kind === "dup")).toEqual({ kind: "dup", total: 1, extra: 1 });
    expect(await units()).toHaveLength(20);
    for (const kind of ["mail", "dup", "names", "price", "fee", "category", "review"] as const) {
      const others = Object.keys(await counts()).filter((k) => k !== kind);
      const sent = await click(kind);
      const left = Object.keys(await counts());
      expect(left, `点完 ${kind}`).not.toContain(kind);
      expect(left.every((k) => others.includes(k)), `点完 ${kind} 又冒出别的：${left}`).toBe(true);
      await units();
      const before = await dump();
      await send(sent);
      await units();
      expect(await dump(), `再点 ${kind}`).toEqual(before);
    }
    await expectClean();
    // 留下的是自己录的那张，包裹和价格从自动建的那张带过来
    expect((await units()).filter((u) => u.name.includes("保温杯"))).toMatchObject([{ orderId: mine, orderNo: jp(1), trackingNo: "DEMO10000001", cost: { total: "165.00" } }]);
  }, 120_000);

  it("先合并、最后才核对件数，结果一样", async () => {
    await twice();
    for (const kind of ["dup", "names", "fee", "price", "review", "category"] as const) await click(kind);
    if ((await counts()).mail) await click("mail");
    await expectClean();
  }, 120_000);
});

describe("帮手", () => {
  it("每个 /api/tidy 开头的接口都是 403，读写都不行，什么都没改", async () => {
    await mess();
    const mine = ROUTES.map((r) => ({ method: r.method, path: typeof r.pattern === "string" ? r.pattern : r.pattern.source.replace(/\\\//g, "/") })).filter((r) => r.path.includes("/api/tidy"));
    expect(mine.map((r) => `${r.method} ${r.path}`).sort()).toEqual(["GET /api/tidy", "GET /api/tidy/forwarder-fees", "GET /api/tidy/names", "POST /api/tidy/forwarder-fees", "POST /api/tidy/names"]);
    const bodies: Record<string, unknown> = { "/api/tidy/names": (await STEPS.names())[0]!.body, "/api/tidy/forwarder-fees": (await STEPS.fee())[0]!.body };
    const before = await dump();
    await runAs({ ...LOCAL_IDENTITY, role: "helper" }, async () => {
      for (const { method, path } of mine) {
        const r = await call(db, method, path, bodies[path]);
        expect(r.status, `${method} ${path}`).toBe(403);
        expect(r.json, `${method} ${path}`).toEqual({ ok: false, code: "helper_forbidden", message: "帮手账号不能用这个功能" });
      }
    });
    expect(await dump()).toEqual(before);
  });
});

/**
 * 还没修的问题：断言写的是应该怎样，现在做不到，所以标成 fails。
 * 修好以后这里会变红，把 .fails 去掉就行。
 */
describe("已知问题", () => {
  const applyMail = async () => send(await STEPS.mail());

  it("件数记多、又没价格，只有发货信：核对点一次就清掉，件数和金额一起改好", async () => {
    const o = await order("Amazon.co.jp", jp(1), [["DEMO 杯子", 7]], { parcels: [["DEMO10000001", "UPS"]] });
    await mail("已发货：“DEMO 杯子”", SHIP, jpMail(jp(1), [["DEMO 杯子", 1, 900]], 900, "DEMO10000001"), o.id);
    await backfillMailAmounts(db);
    await applyMail();
    expect((await counts()).mail).toBeUndefined();
  });

  it("给「邮件导入」的单选好平台：信里的 $ 认得出币种了，价格马上补上，核对那一项不会又冒出来", async () => {
    const o = await order("邮件导入", "112-0000001-0000001", [["DEMO Lamp", 1]], { by: "user" });
    await mail("Ordered: ‘DEMO Lamp’", "auto-confirm@amazon.com", "Order # 112-0000001-0000001\nOrder Total: $30.00", o.id);
    await backfillMailAmounts(db);
    await click("names");
    expect((await counts()).mail).toBeUndefined();
  });

  it("同一件货分两个包裹各发一件，记的就是 2 件：不建议改成 1 件", async () => {
    const o = await order("Amazon.co.jp", jp(1), [["DEMO 杯子", 2]], { paid: ["1980", "JPY"], parcels: [["DEMO10000001", "UPS"], ["DEMO10000002", "UPS"]] });
    for (const track of ["DEMO10000001", "DEMO10000002"]) await mail("已发货：“DEMO 杯子”", SHIP, jpMail(jp(1), [["DEMO 杯子", 1, 900]], 990, track), o.id);
    expect((await counts()).mail).toBeUndefined();
  });

  it("人在「补价格」里填过的金额，后到的确认信不该盖掉", async () => {
    const o = await order("Amazon.co.jp", jp(1), [["DEMO 杯子", 1]]);
    await call(db, "POST", "/api/stock/order-cost", { items: [{ orderId: o.id, amount: "5000", currency: "JPY" }] });
    const id = await mail("已订购：“DEMO 杯子”", CONFIRM, jpMail(jp(1), [["DEMO 杯子", 1, 900]], 990));
    await db.update(sourceRecords).set({ processStatus: "pending", processResult: null }).where(eq(sourceRecords.id, id));
    await processSourceRecord(db, id);
    expect((await db.select().from(orders))[0]!.amount).toBe("5000.0000");
  });
});

describe("数据多的时候", () => {
  it("2000 单、3000 封信：每项个数对；数据没变，再看直接用上次的", async () => {
    const chunked = async <T>(rows: T[], put: (part: T[]) => Promise<{ id: string }[]>) => {
      const ids: string[] = [];
      for (let i = 0; i < rows.length; i += 200) ids.push(...(await put(rows.slice(i, i + 200))).map((r) => r.id));
      return ids;
    };
    const no = (i: number) => `250-${String(i).padStart(7, "0")}-${String(i).padStart(7, "0")}`;
    const at = (i: number) => new Date(Date.UTC(2026, 0, 1) + i * 3_600_000);
    const all = Array.from({ length: 2000 }, (_, i) => i);
    const footer = "演示页脚 https://www.amazon.co.jp/gp/demo?x7=1&ref=demo ".repeat(60);
    const ids = await chunked(all, (part) => db.insert(orders).values(part.map((i) => ({ platform: i % 2 ? "Amazon.co.jp" : "amazon.co.jp", orderNo: no(i), status: "运输中", orderedAt: at(i), amount: i % 5 ? "3300" : null, currency: i % 5 ? "JPY" : null }))).returning({ id: orders.id }));
    // 每 20 单有一单件数记成 7
    await chunked(all, (part) => db.insert(orderItems).values(part.map((i) => ({ orderId: ids[i]!, name: `DEMO 商品 ${i}`, quantity: i % 20 ? 1 : 7 }))).returning({ id: orderItems.id }));
    await chunked(all, (part) => db.insert(auditLogs).values(part.map((i) => ({ actor: "mail_job", action: "order.create", objectType: "order", objectId: ids[i]!, summary: "建单" }))).returning({ id: auditLogs.id }));
    await chunked(Array.from({ length: 3000 }, (_, i) => i), (part) => db.insert(sourceRecords).values(part.map((i) => ({
      source: "qq_mail", externalId: `big-${i}`, dedupeKey: `big-${i}`, receivedAt: at(i), subject: i < 2000 ? "已订购：“DEMO”" : "已发货：“DEMO”", sender: i < 2000 ? CONFIRM : SHIP,
      rawText: jpMail(no(i % 2000), [[`DEMO 商品 ${i % 2000}`, 1, 3000]], 3300) + footer, classification: "order", processStatus: "processed", processResult: { action: "order_updated", orderId: ids[i % 2000]! },
    }))).returning({ id: sourceRecords.id }));

    const timed = async () => { const start = performance.now(); const items = await counts(); return { items, ms: performance.now() - start }; };
    // 第一次要读几千封旧信：每读几封就让别的请求先走，看板不会停住
    let turns = 0;
    let counting = true;
    const tick = () => { turns++; if (counting) setImmediate(tick); };
    setImmediate(tick);
    const cold = await timed();
    counting = false;
    expect(turns).toBeGreaterThan(200);
    expect(cold.items).toEqual({ mail: 400, names: 1000, price: 400, category: 2000 });
    // 第一次看会顺带建好库存的件，写过库，所以第二次还要再数一遍；第三次起直接用上次的
    expect((await timed()).items).toEqual(cold.items);
    const again = await timed();
    expect(again.items).toEqual(cold.items);
    expect(again.ms).toBeLessThan(Math.max(200, cold.ms / 10));
  }, 240_000);
});
