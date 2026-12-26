/** v3.8.0：查件回来的轨迹不全、比时间线旧，或者时间写在将来，包裹的「最新动态」不倒退（状态灯照它认清关）。 */
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { eq } from "drizzle-orm";
import { packagePhase } from "../../shared/domain/packageLight.ts";
import { createMemoryDb, type AppDb } from "../../server/db/client.ts";
import { applyMigrations } from "../../server/db/migrate.ts";
import { events, packageLegs, packages } from "../../server/db/schema.ts";
import { addFollowupLeg, setPackageTracking } from "../../server/services/packageLegs.ts";
import { appendPackageEvent } from "../../server/services/orders.ts";
import { trackingSinceByPackageIds } from "../../server/services/orders/queries.ts";
import { getPackageTrackMeta, ingestTrackWebhook, refreshPackageTrack } from "../../server/services/trackRefresh.ts";

const fake = vi.hoisted(() => ({ events: [] as { time: string; description: string }[] }));
vi.mock("../../scripts/providers/index.mjs", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  queryWithActiveProvider: async () => ({ ok: true, provider: "fake", status: "transit", events: fake.events }),
}));

const H = 3_600_000;
const ago = (h: number) => new Date(Date.now() - h * H).toISOString();
let db: AppDb;
let client: PGlite;
let id: string;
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
  expect((await trackingSinceByPackageIds(db, [id])).has(id)).toBe(true);
  // 填单号常比发货晚：查回来的轨迹都比填的那一刻早，也算查到了
  expect(await query([5, "已揽收，等待发往下一站"])).toBe("已揽收，等待发往下一站");
  expect((await trackingSinceByPackageIds(db, [id])).has(id)).toBe(false);
});

it("单号填错又改对：错单号的轨迹更新也不盖住新的，停更从改的时候重新算", async () => {
  expect(await query([1, "错单号的派件中"])).toBe("错单号的派件中");
  expect((await setPackageTracking(db, id, { trackingNo: "DEMO-LATEST-3" })).ok).toBe(true);
  expect(Date.now() - Date.parse((await trackingSinceByPackageIds(db, [id])).get(id)!)).toBeLessThan(60_000);
  expect(await query([4, "已到达上海转运中心"])).toBe("已到达上海转运中心");
  expect((await trackingSinceByPackageIds(db, [id])).has(id)).toBe(false);
  // 只改承运商、单号没变的不重新算
  await setPackageTracking(db, id, { trackingNo: "demo-latest-3", carrier: "Demo Other" });
  expect((await trackingSinceByPackageIds(db, [id])).has(id)).toBe(false);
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
  expect((await trackingSinceByPackageIds(db, [old!.id])).size).toBe(0);
});
