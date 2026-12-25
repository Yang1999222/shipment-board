/** 取消信：整单、只取消一样、之后又发货、人恢复。单号、商品全是编的。 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { eq } from "drizzle-orm";
import type { MailFix, StockPage } from "../../shared/contracts/stock.ts";
import { createMemoryDb, type AppDb } from "../../server/db/client.ts";
import { applyMigrations } from "../../server/db/migrate.ts";
import { auditLogs, orderItemAllocations, orderItems, orderPackages, orders, packages, reviewItems } from "../../server/db/schema.ts";
import { processSourceRecord } from "../../server/services/mailIngest/process.ts";
import { upsertSourceRecord } from "../../server/services/mailIngest/sourceStore.ts";
import { createOrder, refreshOrderStatus } from "../../server/services/orders.ts";
import type { ApiOrder } from "../../src/lib/ordersApi.ts";
import { apiOrderToShipments } from "../../src/lib/serverOrders.ts";
import { call } from "./googleFake.ts";

let db: AppDb;
let client: PGlite;
let n = 0;
beforeEach(async () => {
  process.env.FX_REFRESH = "0";
  ({ db, client } = await createMemoryDb());
  await applyMigrations(db);
}, 60_000);
afterEach(() => client.close());

const NO = "250-9600001-1000001";
const [CUP, LAMP] = ["DEMO 保温杯 480ml", "DEMO 折叠台灯 暖光"] as const;
const [T1, T2] = ["JD9600000001", "JD9600000002"] as const;
type Line = [name: string, quantity: number];

async function letter(subject: string, body: string, from = "auto-confirm@amazon.co.jp") {
  const r = await upsertSourceRecord(db, { source: "qq_mail", externalId: `c${++n}`, receivedAt: new Date(Date.UTC(2026, 11, 5, 0, n)), subject, sender: from, rawText: body });
  const done = await processSourceRecord(db, r.record.id);
  expect(done, JSON.stringify(done)).toMatchObject({ ok: true });
  return done as { action: string; orderId?: string };
}
const rows = (lines: Line[]) => lines.map(([name, q]) => `* ${name}\n数量: ${q}\n900 JPY\n`).join("\n");
const text = (lines: Line[], more = "") => `Amazon.co.jp\n订单编号 ${NO}\n${rows(lines)}\n${more}`;
const confirm = (...lines: Line[]) => letter("已订购：“DEMO”", text(lines));
const ship = (track: string | undefined, ...lines: Line[]) => letter("已发货：“DEMO”", text(lines, track ? `运单号: ${track}\n` : ""));
const cancelAll = () => letter(`您的订单已取消 ${NO}`, `Amazon.co.jp\n您的订单已取消，不会扣款。\n订单编号 ${NO}\n`);
const cancelSome = (...lines: Line[]) => letter(`已取消：“${lines[0]![0]}”`, text(lines));

const one = async () => {
  const all = await db.select().from(orders);
  expect(all).toHaveLength(1);
  return all[0]!;
};
const status = async () => (await one()).status;
const off = async () => (await db.select().from(orderItems)).filter((i) => i.cancelled).map((i) => i.name).sort();
const units = async () => ((await call(db, "GET", "/api/stock?size=100")).json as StockPage).units.map((u) => u.name).sort();
const boxes = async () => (await db.select().from(packages)).map((p) => `${p.trackingNo} ${p.stage}`).sort();
const restore = async (body: object = {}) => call(db, "POST", `/api/orders/${(await one()).id}/cancel/undo`, body);

describe("整单取消", () => {
  it("标成已取消，库存不再算；之后重算、再来一封确认信，都还是已取消", async () => {
    await confirm([CUP, 1], [LAMP, 2]);
    expect(await units()).toHaveLength(3);
    await cancelAll();
    expect(await status()).toBe("已取消");
    expect(await units()).toEqual([]);
    expect(await refreshOrderStatus(db, (await one()).id)).toBe("已取消");
    await confirm([CUP, 1], [LAMP, 2]);
    expect(await status()).toBe("已取消");
    expect(await db.select().from(orderItems)).toHaveLength(2);
    // 看板的卡片也写已取消，不是待发货
    const board = (await call(db, "GET", "/api/orders?view=board")).json.orders as ApiOrder[];
    expect(apiOrderToShipments(board[0]!).map((s) => [s.status, s.packageStage])).toEqual([["已取消", "cancelled"]]);
  });

  it.each([
    ["日文", "auto-confirm@amazon.co.jp", "Amazon.co.jp ご注文のキャンセル", `Amazon.co.jp\nご注文はキャンセルされました。商品の発送前のため請求されません。\n注文番号: ${NO}\n`],
    ["英文", "order-update@amazon.com", "Your Amazon.com order has been canceled", `Your Amazon.com order #${NO} has been canceled. You were not charged; the item had not shipped.\n`],
    ["德文", "order-update@amazon.de", "Ihre Amazon.de-Bestellung wurde storniert", `Bestellnummer ${NO}\nIhre Bestellung wurde storniert. Der Artikel wurde nicht versandt.\n`],
  ])("%s的取消信", async (_l, from, subject, body) => {
    const platform = from.split("@")[1]!.replace("amazon", "Amazon");
    await createOrder(db, { platform, orderNo: NO, items: [{ name: CUP, quantity: 1 }, { name: LAMP, quantity: 1 }], actor: "mail_job" });
    await letter(subject, body, from);
    expect(await status()).toBe("已取消");
  });

  it("没有商品明细的单也留得住；来一封没写单号的发货信就恢复", async () => {
    await createOrder(db, { platform: "Amazon.co.jp", orderNo: NO, actor: "mail_job" });
    await cancelAll();
    expect(await status()).toBe("已取消");
    await refreshOrderStatus(db, (await one()).id);
    await letter("ご注文の確認", `Amazon.co.jp\n注文番号: ${NO}\n`);
    expect(await status()).toBe("已取消");
    await letter("已发货", `Amazon.co.jp\n订单编号 ${NO}\n`);
    expect(await status()).toBe("待发货");
  });

  it("取消信先到、确认信后到：商品记上，还是已取消", async () => {
    await cancelAll();
    expect(await status()).toBe("已取消");
    await confirm([CUP, 1], [LAMP, 1]);
    expect(await status()).toBe("已取消");
    expect(await off()).toEqual([CUP, LAMP].sort());
  });
});

describe("只取消其中一样", () => {
  it("只有那一样取消，整单照常；核对邮件不会让人加回来", async () => {
    await confirm([CUP, 1], [LAMP, 1]);
    await cancelSome([CUP, 1]);
    expect(await off()).toEqual([CUP]);
    expect(await status()).toBe("待发货");
    expect(await units()).toEqual([LAMP]);
    const { fixes } = (await call(db, "GET", "/api/stock/mail-check")).json as { fixes: MailFix[] };
    expect(fixes.flatMap((f) => f.lines)).toEqual([]);
    // 剩下那样发货、签收，不会把取消的带回来
    await ship(T1, [LAMP, 1]);
    expect(await off()).toEqual([CUP]);
    expect(await status()).toBe("运输中");
    // 另一样后来也取消不了：已经发出
    await cancelSome([LAMP, 1]);
    expect(await off()).toEqual([CUP]);
  });

  it("两样先后都取消：整单才算取消", async () => {
    await confirm([CUP, 1], [LAMP, 1]);
    await cancelSome([CUP, 1]);
    await cancelSome([LAMP, 1]);
    expect(await status()).toBe("已取消");
  });

  it("先只知道取消的那样，确认信后到：另一样照常", async () => {
    await cancelSome([CUP, 1]);
    expect(await status()).toBe("已取消");
    await confirm([CUP, 1], [LAMP, 1]);
    expect(await off()).toEqual([CUP]);
    expect(await status()).toBe("待发货");
  });

  it("三件里取消一件、名字对不上：不动，写在最新动态里", async () => {
    await confirm([CUP, 3]);
    await cancelSome([CUP, 1]);
    expect([await off(), await status()]).toEqual([[], "待发货"]);
    expect((await one()).latestSummary).toContain("单里有 3 件");
    await cancelSome(["DEMO 完全另一样东西", 1]);
    expect([await off(), await status()]).toEqual([[], "待发货"]);
    expect((await one()).latestSummary).toContain("没有动");
  });

  it("标题说只取消了一部分、没说哪样：不动", async () => {
    await confirm([CUP, 1], [LAMP, 1]);
    await letter("Your Amazon.co.jp order has been partially canceled", `Amazon.co.jp\nOrder #${NO}\n`);
    expect([await off(), await status()]).toEqual([[], "待发货"]);
  });

  it("同一个订单号两张单：按商品名找到那张，也只取消那一样", async () => {
    const mk = async (tag: string, items: string[]) => (await db.insert(orders).values({ platform: "Amazon.co.jp", orderNo: `${tag}${NO}` }).returning()).map((o) => ({ id: o.id, items }))[0]!;
    const [a, b] = [await mk("", [CUP, LAMP]), await mk("订单编号 ", ["DEMO 无线鼠标 静音款"])];
    for (const o of [a, b]) for (const name of o.items) await db.insert(orderItems).values({ orderId: o.id, name, quantity: 1 });
    await cancelSome([CUP, 1]);
    expect(await off()).toEqual([CUP]);
    expect((await db.select().from(orders)).map((o) => o.status)).not.toContain("已取消");
  });
});

describe("同一样商品在单上有两行", () => {
  /** apart：各自分到不同的包裹，是分开买的；不是的就是记重复了，只算 1 件 */
  async function twoRows(apart: boolean, byHand = false) {
    if (byHand) await createOrder(db, { platform: "Amazon.co.jp", orderNo: NO, items: [{ name: CUP, quantity: 1 }, { name: LAMP, quantity: 1 }] } as Parameters<typeof createOrder>[1]);
    else await confirm([CUP, apart ? 2 : 1], [LAMP, 1]);
    const { id } = await one();
    const [a] = await db.update(orderItems).set({ quantity: 1 }).where(eq(orderItems.name, CUP)).returning();
    const [b] = await db.insert(orderItems).values({ orderId: id, name: CUP, quantity: 1 }).returning();
    if (!apart) return;
    const made = await db.insert(packages).values([T1, T2].map((trackingNo) => ({ carrier: "京东", trackingNo, stage: "pending_ship" }))).returning();
    await db.insert(orderPackages).values(made.map((p) => ({ orderId: id, packageId: p.id })));
    await db.insert(orderItemAllocations).values([a!, b!].map((i, k) => ({ orderItemId: i.id, packageId: made[k]!.id, quantity: 1 })));
  }
  const missing = async () => ((await call(db, "GET", "/api/stock/mail-check")).json as { fixes: MailFix[] }).fixes.flatMap((f) => f.lines);

  it.each([["记重复了的", false, 1], ["分开买的", true, 2]] as const)("%s：取消了两行一起取消，核对邮件不让人加回来；又发货一起恢复", async (_n, apart, q) => {
    await twoRows(apart);
    expect(await units()).toHaveLength(q + 1);
    await cancelSome([CUP, q]);
    expect(await off()).toEqual([CUP, CUP]);
    expect(await units()).toEqual([LAMP]);
    expect(await missing()).toEqual([]);
    await ship("JD9600000003", [CUP, q]);
    expect(await off()).toEqual([]);
    expect(await units()).toHaveLength(q + 1);
  });

  it("分开买的两件，信里只取消 1 件：不知道是哪件，不动，写在最新动态里", async () => {
    await twoRows(true);
    await cancelSome([CUP, 1]);
    expect(await off()).toEqual([]);
    expect((await one()).latestSummary).toContain("单里有 2 件");
  });

  it.each([["记重复了的", false, 1], ["分开买的", true, 2]] as const)("手动录的单，%s取消以后，同样的信又来一封：不会把剩下的那样也取消", async (_n, apart, q) => {
    await twoRows(apart, true);
    for (let i = 0; i < 2; i++) await cancelSome([CUP, q]);
    expect(await off()).toEqual([CUP, CUP]);
    expect(await units()).toEqual([LAMP]);
  });
});

describe("一个订单拆成「号」和「号-2」两张记", () => {
  const second = async (...lines: Line[]) => ((await createOrder(db, { platform: "Amazon.co.jp", orderNo: `${NO}-2`, items: lines.map(([name, quantity]) => ({ name, quantity })), actor: "user" })).order as { id: string }).id;
  const states = async () => Object.fromEntries((await db.select().from(orders)).map((o) => [o.orderNo === NO ? "号" : "号-2", o.status]));
  const pick = async (targetOrderId: string) => {
    const [r] = await db.select().from(reviewItems).where(eq(reviewItems.status, "open"));
    return call(db, "POST", `/api/review-items/${r!.id}/resolve`, { action: "link_existing", targetOrderId });
  };

  it("取消的只在「号-2」里：取消那张，整号那张照常", async () => {
    await confirm([CUP, 1]);
    await second([LAMP, 1]);
    await cancelSome([LAMP, 1]);
    expect(await states()).toEqual({ 号: "待发货", "号-2": "已取消" });
  });

  it("两张都有这一样：不猜，进核实队列；人选了哪张就取消哪张，同一封再来也不会取消另一张", async () => {
    await confirm([CUP, 1]);
    const id = await second([CUP, 1]);
    expect((await cancelSome([CUP, 1])).action).toBe("review_enqueued");
    expect(await states()).toEqual({ 号: "待发货", "号-2": "待发货" });
    expect((await pick(id)).status).toBe(200);
    expect(await states()).toEqual({ 号: "待发货", "号-2": "已取消" });
    await cancelSome([CUP, 1]);
    expect(await states()).toEqual({ 号: "待发货", "号-2": "已取消" });
  });

  it("没写是哪样：也进核实队列，选了哪张就整张取消", async () => {
    await confirm([CUP, 1]);
    const id = await second([LAMP, 1]);
    expect((await cancelAll()).action).toBe("review_enqueued");
    expect(await states()).toEqual({ 号: "待发货", "号-2": "待发货" });
    expect((await pick(id)).status).toBe(200);
    expect(await states()).toEqual({ 号: "待发货", "号-2": "已取消" });
    expect(await off()).toEqual([LAMP]);
  });
});

describe("又发货、又恢复", () => {
  it.each([["先取消后发货", false], ["发货信先到", true]] as const)("%s：都按已经发出算", async (_n, first) => {
    await confirm([CUP, 1]);
    if (first) await ship(T1, [CUP, 1]);
    await cancelAll();
    if (first) expect((await one()).latestSummary).toContain("包裹已经发出");
    if (!first) await ship(T1, [CUP, 1]);
    expect([await status(), await off(), await units()]).toEqual(["运输中", [], [CUP]]);
  });

  it("还没发出的包裹跟着取消，恢复时回到原来的样子", async () => {
    await createOrder(db, { platform: "Amazon.co.jp", orderNo: NO, items: [{ name: CUP, quantity: 1 }], package: { carrier: "京东", trackingNo: T1, stage: "pending_ship" }, actor: "mail_job" });
    await cancelAll();
    expect([await status(), await boxes()]).toEqual(["已取消", [`${T1} cancelled`]]);
    expect((await restore()).json).toMatchObject({ ok: true, status: "待发货" });
    expect([await off(), await boxes()]).toEqual([[], [`${T1} pending_ship`]]);
  });

  it("人恢复以后，再来取消信也不动，写明白", async () => {
    await confirm([CUP, 1], [LAMP, 1]);
    await cancelAll();
    expect((await restore()).status).toBe(200);
    expect(await status()).toBe("待发货");
    await cancelAll();
    expect([await status(), await off()]).toEqual(["待发货", []]);
    expect((await one()).latestSummary).toContain("你恢复过");
    expect((await db.select().from(auditLogs).where(eq(auditLogs.action, "order.cancel_undo")))).toHaveLength(1);
  });

  it("只恢复其中一样", async () => {
    await confirm([CUP, 1], [LAMP, 1]);
    await cancelAll();
    const lamp = (await db.select().from(orderItems)).find((i) => i.name === LAMP)!;
    await restore({ itemIds: [lamp.id] });
    expect([await status(), await off()]).toEqual(["待发货", [CUP]]);
  });

  it("手动加上在路上的包裹，也算没取消；人自己取消的单不会被信带回来", async () => {
    await confirm([CUP, 1]);
    await cancelAll();
    const id = (await one()).id;
    await call(db, "POST", `/api/orders/${id}/packages`, { trackingNo: T1, carrier: "京东", stage: "in_transit" });
    expect([await status(), await off()]).toEqual(["运输中", []]);
    await call(db, "POST", `/api/orders/${id}/cancel`, {});
    await ship(T2, [CUP, 1]);
    expect(await status()).toBe("已取消");
  });

  it("取消以后的退款信，不算又发货", async () => {
    await confirm([CUP, 1]);
    await cancelAll();
    await letter("Your refund for ‘DEMO’", `Amazon.co.jp\nOrder #${NO}\nThe item was never shipped. Refund issued.\n`);
    expect(await status()).toBe("已取消");
  });

  it.each(["取消申请已收到", "无法取消您的订单", "您的退货已取消", "订单确认", "Your order cannot be canceled"])("「%s」不是取消信", async (subject) => {
    await confirm([CUP, 1]);
    await letter(subject, `Amazon.co.jp\n订单编号 ${NO}\nOrders can be cancelled before they ship. 已取消的订单不会扣款。\n`);
    expect([await status(), await off()]).toEqual(["待发货", []]);
  });
});
