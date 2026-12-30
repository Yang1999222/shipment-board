/** 到了国内自提点的按「已签收」算（server/services/pickupSigned.ts）。数据是编的。 */
import type { PGlite } from "@electric-sql/pglite";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createMemoryDb, type AppDb } from "../../server/db/client.ts";
import { applyMigrations } from "../../server/db/migrate.ts";
import { auditLogs, packages, tasks } from "../../server/db/schema.ts";
import { appendPackageEvent, completePackage, correctPackageStage, createOrder, getOrder, undoCompletePackage } from "../../server/services/orders.ts";
import { listOrdersByIds } from "../../server/services/orders/queries.ts";
import { addFollowupLeg } from "../../server/services/packageLegs.ts";
import { loadStock } from "../../server/services/stock/view.ts";
import { completeTask, createTask, listTasks } from "../../server/services/tasks.ts";
import { ingestTrackWebhook, pollActivePackages, refreshPackageTrack } from "../../server/services/trackRefresh.ts";
import { packagePhase } from "../../shared/domain/packageLight.ts";

const fake = vi.hoisted(() => ({ status: "transit" as string | undefined, ok: true, events: [] as { time: string; description: string; location?: string }[] }));
vi.mock("../../scripts/providers/index.mjs", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  queryWithActiveProvider: async () => ({ ok: fake.ok, provider: "fake", status: fake.status, events: fake.events }),
}));

const T0 = Date.now();
const ago = (h: number) => new Date(T0 - h * 3_600_000).toISOString();
const PICKUP = "Item arrival at collection point for pick-up";
const NOTE = "到了自提点，按已签收算";
let db: AppDb;
let client: PGlite;
let made = 0;
beforeAll(async () => {
  ({ db, client } = await createMemoryDb());
  await applyMigrations(db);
});
afterAll(() => client.close());
beforeEach(() => Object.assign(fake, { status: "transit", ok: true, events: [] }));

type Pkg = { id: string; orderId: string; no: string };
async function fresh(no = `DEMO-PICK-${++made}`): Promise<Pkg> {
  const r = await createOrder(db, { platform: "Amazon.co.jp", orderNo: `DEMO-PICK-ORDER-${++made}`, items: [{ name: "样例水杯", quantity: 1 }], package: { carrier: "Demo Post", trackingNo: no, stage: "in_transit" } } as Parameters<typeof createOrder>[1]);
  return { id: r.order!.packages![0]!.id, orderId: r.order!.id, no };
}
type Line = [hoursAgo: number, text: string, place?: string];
const lines = (...list: Line[]) => list.map(([h, description, location]) => ({ time: ago(h), description, location }));
async function query(p: Pkg, ...list: Line[]) {
  fake.events = lines(...list);
  await refreshPackageTrack(db, p.id, { force: true });
}
const pkgOf = async (p: Pkg) => (await db.select().from(packages).where(eq(packages.id, p.id)))[0]!;
const stage = async (p: Pkg) => (await pkgOf(p)).stage;
const listed = async (p: Pkg) => (await listOrdersByIds(db, [p.orderId], "board"))[0]!;
const receivedAt = async (p: Pkg) => (await loadStock(db)).units.find((u) => u.orderId === p.orderId)!.receivedAt;
const marks = async (p: Pkg) => (await db.select().from(auditLogs).where(and(eq(auditLogs.objectId, p.id), eq(auditLogs.action, "package.pickup_signed")))).length;

describe("查件查到到了国内自提点", () => {
  it("供应商还说在路上，包裹和订单都算已签收；到手日期是到自提点那天", async () => {
    const p = await fresh();
    await query(p, [200, "Departed", "TOKYO"], [78, PICKUP, "CHINA"]);
    expect(await stage(p)).toBe("delivered");
    const row = await listed(p);
    expect(row.status).toBe("已签收");
    // 「最新动态」还是承运商那一句，不盖掉
    expect((await pkgOf(p)).latestSummary).toBe(`${PICKUP}（CHINA）`);
    expect(row.packages[0]).toMatchObject({ lastEventAt: ago(78), doneByHand: true });
    expect(await receivedAt(p)).toBe(ago(78));
    expect(await marks(p)).toBe(1);
  });

  it("时间线最上面写明为什么，下面是承运商那一句", async () => {
    const p = await fresh();
    await query(p, [200, "Departed", "TOKYO"], [78, PICKUP, "CHINA"]);
    const evs = (await getOrder(db, p.orderId))!.packageEvents[0]!.events as { summary: string; occurredAt: Date; latest?: boolean }[];
    expect(evs.map((e) => [e.summary, e.occurredAt.toISOString(), Boolean(e.latest)])).toEqual([
      [NOTE, ago(78), true],
      [`${PICKUP}（CHINA）`, ago(78), false],
      ["Departed（TOKYO）", ago(200), false],
    ]);
  });

  it("后面又来过提醒取件的，还是算到的那天", async () => {
    const p = await fresh();
    await query(p, [98, PICKUP, "CHINA"], [26, "Awaiting collection by recipient", "CHINA"]);
    expect(await stage(p)).toBe("delivered");
    expect(await receivedAt(p)).toBe(ago(98));
  });

  it("国外的自提点、在路上的不动；供应商把派送中写成待取件，也不算签收", async () => {
    const [de, moving, out] = [await fresh(), await fresh(), await fresh()];
    await query(de, [5, PICKUP, "GERMANY"]);
    await query(moving, [9, PICKUP, "CHINA"], [5, "Out for delivery", "CHINA"]);
    fake.status = "pickup";
    await query(out, [5, "Out for delivery", "CHINA"]);
    expect([await stage(de), await stage(moving), await stage(out)]).toEqual(["in_transit", "in_transit", "awaiting_pickup"]);
    expect([await marks(de), await marks(moving), await marks(out)]).toEqual([0, 0, 0]);
  });

  it("被海关扣着、写着请来领取的：还是清关中，不留「去取件」；放行以后到了驿站才算", async () => {
    const p = await fresh();
    const held: Line = [30, "邮件被海关扣留，请收件人凭通知单前往领取", "上海"];
    await query(p, held);
    const pkg = await pkgOf(p);
    expect([pkg.stage, packagePhase({ stage: pkg.stage, latest: pkg.latestSummary })]).toEqual(["in_transit", "customs"]);
    expect([await marks(p), (await db.select().from(tasks).where(eq(tasks.objectId, p.id))).length]).toEqual([0, 0]);
    await query(p, held, [5, "海关已放行，快件已到达菜鸟驿站，请凭取件码取件", "上海"]);
    expect(await stage(p)).toBe("delivered");
    expect(await receivedAt(p)).toBe(ago(5));
  });

  it("以前就停在自提点的，下一次自动查件就改过来：供应商这次没给轨迹、说没查到，也一样", async () => {
    const [p, q] = [await fresh(), await fresh()];
    for (const x of [p, q]) await appendPackageEvent(db, x.id, { occurredAt: ago(78), summary: `${PICKUP}（CHINA）`, eventType: "track_poll" });
    expect(await stage(p)).toBe("in_transit");
    await query(p);
    expect(await stage(p)).toBe("delivered");
    fake.ok = false;
    await pollActivePackages(db);
    expect(await stage(q)).toBe("delivered");
  });

  it("同一个单号的几个包裹一起算", async () => {
    const no = `DEMO-PICK-BOX-${++made}`;
    const [a, b] = [await fresh(no), await fresh(no)];
    await query(a, [30, PICKUP, "CHINA"]);
    expect([await stage(a), await stage(b)]).toEqual(["delivered", "delivered"]);
  });

  it("推送来的也算；取消了的不动", async () => {
    const [p, dead] = [await fresh(), await fresh()];
    await correctPackageStage(db, dead.id, { toStage: "cancelled", reason: "测试" });
    for (const x of [p, dead]) await ingestTrackWebhook(db, { trackingNo: x.no, status: "transit", events: lines([30, "快件已放入丰巢，请凭取件码 1-2-3 取件"]) });
    expect([await stage(p), await stage(dead)]).toEqual(["delivered", "cancelled"]);
  });

  it("供应商自己说签收了的：照旧，不记这一条，也不能撤销", async () => {
    const p = await fresh();
    fake.status = "delivered";
    await query(p, [30, PICKUP, "CHINA"]);
    expect(await marks(p)).toBe(0);
    expect((await listed(p)).packages[0]).not.toHaveProperty("doneByHand");
    expect(await undoCompletePackage(db, p.id)).toMatchObject({ ok: false });
  });
});

describe("人说过还没签收的，不替他改回去", () => {
  it("撤销：回到原来的阶段；再查件、再来提醒都不改；自己点了已签收，到手日期是点的那天", async () => {
    const p = await fresh();
    await query(p, [78, PICKUP, "CHINA"]);
    expect(await undoCompletePackage(db, p.id)).toMatchObject({ ok: true, restoredStage: "in_transit" });
    expect((await pkgOf(p)).latestSummary).toContain(PICKUP);
    await query(p, [78, PICKUP, "CHINA"]);
    await query(p, [78, PICKUP, "CHINA"], [1, "Awaiting collection by recipient", "CHINA"]);
    expect(await stage(p)).toBe("in_transit");
    await completePackage(db, p.id);
    expect(Date.parse((await receivedAt(p))!)).toBeGreaterThanOrEqual(T0);
  });

  it("到了以后改过阶段的不动；到之前改的，不影响", async () => {
    const [after, before] = [await fresh(), await fresh()];
    await query(after, [78, PICKUP, "CHINA"]);
    await correctPackageStage(db, after.id, { toStage: "awaiting_pickup", reason: "还没去拿" });
    await query(after, [78, PICKUP, "CHINA"]);
    expect(await stage(after)).toBe("awaiting_pickup");

    await correctPackageStage(db, before.id, { toStage: "pending_ship", reason: "测试" });
    await query(before, [2, PICKUP, "CHINA"]);
    expect(await stage(before)).toBe("delivered");
  });

  it("换了后面的单号，重新算", async () => {
    const p = await fresh();
    await query(p, [78, PICKUP, "CHINA"]);
    await undoCompletePackage(db, p.id);
    expect((await addFollowupLeg(db, p.id, { trackingNo: `${p.no}-NEXT`, carrier: "Demo CN" })).ok).toBe(true);
    await query(p, [3, "快件已到达自提点（杭州）"]);
    expect(await stage(p)).toBe("delivered");
  });
});

describe("「去取件」的待办", () => {
  const todos = async (p: Pkg) => (await db.select({ title: tasks.title, type: tasks.type, status: tasks.status }).from(tasks).where(eq(tasks.objectId, p.id))).map((t) => `${t.type} ${t.status} ${t.title}`);

  it("到了自提点留一条；再查件不重复；标题里没有取件码", async () => {
    const p = await fresh();
    await query(p, [5, "快件已放入丰巢，请凭取件码 1-2-3 取件", "CHINA"]);
    await query(p, [5, "快件已放入丰巢，请凭取件码 1-2-3 取件", "CHINA"]);
    expect(await stage(p)).toBe("delivered");
    expect(await todos(p)).toEqual(["pickup open 去取件：样例水杯"]);
    expect((await listTasks(db)).some((t) => t.objectId === p.id)).toBe(true);
  });

  it("到了一个多星期的照样算已签收，不再提醒；国外的自提点没有", async () => {
    const [old, de] = [await fresh(), await fresh()];
    await query(old, [8 * 24, PICKUP, "CHINA"]);
    await query(de, [5, PICKUP, "GERMANY"]);
    expect(await stage(old)).toBe("delivered");
    expect([await todos(old), await todos(de)]).toEqual([[], []]);
  });

  it("撤销了还在；自己点了「已签收」就勾掉，再撤销又放回来", async () => {
    const p = await fresh();
    await query(p, [5, PICKUP, "CHINA"]);
    await undoCompletePackage(db, p.id);
    expect(await todos(p)).toEqual(["pickup open 去取件：样例水杯"]);
    await completePackage(db, p.id);
    expect(await todos(p)).toEqual(["pickup done 去取件：样例水杯"]);
    await undoCompletePackage(db, p.id);
    expect(await todos(p)).toEqual(["pickup open 去取件：样例水杯"]);
  });

  it("取到了自己勾掉的，不影响包裹；快递后来说签收了，也勾掉；人写的待办不碰", async () => {
    const [p, q] = [await fresh(), await fresh()];
    for (const x of [p, q]) await query(x, [5, PICKUP, "CHINA"]);
    const mine = (await listTasks(db)).find((t) => t.objectId === p.id)!;
    await completeTask(db, mine.id);
    expect(await stage(p)).toBe("delivered");
    await createTask(db, { type: "pickup", title: "带上身份证", objectType: "package", objectId: q.id });
    await ingestTrackWebhook(db, { trackingNo: q.no, status: "delivered", events: lines([1, "Delivered", "CHINA"]) });
    expect((await todos(q)).sort()).toEqual(["pickup done 去取件：样例水杯", "pickup open 带上身份证"]);
  });

  it("同一箱的几个包裹只有一条，商品名写在一起", async () => {
    const no = `DEMO-PICK-BOX-${++made}`;
    const a = await fresh(no);
    const r = await createOrder(db, { platform: "Amazon.de", orderNo: `DEMO-PICK-ORDER-${++made}`, items: [{ name: "样例台灯", quantity: 1 }], package: { carrier: "Demo Post", trackingNo: no, stage: "in_transit" } } as Parameters<typeof createOrder>[1]);
    const b = { id: r.order!.packages![0]!.id, orderId: r.order!.id, no };
    await query(a, [5, PICKUP, "CHINA"]);
    expect([await stage(a), await stage(b)]).toEqual(["delivered", "delivered"]);
    const both = [...(await todos(a)), ...(await todos(b))];
    expect(both).toHaveLength(1);
    expect(both[0]).toMatch(/^pickup open 去取件：(样例水杯、样例台灯|样例台灯、样例水杯)$/);
  });
});
