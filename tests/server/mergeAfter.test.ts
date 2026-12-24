/**
 * v3.7 合并重复的订单以后还会发生什么：又来邮件、人接着改、最近删除清掉、保留的那张也删了、几件事同时来、备份再恢复。
 * 数据全是编的。
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { eq, inArray, sql } from "drizzle-orm";
import { createMemoryDb, type AppDb } from "../../server/db/client.ts";
import { applyMigrations } from "../../server/db/migrate.ts";
import {
  auditLogs, costEntries, deletedShipments, events, mediaImages, orderItemAllocations, orderItems, orderPackages, orders, orderTags, packageInbound, packageLegs, packages, reviewItems, saleLines, salesChannels, sourceRecords, stockUnits, tags, taskLinks, tasks,
} from "../../server/db/schema.ts";
import { exportLedgerBackup, importLedgerBackup } from "../../server/services/ledgerBackup.ts";
import { processSourceRecord } from "../../server/services/mailIngest.ts";
import { patchOrderFields } from "../../server/services/orders.ts";
import { refreshOrderStatus } from "../../server/services/orders/lifecycle.ts";
import { ensureStock } from "../../server/services/stock/reconcile.ts";
import { purgeExpiredTrash } from "../../server/services/trash.ts";
import { call } from "./googleFake.ts";

const DAY = 86_400_000;
const NO = "250-9300001-1000001";
const CUP = "DEMO 保温杯 480ml";
const LAMP = "DEMO 折叠台灯 暖光";
const [T1, T2, T3] = ["JD9300000001", "JD9300000002", "JD9300000003"] as const;
const AT = (h: number) => new Date(Date.UTC(2026, 11, 1) + h * 3_600_000);

let db: AppDb;
let client: PGlite;
let clear = "";
let n = 0;
beforeAll(async () => {
  process.env.FX_REFRESH = "0";
  ({ db, client } = await createMemoryDb());
  await applyMigrations(db);
  const rows = async <T>(q: string) => ((await db.execute(sql.raw(q))) as unknown as { rows: T[] }).rows;
  const empty: string[] = [];
  for (const { t } of await rows<{ t: string }>("select tablename as t from pg_tables where schemaname = 'public'")) if (!/migrations$/.test(t) && !(await rows(`select 1 from "${t}" limit 1`)).length) empty.push(`"${t}"`);
  clear = `truncate ${empty.join(", ")} cascade`;
}, 60_000);
afterAll(() => client.close());
beforeEach(async () => {
  await client.exec(clear);
  n = 0;
});

// —— 造数据、点按钮 ——
type Pkg = { no: string | null; stage?: string; legs?: number };
type Seed = { no?: string; by?: "user" | "mail_job"; items?: { name: string; quantity: number; unitPrice?: string }[]; pkgs?: Pkg[]; set?: Partial<typeof orders.$inferInsert> };
/** 直接写库：旧版本就是这样留下重复的 */
async function order(o: Seed = {}) {
  const orderNo = o.no ?? NO;
  const platform = "Amazon.co.jp";
  const [row] = await db.insert(orders).values({ platform, orderNo, mergeKey: `${platform}｜${orderNo}`, currency: "JPY", createdAt: AT(n++), ...o.set }).returning();
  const items = await db.insert(orderItems).values((o.items ?? [{ name: CUP, quantity: 1 }]).map((i) => ({ orderId: row!.id, ...i }))).returning();
  await db.insert(auditLogs).values({ actor: o.by ?? "user", action: "order.create", objectType: "order", objectId: row!.id, summary: "建单" });
  const pkgs: string[] = [];
  for (const p of o.pkgs ?? []) {
    const [x] = await db.insert(packages).values({ carrier: "京东", trackingNo: p.no, stage: p.stage ?? "in_transit", createdAt: AT(n) }).returning();
    pkgs.push(x!.id);
    await db.insert(orderPackages).values({ orderId: row!.id, packageId: x!.id });
    for (let i = 1; i <= (p.legs ?? 1); i++) await db.insert(packageLegs).values({ packageId: x!.id, seq: i, carrier: "京东", trackingNo: i === (p.legs ?? 1) ? p.no : `DEMOLEG${n}${i}`, stage: i === (p.legs ?? 1) ? (p.stage ?? "in_transit") : "at_warehouse" });
  }
  await refreshOrderStatus(db, row!.id);
  return { id: row!.id, items, pkgs };
}
const manual = (o: Seed = {}) => order({ no: `订单编号 ${NO}`, set: { amount: "3000" }, ...o });
const byMail = (o: Seed = {}) => order({ by: "mail_job", ...o });
const ok = async (method: string, path: string, body?: object) => {
  const r = await call(db, method, path, body);
  if (r.status >= 300 || r.json?.ok === false) throw new Error(`前提不成立 ${method} ${path} ${r.status} ${r.text.slice(0, 300)}`);
  return r.json;
};
const merge = (keepId: string, dropIds: string[], more: object = {}) => ok("POST", "/api/orders/merge", { keepId, dropIds, ...more });
const trashOf = async (orderId: string) => (await db.select().from(deletedShipments).where(eq(deletedShipments.orderId, orderId))).filter((r) => r.state !== "purged");
const restore = async (...orderIds: string[]) => {
  const ids = (await db.select({ id: deletedShipments.id, orderId: deletedShipments.orderId }).from(deletedShipments)).filter((r) => orderIds.includes(r.orderId)).map((r) => r.id);
  return (await ok("POST", "/api/trash/restore", { ids })) as { restored: { orderId: string }[]; failed: { reason: string }[] };
};
const back = async (...orderIds: string[]) => {
  const r = await restore(...orderIds);
  if (r.failed.length) throw new Error(`恢复失败 ${JSON.stringify(r.failed)}`);
};
const one = async (id: string) => (await db.select().from(orders).where(eq(orders.id, id)))[0];
const ids = async () => (await db.select({ id: orders.id }).from(orders)).map((o) => o.id).sort();
const goods = async (id: string) => (await db.select().from(orderItems).where(eq(orderItems.orderId, id))).map((i) => `${i.name}×${i.quantity}`).sort();
const boxes = async (id: string) => (await db.select({ no: packages.trackingNo, stage: packages.stage }).from(orderPackages).innerJoin(packages, eq(packages.id, orderPackages.packageId)).where(eq(orderPackages.orderId, id))).map((p) => `${p.no} ${p.stage}`).sort();
const unitsOf = async (id: string) => {
  await ensureStock(db);
  return db.select({ id: stockUnits.id, state: stockUnits.saleState }).from(stockUnits).innerJoin(orderItems, eq(orderItems.id, stockUnits.orderItemId)).where(eq(orderItems.orderId, id)).orderBy(stockUnits.seq);
};
const channel = async () => (await db.insert(salesChannels).values({ name: `DEMO ${++n}`, nameKey: `demo ${n}` }).onConflictDoNothing().returning())[0]?.id ?? (await db.select().from(salesChannels))[0]!.id;
const sell = async (unitIds: string[]) => (await ok("POST", "/api/sales", { unitIds, channelId: await channel(), price: "300" })).sale.id as string;
type AnyRow = Record<string, unknown>;
/** 全库内容；改动时间、版本、流水不比 */
async function dump(skip: string[] = []) {
  const rows = async <T>(q: string) => ((await db.execute(sql.raw(q))) as unknown as { rows: T[] }).rows;
  const names = (await rows<{ t: string }>("select tablename as t from pg_tables where schemaname = 'public' order by 1")).map((r) => r.t).filter((t) => !["order_list_changes", "audit_logs", ...skip].includes(t) && !/migrations$/.test(t));
  const out: Record<string, string[]> = {};
  for (const t of names) {
    const l = await rows<{ j: AnyRow }>(`select to_jsonb(x) - 'updated_at' - 'row_version' - 'target_version' as j from "${t}" x`);
    if (l.length) out[t] = l.map((r) => JSON.stringify(r.j)).sort();
  }
  return out;
}

// —— 邮件 ——
const MAIL = {
  确认: { subject: `ご注文の確認 ${NO}`, text: `Amazon.co.jp\nご注文の確認\n注文番号: ${NO}\n\n* ${CUP}\n数量: 2\n1,500 JPY\n\n合計: JPY 3000` },
  发货: { subject: `発送のお知らせ｜${NO}`, text: `Amazon.co.jp\n発送\n注文番号: ${NO}\n追跡番号: ${T1}\n配送業者: 京东` },
  签收: { subject: `配達完了｜${NO}`, text: `Amazon.co.jp\n配達完了\n注文番号: ${NO}\n追跡番号: ${T1}\n配送業者: 京东` },
  取消: { subject: `Your order has been cancelled ${NO}`, text: `Amazon.co.jp\nYour order has been cancelled.\n注文番号: ${NO}` },
};
async function letter(m: { subject: string; text: string }) {
  const key = `m${++n}`;
  const [row] = await db.insert(sourceRecords).values({ source: "qq_mail", externalId: key, dedupeKey: key, receivedAt: new Date(AT(200).getTime() + n * 60_000), sender: "auto-confirm@amazon.co.jp", subject: m.subject, rawText: m.text, classification: "order", processStatus: "pending" }).returning();
  return row!.id;
}
const read = async (id: string) => (await processSourceRecord(db, id)) as { ok: boolean; action?: string; orderId?: string; matchReason?: string; message?: string };
const mail = async (kind: keyof typeof MAIL) => read(await letter(MAIL[kind]));

/** 两张单：合掉的那张上每类东西都有一份 */
async function rich() {
  const h = await manual({ items: [{ name: CUP, quantity: 2 }], pkgs: [{ no: T1 }] });
  const m = await byMail({ items: [{ name: CUP, quantity: 2 }], pkgs: [{ no: T1, legs: 2 }, { no: T2 }, { no: T3, stage: "cancelled" }], set: { notes: CUP, remark: "门口放" } });
  for (const [i, id] of [m.pkgs[0]!, m.pkgs[1]!].entries()) {
    await db.insert(events).values([{ objectType: "package", objectId: id, occurredAt: AT(20), summary: `揽收${i}`, fingerprint: `p${i}` }, { objectType: "package", objectId: id, occurredAt: AT(21), summary: `没指纹${i}` }]);
    await db.insert(costEntries).values({ kind: "import_tax", scopeType: "package", scopeId: id, amount: "20", currency: "CNY", paidAt: AT(22) });
    await db.insert(tasks).values({ type: "follow_up", title: `查件${i}`, objectType: "package", objectId: id });
    await db.insert(mediaImages).values({ orderId: m.id, packageId: id, kind: "package", mimeType: "image/png", byteSize: 4, data: Buffer.from("demo") });
    await db.insert(packageInbound).values({ packageId: id, weightKg: "1.5" });
  }
  await db.insert(events).values([{ objectType: "order", objectId: m.id, occurredAt: AT(20), summary: "下单", fingerprint: "o1" }]);
  const [task] = await db.insert(tasks).values({ type: "follow_up", title: "催发货", objectType: "order", objectId: m.id }).returning();
  await db.insert(taskLinks).values({ taskId: task!.id, url: "https://example.com/demo", title: "DEMO" });
  await db.insert(mediaImages).values([{ orderId: m.id, orderItemId: m.items[0]!.id, kind: "product", isMain: true, mimeType: "image/png", byteSize: 4, data: Buffer.from("demo") }, { orderId: m.id, packageId: m.pkgs[2]!, kind: "package", mimeType: "image/png", byteSize: 4, data: Buffer.from("demo") }]);
  const [tag] = await db.insert(tags).values({ name: "DEMO 甲", nameKey: "demo 甲" }).returning();
  await db.insert(orderTags).values({ orderId: m.id, tagId: tag!.id });
  await db.insert(orderItemAllocations).values({ orderItemId: m.items[0]!.id, packageId: m.pkgs[1]!, quantity: 1 });
  await db.insert(sourceRecords).values({ source: "qq_mail", externalId: "old", dedupeKey: "old", receivedAt: AT(5), processStatus: "processed", processResult: { action: "order_created", orderId: m.id, packageId: m.pkgs[0]! } });
  const [u1, u2] = await unitsOf(m.id);
  await ok("POST", `/api/stock/units/${u2!.id}/costs`, { kind: "other", amount: "5", currency: "CNY", paidAt: "2026-12-03" });
  const saleId = await sell([u1!.id]);
  await ensureStock(db);
  return { h, m, saleId, sold: u1!.id };
}
const COUNTED = ["media_images", "events", "tasks", "task_links", "cost_entries", "sales", "sale_lines", "stock_units", "stock_moves", "packages", "package_legs", "package_inbound", "order_packages", "order_item_allocations", "order_tags", "source_records", "order_items", "orders"];

describe("1 合并以后又来同一个订单号的邮件：进留下的那张，不新建", () => {
  const both = async (itemsFrom: "h" | "m" = "h") => {
    const h = await manual({ items: [{ name: CUP, quantity: 2 }] });
    const m = await byMail({ items: [{ name: CUP, quantity: 2 }], pkgs: [{ no: T1 }] });
    await merge(h.id, [m.id], { itemsFrom: itemsFrom === "h" ? h.id : m.id });
    return { h, m };
  };
  it.each(["确认", "发货", "签收", "取消"] as const)("%s邮件", async (kind) => {
    const { h } = await both();
    const r = await mail(kind);
    expect(r).toMatchObject({ ok: true, action: "order_updated", orderId: h.id });
    expect(await ids()).toEqual([h.id]);
    expect(await goods(h.id)).toEqual([`${CUP}×2`]);
    expect(Number((await one(h.id))!.amount)).toBe(3000);
    expect((await boxes(h.id)).map((b) => b.split(" ")[0])).toEqual([T1]);
    expect(await unitsOf(h.id)).toHaveLength(2);
  });

  it("合并后来了邮件，再恢复合掉的那张：不报错，包裹回到它上面，两张都在", async () => {
    const { h, m } = await both();
    await mail("发货");
    await mail("签收");
    await back(m.id);
    expect(await ids()).toEqual([h.id, m.id].sort());
    expect((await boxes(m.id)).map((b) => b.split(" ")[0])).toEqual([T1]);
    expect(await boxes(h.id)).toEqual([]);
    expect([(await unitsOf(h.id)).length, (await unitsOf(m.id)).length]).toEqual([2, 2]);
  });

  it("件数以合掉的为准：信也进留下的那张，不进最近删除里的", async () => {
    const { h } = await both("m");
    const r = await mail("发货");
    expect(r.orderId).toBe(h.id);
    expect(await trashOf(h.id)).toEqual([]);
  });

  it("已经在核实队列里的老邮件，合并后点「关联」合掉的那张：进留下的那张", async () => {
    const h = await manual();
    const m = await byMail();
    const c = await byMail({ no: `\u202b${NO}` });
    await db.update(orders).set({ mergeKey: null }).where(inArray(orders.id, [m.id, c.id]));
    const r = await mail("发货");
    expect(r.action).toBe("review_enqueued");
    const [item] = await db.select().from(reviewItems);
    await merge(h.id, [m.id, c.id]);
    expect((((await db.select().from(reviewItems))[0]!.candidates) as { id: string }[]).map((x) => x.id)).toEqual([h.id]);
    await ok("POST", `/api/review-items/${item!.id}/resolve`, { action: "link_existing", targetOrderId: h.id });
    expect(await ids()).toEqual([h.id]);
    expect((await boxes(h.id)).map((b) => b.split(" ")[0])).toEqual([T1]);
  });
});

describe("2 分开留着以后又来邮件", () => {
  /** 一个订单买了两样，人分开录成两张；邮件又建了一张整单的 */
  const split = async (amounts = true) => {
    const a = await manual({ items: [{ name: CUP, quantity: 1 }], pkgs: [{ no: T1 }], set: { amount: amounts ? "1000" : null } });
    const b = await order({ no: `\u202b${NO}`, items: [{ name: LAMP, quantity: 1 }], pkgs: [{ no: T2 }], set: { amount: amounts ? "2000" : null } });
    const m = await byMail({ items: [{ name: CUP, quantity: 1 }], set: { amount: "3000" } });
    await merge(a.id, [m.id], { itemsFrom: a.id, separateIds: [b.id] });
    return { a, b, m };
  };
  const whole = { subject: `ご注文の確認 ${NO}`, text: `Amazon.co.jp\nご注文の確認\n注文番号: ${NO}\n\n* ${CUP}\n数量: 1\n1,000 JPY\n\n* ${LAMP}\n数量: 1\n2,000 JPY\n\n合計: JPY 3000` };

  it("前提：合完两张各自的件数、金额没变", async () => {
    const { a, b } = await split();
    expect([await goods(a.id), await goods(b.id)]).toEqual([[`${CUP}×1`], [`${LAMP}×1`]]);
    expect([Number((await one(a.id))!.amount), Number((await one(b.id))!.amount)]).toEqual([1000, 2000]);
  });
  it("不会再建一张", async () => {
    const { a, b } = await split();
    for (const m of [whole, MAIL.发货, MAIL.签收]) await read(await letter(m));
    expect(await ids()).toEqual([a.id, b.id].sort());
  });
  it("整单的确认邮件：整单金额不写到其中一张上", async () => {
    const { a, b } = await split();
    await read(await letter(whole));
    expect([Number((await one(a.id))!.amount), Number((await one(b.id))!.amount)]).toEqual([1000, 2000]);
  });
  it("整单的确认邮件：两张都还没金额时，也不把整单金额记给其中一张", async () => {
    const { a, b } = await split(false);
    await read(await letter(whole));
    expect([(await one(a.id))!.amount, (await one(b.id))!.amount]).toEqual([null, null]);
  });
  it("整单的确认邮件：另一张上已经有的商品，不再补到这一张上", async () => {
    const { a, b } = await split();
    await read(await letter(whole));
    expect([await goods(a.id), await goods(b.id)]).toEqual([[`${CUP}×1`], [`${LAMP}×1`]]);
    expect([(await unitsOf(a.id)).length, (await unitsOf(b.id)).length]).toEqual([1, 1]);
  });
  it("另一张那个包裹的发货、签收邮件：进另一张，不在留下的那张上又建一个包裹", async () => {
    const { a, b } = await split();
    await read(await letter({ subject: MAIL.签收.subject, text: MAIL.签收.text.replace(T1, T2) }));
    expect([await boxes(a.id), (await boxes(b.id)).map((x) => x.split(" ")[0])]).toEqual([[`${T1} in_transit`], [T2]]);
  });
  // 现在取消邮件改了状态马上又按包裹重算，哪张都不会变；以后让它生效时，这条看着别只取消一张
  it("整单取消的邮件（都还没包裹）：不会只把其中一张改成已取消", async () => {
    const a = await manual({ set: { amount: "1000" } });
    const b = await order({ no: `\u202b${NO}`, items: [{ name: LAMP, quantity: 1 }], set: { amount: "2000" } });
    const m = await byMail();
    await merge(a.id, [m.id], { separateIds: [b.id] });
    await read(await letter(MAIL.取消));
    const off = [(await one(a.id))!.status, (await one(b.id))!.status].filter((x) => x === "已取消").length;
    expect(off).not.toBe(1);
  });
});

describe("3 合并后人改了保留的单，再恢复：人改的留着，卖出不丢", () => {
  it.each(["保留的", "合掉的"] as const)("件数以%s为准：金额、备注、快递单号、加包裹、卖出", async (from) => {
    const h = await manual({ items: [{ name: CUP, quantity: 2 }], set: { amount: null } });
    const m = await byMail({ items: [{ name: CUP, quantity: 3 }], pkgs: [{ no: T1 }], set: { amount: "3000", expectedDeliveryDate: "2026-12-20" } });
    await merge(h.id, [m.id], { itemsFrom: from === "保留的" ? h.id : m.id });
    await ok("PATCH", `/api/orders/${h.id}`, { amount: "2800", currency: "JPY", notes: "人改的备注", expectedDeliveryDate: "2026-12-25" });
    await ok("POST", `/api/orders/${h.id}/packages`, { carrier: "京东", trackingNo: T2, stage: "in_transit" });
    const us = await unitsOf(h.id);
    const saleId = await sell([us[0]!.id]);
    await ok("POST", "/api/stock/list", { unitIds: [us[1]!.id], price: "199" });
    await back(m.id);
    await ensureStock(db);
    expect(await one(h.id)).toMatchObject({ amount: "2800.0000", notes: "人改的备注", expectedDeliveryDate: "2026-12-25" });
    expect((await boxes(h.id)).map((b) => b.split(" ")[0])).toEqual([T2]);
    expect((await boxes(m.id)).map((b) => b.split(" ")[0])).toEqual([T1]);
    expect([await goods(h.id), await goods(m.id)]).toEqual([[`${CUP}×2`], [`${CUP}×3`]]);
    expect(await db.select().from(saleLines)).toEqual([{ saleId, stockUnitId: us[0]!.id, active: true }]);
    const all = [...(await unitsOf(h.id)), ...(await unitsOf(m.id))];
    expect(all).toHaveLength(5);
    expect(all.find((u) => u.id === us[0]!.id)?.state).toBe("sold");
    expect(all.find((u) => u.id === us[1]!.id)?.state).toBe("listed");
  });

  it.each(["保留的", "合掉的"] as const)("件数以%s为准，合并后人把件数改了：改的数跟着那行商品走，不丢", async (from) => {
    const h = await manual({ items: [{ name: CUP, quantity: 2 }] });
    const m = await byMail({ items: [{ name: CUP, quantity: 3 }] });
    await merge(h.id, [m.id], { itemsFrom: from === "保留的" ? h.id : m.id });
    await db.update(orderItems).set({ quantity: 5 }).where(eq(orderItems.orderId, h.id));
    await ensureStock(db);
    await back(m.id);
    // 以合掉的为准时，看板上那行就是合掉的那张的，恢复时带着改过的数一起回去
    const [edited, other, was] = from === "保留的" ? [h.id, m.id, 3] : [m.id, h.id, 2];
    expect([await goods(edited), await goods(other)]).toEqual([[`${CUP}×5`], [`${CUP}×${was}`]]);
    expect([(await unitsOf(edited)).length, (await unitsOf(other)).length]).toEqual([5, was]);
  });

  it.each(["保留的", "合掉的"] as const)("件数以%s为准，合并后人改了商品名：改的名字跟着那行商品走，不丢", async (from) => {
    const h = await manual();
    const m = await byMail();
    await merge(h.id, [m.id], { itemsFrom: from === "保留的" ? h.id : m.id });
    await ok("PATCH", `/api/orders/${h.id}`, { itemName: "人改的名字" });
    await back(m.id);
    expect(await goods(from === "保留的" ? h.id : m.id)).toEqual(["人改的名字×1"]);
  });

  it("合并后人把搬过来的包裹改了单号、标了签收：恢复后改的还在", async () => {
    const h = await manual();
    const m = await byMail({ pkgs: [{ no: T1 }] });
    await merge(h.id, [m.id]);
    await ok("POST", `/api/packages/${m.pkgs[0]}/tracking`, { trackingNo: T3, carrier: "京东" });
    await ok("POST", `/api/packages/${m.pkgs[0]}/complete`, {});
    await back(m.id);
    expect(await boxes(m.id)).toEqual([`${T3} delivered`]);
    expect((await one(m.id))!.status).toBe("已签收");
  });

  it("合并后给搬过来的包裹又记了费用、待办、图片：恢复后跟着包裹走，一条不少", async () => {
    const { h, m } = await rich();
    await merge(h.id, [m.id]);
    const stay = (await db.select().from(orderPackages).where(eq(orderPackages.orderId, h.id)))[0]!.packageId;
    await ok("POST", `/api/packages/${stay}/costs`, { kind: "import_tax", amount: "33", currency: "CNY", paidAt: "2026-12-04" });
    await db.insert(tasks).values({ type: "follow_up", title: "合并后记的", objectType: "package", objectId: stay });
    await db.insert(mediaImages).values({ orderId: h.id, packageId: stay, kind: "package", mimeType: "image/png", byteSize: 4, data: Buffer.from("demo") });
    const before = await dump();
    await back(m.id);
    const after = await dump();
    for (const t of ["cost_entries", "tasks", "media_images", "sales", "sale_lines"]) expect(after[t]?.length, t).toBe(before[t]?.length);
    const alive = new Set((await db.select({ id: packages.id }).from(packages)).map((p) => p.id));
    for (const c of await db.select().from(costEntries).where(eq(costEntries.scopeType, "package"))) expect(alive.has(c.scopeId)).toBe(true);
  });
});

describe("4 合掉的过了 30 天自动清掉、或被人永久删除：搬到保留那张上的一条都不少", () => {
  const ways = {
    "过了 30 天自动清": () => purgeExpiredTrash(db, new Date(Date.now() + 31 * DAY)),
    "点「永久删除」": async (dropIds: string[]) => ok("POST", "/api/trash/purge", { ids: (await Promise.all(dropIds.map(trashOf))).flat().map((r) => r.id) }),
    "点「清空全部」": () => ok("POST", "/api/trash/purge", { all: true }),
  };
  it.each(Object.keys(ways) as (keyof typeof ways)[])("%s", async (way) => {
    for (const from of ["h", "m"] as const) {
      await client.exec(clear);
      const x = await rich();
      const was = await dump();
      await merge(x.h.id, [x.m.id], { itemsFrom: x[from].id });
      const before = await dump(["deleted_shipments"]);
      expect(before.media_images).toHaveLength(was.media_images!.length);
      expect(before.cost_entries).toHaveLength(was.cost_entries!.length);
      expect(before.tasks).toHaveLength(was.tasks!.length);
      await ways[way]([x.m.id]);
      expect(await db.select().from(deletedShipments)).toEqual([]);
      const after = await dump(["deleted_shipments"]);
      for (const t of COUNTED) expect(after[t], `${t}（以${from}为准）`).toEqual(before[t]);
      expect(after).toEqual(before);
      await ensureStock(db);
      expect((await dump(["deleted_shipments"])).stock_units).toEqual(before.stock_units);
      expect((await unitsOf(x.h.id)).some((u) => u.id === x.sold && u.state === "sold")).toBe(true);
    }
  });

  it("没到 30 天的不清", async () => {
    const { h, m } = await rich();
    await merge(h.id, [m.id]);
    await purgeExpiredTrash(db, new Date(Date.now() + 29 * DAY));
    expect(await trashOf(m.id)).toHaveLength(1);
  });

  it("三张合一张，其中一张先永久删除，再恢复另一张：来信记录、包裹、状态都对，不指着没了的单", async () => {
    for (const gone of [0, 1]) {
      await client.exec(clear);
      const a = await manual({ pkgs: [{ no: T1 }] });
      const b = await byMail({ pkgs: [{ no: T1, stage: "at_warehouse", legs: 2 }] });
      const c = await byMail({ no: `\u202b${NO}`, pkgs: [{ no: T1, stage: "delivered" }] });
      await db.insert(sourceRecords).values({ source: "qq_mail", externalId: "s", dedupeKey: "s", receivedAt: AT(5), processStatus: "processed", processResult: { linkedOrderIds: [b.id, c.id] } });
      await merge(a.id, [b.id, c.id]);
      const [dead, live] = gone === 0 ? [b, c] : [c, b];
      await ok("POST", "/api/trash/purge", { ids: (await trashOf(dead!.id)).map((r) => r.id) });
      await back(live!.id);
      const v = JSON.stringify((await db.select().from(sourceRecords))[0]!.processResult);
      expect(v.includes(dead!.id), `清掉第 ${gone + 2} 张`).toBe(false);
      expect(v.includes(live!.id), `清掉第 ${gone + 2} 张`).toBe(true);
      expect((await boxes(a.id)).map((x) => x.split(" ")[0]), `清掉第 ${gone + 2} 张：保留的单自己的包裹`).toEqual([T1]);
      expect((await boxes(live!.id)).map((x) => x.split(" ")[0])).toEqual([T1]);
    }
  });

  it("三张合一张，两张都带来同一个包裹：清掉一张、恢复另一张，清掉那张带来的包裹和费用还在保留的单上", async () => {
    const a = await manual();
    const b = await byMail({ pkgs: [{ no: T1, legs: 2 }] });
    const c = await byMail({ no: `\u202b${NO}`, pkgs: [{ no: T1 }] });
    await db.insert(costEntries).values({ kind: "import_tax", scopeType: "package", scopeId: b.pkgs[0]!, amount: "20", currency: "CNY", paidAt: AT(22) });
    await merge(a.id, [b.id, c.id]);
    await ok("POST", "/api/trash/purge", { ids: (await trashOf(b.id)).map((r) => r.id) });
    await back(c.id);
    const linked = new Set((await db.select().from(orderPackages)).map((l) => l.packageId));
    expect((await db.select().from(packages)).filter((p) => !linked.has(p.id)), "没有哪张单要的包裹").toEqual([]);
    expect(linked.has((await db.select().from(costEntries))[0]!.scopeId)).toBe(true);
    expect((await boxes(a.id)).map((x) => x.split(" ")[0])).toEqual([T1]);
  });

  it("先合乙、后合丙，丙动过乙带来的东西：先恢复乙会说清要先恢复丙；单独永久删除丙会拒绝；一起勾上就都恢复，和合并前一样", async () => {
    const a = await manual({ items: [{ name: CUP, quantity: 2 }] });
    const b = await byMail({ items: [{ name: CUP, quantity: 3 }], pkgs: [{ no: T1 }] });
    await db.insert(costEntries).values({ kind: "import_tax", scopeType: "package", scopeId: b.pkgs[0]!, amount: "20", currency: "CNY", paidAt: AT(22) });
    const costs = async () => (await dump()).cost_entries;
    const wasCosts = await costs();
    await merge(a.id, [b.id], { itemsFrom: b.id });
    const c = await byMail({ no: `\u202b${NO}`, items: [{ name: CUP, quantity: 4 }], pkgs: [{ no: T1, stage: "delivered", legs: 2 }] });
    await ensureStock(db);
    const cRows = async () => ({ goods: await goods(c.id), boxes: await boxes(c.id), status: (await one(c.id))!.status });
    const was = await cRows();
    await merge(a.id, [c.id], { itemsFrom: c.id });
    expect((await restore(b.id)).failed.map((f) => f.reason)).toEqual([expect.stringMatching(/先恢复那一张，或者一起勾上恢复/)]);
    const r = await call(db, "POST", "/api/trash/purge", { ids: (await trashOf(c.id)).map((t) => t.id) });
    expect([r.status, r.json.message]).toEqual([409, expect.stringContaining("才恢复得了")]);
    await back(b.id, c.id);
    expect(await cRows()).toEqual(was);
    expect([await goods(a.id), await goods(b.id)]).toEqual([[`${CUP}×2`], [`${CUP}×3`]]);
    expect([await boxes(a.id), await boxes(b.id)]).toEqual([[], [`${T1} in_transit`]]);
    expect(await costs()).toEqual(wasCosts);
  });

  it("先合乙、后合丙，三张的包裹有同一条轨迹：永久删除乙以后，丙还能恢复，轨迹两边都在", async () => {
    const seen = (id: string) => db.insert(events).values({ objectType: "package", objectId: id, occurredAt: AT(20), summary: "揽收", fingerprint: "same" });
    const a = await manual({ pkgs: [{ no: T1 }] });
    const b = await byMail({ pkgs: [{ no: T1 }] });
    await seen(a.pkgs[0]!);
    await seen(b.pkgs[0]!);
    await merge(a.id, [b.id]);
    const c = await byMail({ no: `\u202b${NO}`, pkgs: [{ no: T1, legs: 2 }] });
    await merge(a.id, [c.id]);
    await ok("POST", "/api/trash/purge", { ids: (await trashOf(b.id)).map((t) => t.id) });
    await back(c.id);
    expect([(await boxes(a.id)).length, (await boxes(c.id)).length]).toEqual([1, 1]);
    const at = new Set((await db.select().from(orderPackages).where(eq(orderPackages.orderId, a.id))).map((l) => l.packageId));
    expect((await db.select().from(events).where(eq(events.fingerprint, "same"))).filter((e) => at.has(e.objectId))).toHaveLength(1);
  });

  it("乙合进甲、甲又合进丙：乙要等甲恢复了才轮到；一起勾上就都恢复；甲不能单独永久删除", async () => {
    const c = await byMail({ no: `\u202b${NO}`, pkgs: [{ no: T1 }] });
    const a = await manual({ items: [{ name: CUP, quantity: 2 }] });
    const b = await byMail({ items: [{ name: CUP, quantity: 3 }], pkgs: [{ no: T1, legs: 2 }, { no: T2 }] });
    const look = async () => Promise.all([a, b, c].map(async (o) => ({ goods: await goods(o.id), boxes: await boxes(o.id), status: (await one(o.id))?.status })));
    const was = await look();
    await merge(a.id, [b.id], { itemsFrom: b.id });
    await merge(c.id, [a.id], { itemsFrom: a.id });
    expect((await restore(b.id)).failed.map((f) => f.reason)).toEqual([expect.stringMatching(/先恢复那一单/)]);
    expect((await call(db, "POST", "/api/trash/purge", { ids: (await trashOf(a.id)).map((t) => t.id) })).status).toBe(409);
    await back(b.id, a.id);
    expect(await look()).toEqual(was);
  });

  it("乙合进甲、甲又合进丙，先恢复甲再恢复乙：乙的图片、动态、待办都回到乙上", async () => {
    const a = await manual();
    const b = await byMail();
    await db.insert(mediaImages).values({ orderId: b.id, kind: "product", mimeType: "image/png", byteSize: 4, data: Buffer.from("demo") });
    await db.insert(events).values({ objectType: "order", objectId: b.id, occurredAt: AT(20), summary: "乙的动态", fingerprint: "b" });
    await db.insert(tasks).values({ type: "follow_up", title: "催乙", objectType: "order", objectId: b.id });
    await merge(a.id, [b.id]);
    const c = await order({ no: `\u202b${NO}` });
    await merge(c.id, [a.id]);
    await back(a.id);
    await back(b.id);
    const at = [(await db.select().from(mediaImages))[0]!.orderId, (await db.select().from(events).where(eq(events.fingerprint, "b")))[0]!.objectId, (await db.select().from(tasks))[0]!.objectId];
    expect(at).toEqual([b.id, b.id, b.id]);
  });

  it.each([["合着时恢复它：挂在并进去的那个包裹上", false], ["合掉的先恢复：它记的还是原来那个包裹", true]])("别的单早先删掉、和合掉的单共用一个包裹。%s", async (_, unmergeFirst) => {
    const a = await manual({ pkgs: [{ no: T1, legs: 2 }] });
    const b = await byMail({ pkgs: [{ no: T1 }] });
    const x = await order({ no: "250-9300009-1000009" });
    await db.insert(orderPackages).values({ orderId: x.id, packageId: b.pkgs[0]! });
    await ok("POST", "/api/shipments/delete", { items: [{ orderId: x.id, packageId: b.pkgs[0] }] });
    const was = (await trashOf(x.id))[0]!.payload;
    await merge(a.id, [b.id]);
    if (unmergeFirst) {
      await back(b.id);
      expect((await trashOf(x.id))[0]!.payload).toEqual(was);
    }
    await back(x.id);
    expect((await db.select().from(orderPackages).where(eq(orderPackages.orderId, x.id))).map((l) => l.packageId)).toEqual(unmergeFirst ? b.pkgs : a.pkgs);
  });

  it("合掉的单更早删过一个包裹：合掉的清掉后，那个包裹还能恢复到保留的单上", async () => {
    const h = await manual();
    const m = await byMail({ pkgs: [{ no: T1 }, { no: T2 }] });
    await db.insert(costEntries).values({ kind: "import_tax", scopeType: "package", scopeId: m.pkgs[1]!, amount: "20", currency: "CNY", paidAt: AT(22) });
    await ok("POST", "/api/shipments/delete", { items: [{ orderId: m.id, packageId: m.pkgs[1] }] });
    await merge(h.id, [m.id]);
    const own = (await trashOf(m.id)).filter((r) => r.orderDeleted).map((r) => r.id);
    await ok("POST", "/api/trash/purge", { ids: own });
    await back(h.id);
    expect((await boxes(h.id)).map((x) => x.split(" ")[0])).toEqual([T1, T2]);
    expect(await db.select().from(costEntries)).toHaveLength(1);
  });
});

describe("5 保留的那张后来自己也删了", () => {
  const del = async (id: string) => {
    for (const p of await db.select().from(orderPackages).where(eq(orderPackages.orderId, id))) await ok("POST", "/api/shipments/delete", { items: [{ orderId: id, packageId: p.packageId }], withBill: true });
    if (await one(id)) await ok("POST", "/api/shipments/delete", { items: [{ orderId: id, packageId: null }], withBill: true });
    expect(await one(id)).toBeUndefined();
  };
  /** 没卖过的才删得掉 */
  const plainPair = async (itemsFrom: "h" | "m") => {
    const h = await manual({ items: [{ name: CUP, quantity: 2 }], pkgs: [{ no: T1 }] });
    const m = await byMail({ items: [{ name: CUP, quantity: 3 }], pkgs: [{ no: T1, legs: 2 }, { no: T2 }] });
    for (const id of m.pkgs) {
      await db.insert(costEntries).values({ kind: "import_tax", scopeType: "package", scopeId: id, amount: "20", currency: "CNY", paidAt: AT(22) });
      await db.insert(events).values({ objectType: "package", objectId: id, occurredAt: AT(20), summary: "揽收", fingerprint: id });
    }
    await db.insert(mediaImages).values({ orderId: m.id, orderItemId: m.items[0]!.id, kind: "product", isMain: true, mimeType: "image/png", byteSize: 4, data: Buffer.from("demo") });
    await db.insert(tasks).values({ type: "follow_up", title: "催发货", objectType: "order", objectId: m.id });
    await ensureStock(db);
    const before = await dump();
    await merge(h.id, [m.id], { itemsFrom: itemsFrom === "h" ? h.id : m.id });
    return { h, m, before };
  };
  const SAME = ["orders", "order_items", "packages", "package_legs", "order_packages", "cost_entries", "events", "media_images", "tasks"];

  it.each(["h", "m"] as const)("件数以 %s 为准：删保留的 → 恢复保留的 → 恢复合掉的，和合并前一样", async (from) => {
    const { h, m, before } = await plainPair(from);
    await del(h.id);
    expect((await restore(m.id)).failed.map((f) => f.reason).join()).toMatch(/先恢复那一单/);
    await back(h.id);
    await back(m.id);
    await ensureStock(db);
    const after = await dump();
    for (const t of SAME) expect(after[t], t).toEqual(before[t]);
    expect(after.stock_units).toHaveLength(before.stock_units!.length);
  });

  it("两张一起勾上恢复，也能成", async () => {
    const { h, m, before } = await plainPair("m");
    await del(h.id);
    expect((await restore(h.id, m.id)).failed).toEqual([]);
    const after = await dump();
    for (const t of SAME) expect(after[t], t).toEqual(before[t]);
  });

  it.each(["h", "m"] as const)("件数以 %s 为准：里面还合着别的单，永久删除保留的会拒绝，说清是哪张；什么都没动，两张还能恢复", async (from) => {
    const { h, m, before } = await plainPair(from);
    await del(h.id);
    const was = await dump();
    const r = await call(db, "POST", "/api/trash/purge", { ids: (await trashOf(h.id)).map((t) => t.id) });
    expect([r.status, r.json.code, r.json.message]).toEqual([409, "merged_inside", expect.stringMatching(new RegExp(`「${CUP}」要靠「${CUP}」才恢复得了.*一起勾上恢复.*一起勾上永久删除`))]);
    expect(await dump()).toEqual(was);
    await back(h.id, m.id);
    const after = await dump();
    for (const t of SAME) expect(after[t], t).toEqual(before[t]);
  });

  it("保留的和合掉的一起勾上永久删除、清空全部：都清掉", async () => {
    for (const all of [false, true]) {
      await client.exec(clear);
      const { h, m } = await plainPair("m");
      await del(h.id);
      await ok("POST", "/api/trash/purge", all ? { all: true } : { ids: [...(await trashOf(h.id)), ...(await trashOf(m.id))].map((r) => r.id) });
      expect(await db.select().from(deletedShipments)).toEqual([]);
    }
  });

  it("到期自动清：合掉的那张晚到期，保留的那张连同包裹都等它；一起到期才清", async () => {
    const { h, m, before } = await plainPair("m");
    await del(h.id);
    const day = (n: number) => new Date(Date.now() + n * DAY);
    await db.update(deletedShipments).set({ purgeAt: day(40) }).where(eq(deletedShipments.orderId, m.id));
    const was = await dump();
    await purgeExpiredTrash(db, day(31));
    expect(await dump()).toEqual(was);
    await back(h.id, m.id);
    const after = await dump();
    for (const t of SAME) expect(after[t], t).toEqual(before[t]);
    await merge(h.id, [m.id]);
    await del(h.id);
    await purgeExpiredTrash(db, day(31));
    expect(await db.select().from(deletedShipments)).toEqual([]);
  });

  it("只删了保留那张上搬过来的一个包裹，再恢复合掉的，再恢复那个包裹：包裹和费用都在", async () => {
    const { h, m } = await plainPair("h");
    await ok("POST", "/api/shipments/delete", { items: [{ orderId: h.id, packageId: m.pkgs[1] }] });
    const [box] = await trashOf(h.id);
    await back(m.id);
    // 那个包裹是合掉的单带来的，单子回来后归它：按编号找
    expect(await ok("POST", "/api/trash/restore", { ids: [box!.id] })).toMatchObject({ failed: [] });
    expect([...(await boxes(h.id)), ...(await boxes(m.id))].map((x) => x.split(" ")[0]).sort()).toEqual([T1, T1, T2]);
    expect((await db.select().from(costEntries)).reduce((s, c) => s + Number(c.amount), 0)).toBe(40);
  });
});

describe("6 几件事同时来", () => {
  /** 让第二件事从头到尾各个时刻插进来 */
  const waits = [0, 1, 2, 4, 8, 15, 30, 60];
  const later = <T>(ms: number, run: () => Promise<T>) => new Promise<T>((res, rej) => void setTimeout(() => run().then(res, rej), ms));

  it("合并的同时来邮件：信进留下的那张，不多建，不留半截", async () => {
    for (const flip of [false, true]) for (const ms of waits) {
      await client.exec(clear);
      const h = await manual({ items: [{ name: CUP, quantity: 2 }] });
      const m = await byMail({ items: [{ name: CUP, quantity: 2 }] });
      const id = await letter(MAIL.发货);
      const doMerge = () => merge(h.id, [m.id]);
      const [, r] = flip ? await Promise.all([later(ms, doMerge), read(id)]) : await Promise.all([doMerge(), later(ms, () => read(id))]);
      if (!r.ok) await read(id);
      const now = `${flip ? "信先" : "合并先"} ${ms}ms ${JSON.stringify(r)}`;
      expect(await ids(), now).toEqual([h.id]);
      const inQueue = await db.select().from(reviewItems);
      if (!inQueue.length) expect((await boxes(h.id)).map((b) => b.split(" ")[0]), now).toEqual([T1]);
      expect(await db.select().from(packages), now).toHaveLength(inQueue.length ? 0 : 1);
      expect(await unitsOf(h.id), now).toHaveLength(2);
    }
  });

  it("同时点两次合并、又同时反过来合：只成一次，最后剩一张", async () => {
    for (const ms of waits) {
      await client.exec(clear);
      const { h, m } = await rich();
      const go = (keepId: string, drop: string) => call(db, "POST", "/api/orders/merge", { keepId, dropIds: [drop] });
      const rs = await Promise.all([go(h.id, m.id), later(ms, () => go(h.id, m.id)), later(ms, () => go(m.id, h.id))]);
      expect(rs.filter((r) => r.json.merged === 1), `${ms}ms`).toHaveLength(1);
      expect(await ids()).toHaveLength(1);
      expect(await db.select().from(deletedShipments)).toHaveLength(1);
      expect(await db.select().from(saleLines)).toHaveLength(1);
    }
  });

  it.each(["保留的", "合掉的"] as const)("合并的同时有人改%s那张：说保存成功的，改的内容一定还在", async (which) => {
    for (const flip of [false, true]) for (const ms of waits) {
      await client.exec(clear);
      const h = await manual({ set: { amount: "3000", expectedDeliveryDate: null } });
      const m = await byMail({ set: { expectedDeliveryDate: "2026-12-20", fieldLocks: { expectedDeliveryDate: { locked: true } } as never } });
      const target = which === "保留的" ? h.id : m.id;
      const edit = () => call(db, "PATCH", `/api/orders/${target}`, { remark: undefined, notes: "人刚写的", expectedVersion: 1 });
      const doMerge = () => merge(h.id, [m.id]);
      const [, e] = flip ? await Promise.all([later(ms, doMerge), edit()]) : await Promise.all([doMerge(), later(ms, edit)]);
      const now = `${flip ? "先改" : "先合"} ${ms}ms → ${e.status} ${e.text.slice(0, 120)}`;
      const o = (await one(h.id))!;
      expect(o.expectedDeliveryDate, now).toBe("2026-12-20");
      expect(Object.keys(o.fieldLocks as object), `${now}：合过来的锁`).toContain("expectedDeliveryDate");
      if (e.status === 200) expect(o.notes, now).toContain("人刚写的");
    }
  });

  /** 保存那一下：刚读完单子，合并正好插进来做完，再接着写 */
  it.each(["保留的", "合掉的"] as const)("保存%s那张时合并正好插在读和写之间：合过来的锁不丢，说成功的就真写上了", async (which) => {
    const h = await manual({ set: { amount: "3000", expectedDeliveryDate: null } });
    const m = await byMail({ set: { expectedDeliveryDate: "2026-12-20", fieldLocks: { expectedDeliveryDate: { locked: true } } as never } });
    let done = false;
    const go = async () => void (done || ((done = true), await merge(h.id, [m.id])));
    const slow = new Proxy(db, {
      get(t, k) {
        if (k === "select" && !done) return () => ({ from: (x: typeof orders) => ({ where: async (w: ReturnType<typeof eq>) => { const r = await db.select().from(x).where(w); await go(); return r; } }) });
        const v = Reflect.get(t, k) as unknown;
        return typeof v === "function" ? v.bind(t) : v;
      },
    });
    const r = await patchOrderFields(slow, which === "保留的" ? h.id : m.id, { notes: "人刚写的" });
    await go(); // 改成先锁单再读的话，合并只能排在后面
    const o = (await one(h.id))!;
    expect(Object.keys(o.fieldLocks as object)).toContain("expectedDeliveryDate");
    if (r.ok) expect(o.notes).toContain("人刚写的");
  });

  it("合并的同时卖出一件：卖出要么成了还在，要么没成；件数不多不少", async () => {
    for (const ms of waits) {
      await client.exec(clear);
      const h = await manual({ items: [{ name: CUP, quantity: 2 }] });
      const m = await byMail({ items: [{ name: CUP, quantity: 2 }] });
      const u = (await unitsOf(m.id))[0]!.id;
      const channelId = await channel();
      const [, s] = await Promise.all([merge(h.id, [m.id]), later(ms, () => call(db, "POST", "/api/sales", { unitIds: [u], channelId, price: "300" }))]);
      expect(await db.select().from(saleLines), `${ms}ms ${s.text.slice(0, 80)}`).toHaveLength(s.status === 200 ? 1 : 0);
      expect(await unitsOf(h.id)).toHaveLength(2);
    }
  });

  it("合并的同时有人恢复上一张、清空最近删除：不死锁，单子不丢", async () => {
    for (const ms of waits) {
      await client.exec(clear);
      const a = await manual();
      const b = await byMail();
      const c = await byMail({ no: `\u202b${NO}` });
      await merge(a.id, [b.id]);
      const t = (await trashOf(b.id))[0]!.id;
      const [, r] = await Promise.all([merge(a.id, [c.id]), later(ms, () => call(db, "POST", "/api/trash/restore", { ids: [t] }))]);
      expect(r.json.failed, `${ms}ms`).toEqual([]);
      expect(await ids()).toEqual([a.id, b.id].sort());
      expect(await trashOf(c.id)).toHaveLength(1);
    }
  });
});

describe("7 导出台账、备份再恢复后，合掉的单还能恢复", () => {
  it.each(["h", "m"] as const)("件数以 %s 为准：在备份恢复出来的库里恢复，和在原来的库里恢复一样", async (from) => {
    const { h, m } = await rich();
    await merge(h.id, [m.id], { itemsFrom: from === "h" ? h.id : m.id });
    const file = JSON.parse(JSON.stringify(await exportLedgerBackup(db)));
    const ORDER = [h.id, m.id];
    const other = await createMemoryDb();
    const mine = db;
    try {
      await applyMigrations(other.db);
      await importLedgerBackup(other.db, file);
      await back(m.id);
      await ensureStock(db);
      const here = await dump();
      db = other.db;
      expect(await ids()).toEqual([h.id]);
      await back(m.id);
      await ensureStock(db);
      const there = await dump();
      expect(await ids()).toEqual(ORDER.sort());
      for (const t of COUNTED.filter((x) => !["stock_moves", "stock_units"].includes(x))) expect(there[t], t).toEqual(here[t]);
      expect(there.stock_units).toHaveLength(here.stock_units!.length);
    } finally {
      db = mine;
      await other.client.close();
    }
  });

  it("三张合一张，备份再恢复后一张一张恢复，也和原来的库一样", async () => {
    const a = await manual({ pkgs: [{ no: T1 }] });
    const b = await byMail({ pkgs: [{ no: T1, stage: "at_warehouse", legs: 2 }] });
    const c = await byMail({ no: `\u202b${NO}`, pkgs: [{ no: T1, stage: "delivered" }] });
    const before = await dump();
    await merge(a.id, [b.id, c.id]);
    const file = JSON.parse(JSON.stringify(await exportLedgerBackup(db)));
    const other = await createMemoryDb();
    const mine = db;
    try {
      await applyMigrations(other.db);
      await importLedgerBackup(other.db, file);
      db = other.db;
      await back(b.id);
      await back(c.id);
      const there = await dump();
      for (const t of ["orders", "order_items", "packages", "package_legs", "order_packages"]) expect(there[t], t).toEqual(before[t]);
    } finally {
      db = mine;
      await other.client.close();
    }
  });
});

describe("合并以后退回 v3.6.0，又升回来", () => {
  // 旧版的最近删除：列表、恢复、清空、到期清理，都只查 state = 'trash'
  const old = async (q: string) => ((await db.execute(sql.raw(q))) as unknown as { rows: AnyRow[] }).rows;

  it("合掉的单旧版看不到，清空也清不掉；人删的照旧；升回来能完整恢复", async () => {
    const { h, m } = await rich();
    const x = await order({ no: "250-9300009-1000009" });
    const was = await dump(["notion_mirrors", "stock_units", "stock_moves"]);
    await merge(h.id, [m.id]);
    await ok("POST", "/api/shipments/delete", { items: [{ orderId: x.id }] });
    expect((await old("select order_id from deleted_shipments where state = 'trash'")).map((r) => r.order_id)).toEqual([x.id]);
    expect((await ok("GET", "/api/trash")).items.map((i: { orderId: string }) => i.orderId).sort()).toEqual([m.id, x.id].sort());
    await back(x.id);
    await old("delete from deleted_shipments where state = 'trash'");
    await back(m.id);
    expect(await dump(["notion_mirrors", "stock_units", "stock_moves"])).toEqual(was);
  });

  it("合掉的单照样能永久删除、清空全部、到期自动清", async () => {
    for (const how of ["purge", "all", "expired"]) {
      await client.exec(clear);
      const a = await manual();
      const b = await byMail();
      await merge(a.id, [b.id]);
      const [t] = await trashOf(b.id);
      if (how === "expired") {
        await db.update(deletedShipments).set({ purgeAt: AT(1) });
        await purgeExpiredTrash(db, AT(2));
      } else await ok("POST", "/api/trash/purge", how === "all" ? { all: true } : { ids: [t!.id] });
      expect(await db.select().from(deletedShipments), how).toEqual([]);
    }
  });
});

describe("两张单各记过同一笔包裹费", () => {
  const fee = (packageId: string, more: Partial<typeof costEntries.$inferInsert> = {}) => db.insert(costEntries).values({ kind: "forwarding_fee", scopeType: "package", scopeId: packageId, amount: "30", currency: "CNY", paidAt: AT(50), ...more });
  const pair = async (more: Partial<typeof costEntries.$inferInsert> = {}) => {
    const a = await manual({ pkgs: [{ no: T1 }] });
    const b = await byMail({ pkgs: [{ no: T1 }] });
    await fee(a.pkgs[0]!);
    await fee(b.pkgs[0]!, more);
    return ((await merge(a.id, [b.id])).notes as string[]).filter((x) => /一样的费用/.test(x));
  };

  it("种类、金额、币种、日期都一样：合并后说一声可能记重了，两笔都还在", async () => {
    expect(await pair({ paidAt: AT(52) })).toEqual([expect.stringMatching(new RegExp(`包裹 ${T1} 有两笔一样的费用（转运费 30 CNY，2026-12-03 付），可能记重了`))]);
    expect(await db.select().from(costEntries)).toHaveLength(2);
  });

  it.each([["种类", { kind: "import_tax" }], ["金额", { amount: "31" }], ["币种", { currency: "JPY" }], ["日期", { paidAt: AT(80) }]])("%s不一样的不提醒", async (_, more) => {
    expect(await pair(more)).toEqual([]);
  });

  it("本来就在一个包裹上的两笔不提醒：不是合并弄出来的", async () => {
    const a = await manual({ pkgs: [{ no: T1 }] });
    const b = await byMail({ pkgs: [{ no: T1 }] });
    await fee(b.pkgs[0]!);
    await fee(b.pkgs[0]!);
    expect(((await merge(a.id, [b.id])).notes as string[]).filter((x) => /一样的费用/.test(x))).toEqual([]);
  });
});
