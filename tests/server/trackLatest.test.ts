/** v3.8.0：查件回来的轨迹不全、比时间线旧，或者时间写在将来，包裹的「最新动态」不倒退（状态灯照它认清关）。 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { eq } from "drizzle-orm";
import { packagePhase } from "../../shared/domain/packageLight.ts";
import { createMemoryDb, type AppDb } from "../../server/db/client.ts";
import { applyMigrations } from "../../server/db/migrate.ts";
import { deletedShipments, events, orderItems, orderPackages, orders, packageLegs, packages } from "../../server/db/schema.ts";
import { mergeOrders } from "../../server/services/orders/merge.ts";
import { eventFingerprint } from "../../src/lib/eventDedupe.ts";
import { addFollowupLeg, removeLastPackageLeg, setPackageTracking } from "../../server/services/packageLegs.ts";
import { appendPackageEvent } from "../../server/services/orders.ts";
import { trackTimesByPackageIds } from "../../server/services/lastTrack.ts";
import { getPackageTrackMeta, ingestTrackWebhook, refreshPackageTrack } from "../../server/services/trackRefresh.ts";
import { restoreTrash } from "../../server/services/trash.ts";

const fake = vi.hoisted(() => ({ events: [] as { time: string; description: string }[] }));
vi.mock("../../scripts/providers/index.mjs", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  queryWithActiveProvider: async () => ({ ok: true, provider: "fake", status: "transit", events: fake.events }),
}));

const H = 3_600_000;
/** 时间按这一刻算，同样的小时数每次都一样：物流商再返回同一条时，时间和字都不变 */
const T0 = Date.now();
const ago = (h: number) => new Date(T0 - h * H).toISOString();
let db: AppDb;
let client: PGlite;
let id: string;
const sinceOf = async (packageId: string) => (await trackTimesByPackageIds(db, [packageId])).get(packageId)!.trackingSince;
const pkg = async () => (await db.select().from(packages).where(eq(packages.id, id)))[0]!;
async function query(...list: [number, string][]) {
  fake.events = list.map(([h, description]) => ({ time: ago(h), description }));
  await refreshPackageTrack(db, id, { force: true });
  return (await pkg()).latestSummary;
}

beforeAll(async () => {
  ({ db, client } = await createMemoryDb());
  await applyMigrations(db);
  const [p] = await db.insert(packages).values({ trackingNo: "DEMO-LATEST-1", carrier: "Demo Post", stage: "in_transit" }).returning();
  id = p!.id;
});
afterAll(() => client.close());

it("返回不全、只有旧轨迹时，最新动态不倒退", async () => {
  expect(await query([50, "已揽收"], [3, "进口清关处理中"])).toBe("进口清关处理中");
  expect(await query([50, "已揽收"], [30, "航班已起飞"])).toBe("进口清关处理中");
  expect(packagePhase({ stage: (await pkg()).stage, trackingNo: "DEMO-LATEST-1", latest: (await pkg()).latestSummary, lastEventAt: ago(3) })).toBe("customs");
});

it("推送来的旧轨迹也一样", async () => {
  await ingestTrackWebhook(db, { trackingNo: "DEMO-LATEST-1", status: "transit", events: [{ time: ago(20), description: "到达目的地国家" }] } as never);
  expect((await pkg()).latestSummary).toBe("进口清关处理中");
});

it("时间写在将来的不算最新；有更新的照常换", async () => {
  expect(await query([-9, "预计明天送达"], [2, "海关已放行"])).toBe("海关已放行");
  expect(await query([1, "派送员正在派送"])).toBe("派送员正在派送");
});

it("手动加的轨迹比查到的新：不盖掉；将来的不算最后一条", async () => {
  await appendPackageEvent(db, id, { occurredAt: ago(0.5), summary: "快递员说下午到" });
  expect(await query([1, "派送员正在派送"])).toBe("快递员说下午到");
  await appendPackageEvent(db, id, { occurredAt: ago(-30), summary: "预计后天送达" });
  await appendPackageEvent(db, id, { occurredAt: ago(40), summary: "补录：离开始发地" });
  expect((await pkg()).latestSummary).toBe("快递员说下午到");
  expect((await getPackageTrackMeta(db, id))!.lastEventAt! < new Date().toISOString()).toBe(true);
});

it("换了新单号：新单号的轨迹再旧也是它的最新动态", async () => {
  expect((await addFollowupLeg(db, id, { trackingNo: "DEMO-LATEST-2", carrier: "Demo CN" })).ok).toBe(true);
  expect(Boolean(await sinceOf(id))).toBe(true);
  // 填单号常比发货晚：查回来的轨迹都比填的那一刻早，也算查到了
  expect(await query([5, "已揽收，等待发往下一站"])).toBe("已揽收，等待发往下一站");
  expect(Boolean(await sinceOf(id))).toBe(false);
});

it("单号填错又改对：错单号的轨迹更新也不盖住新的，停更从改的时候重新算", async () => {
  expect(await query([1, "错单号的派件中"])).toBe("错单号的派件中");
  expect((await setPackageTracking(db, id, { trackingNo: "DEMO-LATEST-3" })).ok).toBe(true);
  expect(Date.now() - Date.parse((await sinceOf(id))!)).toBeLessThan(60_000);
  expect(await query([4, "已到达上海转运中心"])).toBe("已到达上海转运中心");
  expect(Boolean(await sinceOf(id))).toBe(false);
  // 只改承运商、单号没变的不重新算
  await setPackageTracking(db, id, { trackingNo: "demo-latest-3", carrier: "Demo Other" });
  expect(Boolean(await sinceOf(id))).toBe(false);
});

it("新单号只有将来的预告：不当成最新动态", async () => {
  await addFollowupLeg(db, id, { trackingNo: "DEMO-LATEST-4", carrier: "Demo CN" });
  expect(await query([-20, "预计明天海关清关"])).not.toContain("海关清关");
  expect(await query([-20, "预计明天海关清关"], [2, "已到达上海转运中心"])).toBe("已到达上海转运中心");
});

it("第二段入仓以后，最新动态也照第二段的", async () => {
  await db.update(packages).set({ stage: "at_warehouse" }).where(eq(packages.id, id));
  await db.update(packageLegs).set({ stage: "at_warehouse", closedAt: new Date() }).where(eq(packageLegs.packageId, id));
  expect(await query([1, "到达仓库"])).toBe("到达仓库");
  expect(await query([4, "已到达上海转运中心"])).toBe("到达仓库");
});

it("还没有段的旧包裹：查件时才补建第一段，已有的轨迹照样算", async () => {
  const [old] = await db.insert(packages).values({ trackingNo: "DEMO-LATEST-9", carrier: "Demo Post", stage: "in_transit", createdAt: new Date(ago(200)) }).returning();
  await db.insert(events).values({ objectType: "package", objectId: old!.id, occurredAt: new Date(ago(20)), receivedAt: new Date(ago(19)), summary: "进口清关处理中" });
  fake.events = [{ time: ago(90), description: "派送中" }];
  await refreshPackageTrack(db, old!.id, { force: true });
  expect((await db.select().from(packages).where(eq(packages.id, old!.id)))[0]!.latestSummary).toBe("进口清关处理中");
  expect(await sinceOf(old!.id)).toBeNull();
});

describe("同一个单号重新填：查回来的都是收过的轨迹，也算查到了", () => {
  const route: [number, string][] = [[9, "已揽收"], [6, "进口清关处理中"]];
  const waiting = async () => Boolean(await sinceOf(id));
  const fresh = async (no: string) => {
    id = (await db.insert(packages).values({ trackingNo: `${no}-OLD`, carrier: "Demo Post", stage: "in_transit", createdAt: new Date(ago(200)) }).returning())[0]!.id;
    await addFollowupLeg(db, id, { trackingNo: no, carrier: "Demo CN" });
    await query(...route);
  };

  it("改错了又改回来", async () => {
    await fresh("DEMO-AGAIN-1");
    await setPackageTracking(db, id, { trackingNo: "DEMO-AGAIN-X" });
    expect(await query([1, "错单号：派送中"])).toBe("错单号：派送中");
    await setPackageTracking(db, id, { trackingNo: "DEMO-AGAIN-1" });
    expect(await waiting()).toBe(true);
    expect(await query(...route)).toBe("进口清关处理中");
    expect(await waiting()).toBe(false);
  });

  it("删掉再加同一个（拆箱后重新合箱也是这样）", async () => {
    await fresh("DEMO-AGAIN-2");
    const leg = (await db.select().from(packageLegs).where(eq(packageLegs.packageId, id))).find((l) => l.seq === 2)!;
    expect((await removeLastPackageLeg(db, id, leg.id)).ok).toBe(true);
    await addFollowupLeg(db, id, { trackingNo: "DEMO-AGAIN-2", carrier: "Demo CN" });
    expect(await waiting()).toBe(true);
    expect(await query(...route)).toBe("进口清关处理中");
    expect(await waiting()).toBe(false);
  });

  it("第二段的轨迹不会去抢第一段的", async () => {
    await fresh("DEMO-AGAIN-3");
    const legs = await db.select().from(packageLegs).where(eq(packageLegs.packageId, id));
    const first = legs.find((l) => l.seq === 1)!.id;
    await db.insert(events).values({ objectType: "package", objectId: id, packageLegId: first, eventType: "track_poll", occurredAt: new Date(ago(30)), summary: "离开始发地", fingerprint: eventFingerprint({ time: "2026-12-01T00:00:00Z", description: "离开始发地" }) });
    fake.events = [{ time: "2026-12-01T00:00:00Z", description: "离开始发地" }];
    await refreshPackageTrack(db, id, { force: true });
    expect((await db.select().from(events).where(eq(events.packageLegId, first))).map((e) => e.summary)).toEqual(["离开始发地"]);
  });
});

it("合并订单：另一张填错过单号的，错单号的轨迹不盖住对的", async () => {
  const make = async (no: string) => {
    const [o] = await db.insert(orders).values({ platform: "Amazon.co.jp", orderNo: "250-9800009-1000001", mergeKey: `demo-${no}`, currency: "JPY" }).returning();
    await db.insert(orderItems).values({ orderId: o!.id, name: "DEMO 保温杯", quantity: 1 });
    const [p] = await db.insert(packages).values({ trackingNo: no, carrier: "Demo Post", stage: "in_transit", createdAt: new Date(ago(200)) }).returning();
    await db.insert(orderPackages).values({ orderId: o!.id, packageId: p!.id });
    id = p!.id;
    return { order: o!.id, pkg: p!.id };
  };
  const right: [number, string][] = [[9, "已揽收"], [6, "进口清关处理中"]];
  const drop = await make("DEMOWRONGNO1");
  await query([1, "错单号：派送中"]);
  const keep = await make("DEMORIGHTNO1");
  await query(...right);
  await setPackageTracking(db, drop.pkg, { trackingNo: "DEMORIGHTNO1" });
  expect(await mergeOrders(db, { keepId: keep.order, dropIds: [drop.order] })).toMatchObject({ ok: true });
  const left = await db.select().from(orderPackages).where(eq(orderPackages.orderId, keep.order));
  expect(left.map((l) => l.packageId)).toEqual([keep.pkg]);
  id = keep.pkg;
  expect((await db.select().from(events).where(eq(events.objectId, id))).map((e) => e.summary)).toContain("错单号：派送中");
  expect(await query(...right)).toBe("进口清关处理中");
});

it.each([["后加的单号", true, 1], ["第一个单号", false, 2]])("%s改错又改回，合并后查过件，再恢复合掉的单：下次查件还认得回自己的轨迹", async (_name, second, k) => {
  const [no, orderNo] = [`DEMOBACKNEXT${k}`, `250-980001${k}-1000001`];
  const make = async (n: number, before: [number, string][]) => {
    const [o] = await db.insert(orders).values({ platform: "Amazon.co.jp", orderNo, mergeKey: `demo-back-${k}-${n}`, currency: "JPY" }).returning();
    await db.insert(orderItems).values({ orderId: o!.id, name: "DEMO 保温杯", quantity: 1 });
    const [p] = await db.insert(packages).values({ trackingNo: second ? `DEMOBACKFIRST${k}${n}` : no, carrier: "Demo Post", stage: "in_transit", createdAt: new Date(ago(200)) }).returning();
    await db.insert(orderPackages).values({ orderId: o!.id, packageId: p!.id });
    id = p!.id;
    await query(...before);
    if (second) await addFollowupLeg(db, id, { trackingNo: no, carrier: "Demo CN" });
    return { order: o!.id, pkg: p!.id };
  };
  const route: [number, string][] = [[9, "已揽收"], [6, "进口清关处理中"]];
  const drop = await make(1, [[90, "第一程：已揽收"]]);
  await query(...route);
  await setPackageTracking(db, drop.pkg, { trackingNo: `DEMOBACKWRONG${k}` });
  // 轨迹多的那个包裹留下。趁这张还填着错单号时建：单号一样的，推送只记到先建的那个
  const keep = await make(2, [[99, "第一程：已揽收"], [95, "第一程：运输中"], [91, "第一程：到仓"], [90.5, "第一程：已出仓"]]);
  await setPackageTracking(db, drop.pkg, { trackingNo: no });
  expect(await mergeOrders(db, { keepId: keep.order, dropIds: [drop.order] })).toMatchObject({ ok: true });
  expect((await db.select().from(orderPackages).where(eq(orderPackages.orderId, keep.order))).map((l) => l.packageId)).toEqual([keep.pkg]);
  await query(...route);
  expect(await sinceOf(keep.pkg)).toBeNull();

  const [trash] = await db.select({ id: deletedShipments.id }).from(deletedShipments).where(eq(deletedShipments.orderId, drop.order));
  expect(await restoreTrash(db, [trash!.id], { actor: "user" })).toMatchObject({ failed: [] });
  id = drop.pkg;
  // 还没查件：轨迹在，不说成没有
  expect((await trackTimesByPackageIds(db, [id])).get(id)!.lastEventAt).toBe(ago(6));
  expect(await query(...route)).toBe("进口清关处理中");
  expect(await trackTimesByPackageIds(db, [id])).toEqual(new Map([[id, { lastEventAt: ago(6), trackingSince: null }]]));
  // 留下的那个包裹不受影响
  id = keep.pkg;
  expect(await query(...route)).toBe("进口清关处理中");
  expect(await sinceOf(id)).toBeNull();
});
