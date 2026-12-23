/** 邮件里的到货日：写进订单、后来的信为准、手动定的不动、旧信只补空一次、走转运的放到仓那一项。数据都是编的。 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { eq, sql } from "drizzle-orm";
import { createMemoryDb, type AppDb } from "../../server/db/client.ts";
import { applyMigrations } from "../../server/db/migrate.ts";
import { auditLogs, events, orderPackages, orders, packages, sourceRecords } from "../../server/db/schema.ts";
import { packageEta } from "../../server/services/eta.ts";
import { backfillMailArrivals } from "../../server/services/mailIngest/arrivals.ts";
import { importManualSources } from "../../server/services/mailIngest/manualImport.ts";
import { processSourceRecord } from "../../server/services/mailIngest/process.ts";
import { upsertSourceRecord } from "../../server/services/mailIngest/sourceStore.ts";
import { createOrder, patchOrderFields } from "../../server/services/orders/writes.ts";
import { setPackageRoute } from "../../server/services/packageRoute.ts";
import { boardToday, loadStock } from "../../server/services/stock/view.ts";
import { transitMap } from "../../server/services/transitMap.ts";

const NO = "999-0000000-0000001";
const DAY = 86_400_000;
const dayFromNow = (n: number) => new Date(Date.now() + 8 * 3_600_000 + n * DAY).toISOString().slice(0, 10);
const zh = (day: string) => `${Number(day.slice(5, 7))}月${Number(day.slice(8))}日`;

let db: AppDb;
let client: PGlite;
let n = 0;

beforeEach(async () => {
  const mem = await createMemoryDb();
  db = mem.db;
  client = mem.client;
  await applyMigrations(db);
});
afterEach(async () => {
  await client.close();
});

async function mail(line: string, receivedAt: Date, orderNo = NO) {
  const r = await upsertSourceRecord(db, {
    source: "qq_mail",
    externalId: `demo-${++n}`,
    receivedAt,
    subject: "已发货：DEMO 保温杯",
    sender: "shipment-tracking@amazon.co.jp",
    rawText: `您的包裹已发货\n已配送\n正在派件\n已送达\n\n${line}\n\n订单编号 ${orderNo}\n* DEMO 保温杯\n数量: 1\n运单号: DEMO${orderNo.slice(-4)}77\n`,
  });
  if (!r.inserted) throw new Error("没存进去");
  return r.record.id;
}
const take = async (line: string, receivedAt: Date, orderNo?: string) => {
  const id = await mail(line, receivedAt, orderNo);
  const r = await processSourceRecord(db, id);
  expect(r.ok).toBe(true);
  return id;
};
const theOrder = async (orderNo = NO) => (await db.select().from(orders).where(eq(orders.orderNo, orderNo)))[0]!;
/** 装成升级前处理过的样子：没记过到货日，订单也空着 */
async function asBefore() {
  await db.execute(sql`UPDATE source_records SET process_result = process_result - 'arrivalDay'`);
  await db.execute(sql`UPDATE orders SET expected_delivery_date = NULL, system_eta = NULL WHERE coalesce(field_locks -> 'expectedDeliveryDate' ->> 'locked', 'false') <> 'true'`);
}

describe("新邮件", () => {
  it("到货日写进订单；后来的信改了就用后来的，后补进来的旧信不能盖回去", async () => {
    await take("将于 12月16日 送达", new Date("2026-12-10T03:00:00Z"));
    expect(await theOrder()).toMatchObject({ expectedDeliveryDate: "2026-12-16", systemEta: "2026-12-16" });
    await take("将于 12月18日 送达", new Date("2026-12-12T03:00:00Z"));
    expect((await theOrder()).expectedDeliveryDate).toBe("2026-12-18");
    await take("将于 12月14日 送达", new Date("2026-12-09T03:00:00Z"));
    expect((await theOrder()).expectedDeliveryDate).toBe("2026-12-18");
    // 没写日期的信不清空
    await take("请留意查收", new Date("2026-12-13T03:00:00Z"));
    expect((await theOrder()).expectedDeliveryDate).toBe("2026-12-18");
  });

  it("手动定过的不动，邮件的日期记在旁边", async () => {
    await take("将于 12月16日 送达", new Date("2026-12-10T03:00:00Z"));
    await patchOrderFields(db, (await theOrder()).id, { expectedDeliveryDate: "2026-12-30" });
    await take("将于 12月18日 送达", new Date("2026-12-12T03:00:00Z"));
    expect(await theOrder()).toMatchObject({ expectedDeliveryDate: "2026-12-30", systemEta: "2026-12-18" });
  });
});

describe("手动粘贴的信", () => {
  const text = (line: string) => `已发货：DEMO 保温杯\n您的包裹已发货\n\n${line}\n\n订单编号 ${NO}\n* DEMO 保温杯\n数量: 1\n运单号: DEMO000177\n`;
  const paste = (line: string) => importManualSources(db, { items: [{ text: text(line), from: "shipment-tracking@amazon.co.jp" }] });

  it("「明天」不按粘贴那天算；写了几月几日的照填，过去的也行", async () => {
    await paste("将于 明天 送达");
    expect((await theOrder()).expectedDeliveryDate).toBeNull();
    const day = dayFromNow(-4);
    await paste(`将于 ${zh(day)} 送达`);
    expect((await theOrder()).expectedDeliveryDate).toBe(day);
  });

  it("补旧单也一样", async () => {
    await paste("将于 明天 送达");
    await asBefore();
    expect(await backfillMailArrivals(db)).toEqual({ read: 1, filled: 0 });
  });
});

describe("补旧单", () => {
  it("只补空着的，用最后那封说的；第二次不再读", async () => {
    await take("将于 12月18日 送达", new Date("2026-12-12T03:00:00Z"));
    await take("将于 12月16日 送达", new Date("2026-12-10T03:00:00Z"));
    await take("将于 12月20日 送达", new Date("2026-12-12T03:00:00Z"), "999-0000000-0000002");
    await asBefore();
    await db.update(orders).set({ expectedDeliveryDate: "2026-12-25" }).where(eq(orders.orderNo, "999-0000000-0000002"));

    expect(await backfillMailArrivals(db)).toEqual({ read: 3, filled: 1 });
    expect(await theOrder()).toMatchObject({ expectedDeliveryDate: "2026-12-18", systemEta: "2026-12-18" });
    expect((await theOrder("999-0000000-0000002")).expectedDeliveryDate).toBe("2026-12-25");
    expect(await db.select().from(auditLogs).where(eq(auditLogs.action, "order.mail_arrival"))).toHaveLength(1);

    // 用户后来清空了也不会再补回来
    await db.update(orders).set({ expectedDeliveryDate: null });
    expect(await backfillMailArrivals(db)).toEqual({ read: 0, filled: 0 });
    expect((await theOrder()).expectedDeliveryDate).toBeNull();
  });

  it("手动定过的单不动，只记下系统日期", async () => {
    await take("将于 12月16日 送达", new Date("2026-12-10T03:00:00Z"));
    await patchOrderFields(db, (await theOrder()).id, { expectedDeliveryDate: "2026-12-30" });
    await asBefore();
    await db.update(orders).set({ systemEta: null });
    expect((await backfillMailArrivals(db)).filled).toBe(0);
    expect(await theOrder()).toMatchObject({ expectedDeliveryDate: "2026-12-30", systemEta: "2026-12-16" });
  });

  it("当时进了核实队列的信按单号对上；信上原来的处理结果还在", async () => {
    await createOrder(db, { platform: "Amazon.co.jp", orderNo: NO });
    const id = await mail("将于 12月16日 送达", new Date("2026-12-10T03:00:00Z"));
    await db.update(sourceRecords).set({ processStatus: "processed", processResult: { action: "review_enqueued", reviewItemId: "demo" } }).where(eq(sourceRecords.id, id));
    expect(await backfillMailArrivals(db)).toEqual({ read: 1, filled: 1 });
    expect((await theOrder()).expectedDeliveryDate).toBe("2026-12-16");
    const [row] = await db.select().from(sourceRecords).where(eq(sourceRecords.id, id));
    expect(row!.processResult).toMatchObject({ action: "review_enqueued", reviewItemId: "demo", arrivalDay: "2026-12-16" });
    expect(row!.processResult).not.toHaveProperty("orderId");
  });
});

describe("到仓和到手分开", () => {
  /** 一单一件一个包裹，邮件说 day 送达 */
  async function onTheWay(day: string, opts: { forwarding?: boolean; track?: string } = {}) {
    await take(`将于 ${zh(day)} 送达`, new Date(Date.now() - 5 * DAY));
    const [p] = await db.select({ id: packages.id }).from(packages).innerJoin(orderPackages, eq(orderPackages.packageId, packages.id));
    if (opts.forwarding) await setPackageRoute(db, p!.id, "forwarding");
    if (opts.track) await db.insert(events).values({ objectType: "package", objectId: p!.id, occurredAt: new Date(Date.now() - DAY), summary: opts.track });
    return p!.id;
  }
  const dates = async () => (await loadStock(db)).units[0]!.dates;
  const arriving = async () => (await boardToday(db)).todos.find((t) => t.kind === "arriving")!.total;

  it("直邮：就是到手日期，今明到货算它", async () => {
    const day = dayFromNow(1);
    const id = await onTheWay(day);
    expect(await dates()).toEqual([{ kind: "inhand", day, source: "mail", actual: false }]);
    expect(await arriving()).toBe(1);
    expect(await packageEta(db, id)).toMatchObject({ eta: day, warehouse: null });
  });

  it("转运：放到仓那一项，到手不拿它充数，今明到货也不算", async () => {
    const day = dayFromNow(1);
    const id = await onTheWay(day, { forwarding: true });
    expect(await dates()).toEqual([
      { kind: "warehouse", day, source: "mail", actual: false },
      { kind: "inhand", day: null, source: null, actual: false },
    ]);
    expect(await arriving()).toBe(0);
    expect(await packageEta(db, id)).toMatchObject({ eta: null, warehouse: { day, arrived: false } });
    expect((await transitMap(db)).packages[0]!.eta).toBeNull();
  });

  it("转运：估出来的到手日比到仓日还早就不写，晚的照常写", async () => {
    // 五票签收过的，都走了 3 天
    const now = Date.now();
    for (let i = 0; i < 5; i++) {
      const [d] = await db.insert(packages).values({ trackingNo: `DEMODONE${i}`, stage: "delivered" }).returning();
      for (const ago of [43, 40]) await db.insert(events).values({ objectType: "package", objectId: d!.id, occurredAt: new Date(now - ago * DAY), summary: "DEMO" });
    }
    const day = dayFromNow(1);
    const id = await onTheWay(day, { forwarding: true });
    const start = async (ago: number) => {
      await db.delete(events).where(eq(events.objectId, id));
      await db.insert(events).values({ objectType: "package", objectId: id, occurredAt: new Date(Date.now() - ago * DAY), summary: "运输中" });
    };
    await start(20);
    expect((await dates())[1]).toEqual({ kind: "inhand", day: null, source: null, actual: false });
    expect(await packageEta(db, id)).toMatchObject({ estimate: null, warehouse: { day, arrived: false } });
    await start(1);
    expect((await dates())[1]).toMatchObject({ kind: "inhand", day: dayFromNow(2), source: "estimate" });
    expect((await packageEta(db, id))!.estimate).toMatchObject({ likely: dayFromNow(2) });
  });

  it("转运又手动定过：手动的是到手，邮件的还是到仓", async () => {
    const day = dayFromNow(1);
    const id = await onTheWay(day, { forwarding: true });
    const mine = dayFromNow(9);
    await patchOrderFields(db, (await theOrder()).id, { expectedDeliveryDate: mine });
    expect(await dates()).toEqual([
      { kind: "warehouse", day, source: "mail", actual: false },
      { kind: "inhand", day: mine, source: "manual", actual: false },
    ]);
    expect(await packageEta(db, id)).toMatchObject({ eta: mine, manual: true, warehouse: { day, arrived: false } });
  });

  it("转运已经到过仓：用轨迹里那天，不再说到仓晚了", async () => {
    const id = await onTheWay(dayFromNow(-3), { forwarding: true, track: "已到仓" });
    expect((await dates())[0]).toEqual({ kind: "warehouse", day: dayFromNow(-1), source: "track", actual: true });
    expect((await packageEta(db, id))!.warehouse).toEqual({ day: dayFromNow(-1), arrived: true });
  });

  it("过了日子还没到：带上过了几天，不算今明到货", async () => {
    await onTheWay(dayFromNow(-3));
    expect(await dates()).toEqual([{ kind: "inhand", day: dayFromNow(-3), source: "mail", actual: false, overdue: 3 }]);
    expect(await arriving()).toBe(0);
  });

  it("到仓的日子过了还没到仓，也带上过了几天", async () => {
    await onTheWay(dayFromNow(-3), { forwarding: true });
    expect((await dates())[0]).toMatchObject({ kind: "warehouse", overdue: 3 });
  });
});
