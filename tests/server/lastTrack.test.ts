/**
 * v3.8.1「最后轨迹」只认现在这个单号的：清单、详情、包裹查件记录、库存、地图、AI 都一样。
 * 旧单号最后一条 60 小时前；新单号查到的更早（70 小时前），或者还没查到。数据是编的。
 */
import type { PGlite } from "@electric-sql/pglite";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { packageLight } from "../../shared/domain/packageLight.ts";
import { createMemoryDb, type AppDb } from "../../server/db/client.ts";
import { applyMigrations } from "../../server/db/migrate.ts";
import { events, orderPackages, orders, packageLegs, packages } from "../../server/db/schema.ts";
import { purchaseSummary } from "../../server/services/ai/analysis.ts";
import { runTool } from "../../server/services/ai/chat.ts";
import { trackTimesByPackageIds } from "../../server/services/lastTrack.ts";
import { appendPackageEvent, completePackage, createOrder, getOrder, listOrders, undoCompletePackage } from "../../server/services/orders.ts";
import { addFollowupLeg, removeLastPackageLeg, setPackageTracking } from "../../server/services/packageLegs.ts";
import { loadStock } from "../../server/services/stock/view.ts";
import { getPackageTrackMeta, refreshPackageTrack } from "../../server/services/trackRefresh.ts";
import { transitMap } from "../../server/services/transitMap.ts";

const fake = vi.hoisted(() => ({ events: [] as { time: string; description: string }[] }));
vi.mock("../../scripts/providers/index.mjs", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  queryWithActiveProvider: async () => ({ ok: true, provider: "fake", status: "transit", events: fake.events }),
}));

const T0 = Date.now();
const ago = (h: number) => new Date(T0 - h * 3_600_000).toISOString();
let db: AppDb;
let client: PGlite;
let made = 0;
beforeAll(async () => {
  ({ db, client } = await createMemoryDb());
  await applyMigrations(db);
});
afterAll(() => client.close());

type Pkg = { id: string; orderId: string; no: string };
async function fresh(): Promise<Pkg> {
  const no = `DEMO-LAST-${++made}`;
  const r = await createOrder(db, { platform: "Amazon.co.jp", orderNo: `${no}-ORDER`, items: [{ name: "样例水杯", quantity: 1 }], package: { carrier: "Demo Post", trackingNo: no, stage: "in_transit" } } as Parameters<typeof createOrder>[1]);
  return { id: r.order!.packages![0]!.id, orderId: r.order!.id, no };
}
async function query(p: Pkg, ...list: [number, string][]) {
  fake.events = list.map(([h, description]) => ({ time: ago(h), description }));
  await refreshPackageTrack(db, p.id, { force: true });
}
/** 旧单号查到过 [100, 60] 小时前的 */
async function tracked() {
  const p = await fresh();
  await query(p, [100, "旧单号：已揽收"], [60, "旧单号：派送中"]);
  return p;
}
const next = async (p: Pkg) => expect((await addFollowupLeg(db, p.id, { trackingNo: `${p.no}-NEXT`, carrier: "Demo CN" })).ok).toBe(true);
const times = async (p: Pkg) => (await trackTimesByPackageIds(db, [p.id])).get(p.id)!;

/** 每个出处说的最后轨迹（和换单号的时间） */
async function everywhere(p: Pkg) {
  const listed = (await listOrders(db)).find((o) => o.id === p.orderId)!.packages[0]!;
  const detail = (await getOrder(db, p.orderId))!;
  const evs = detail.packageEvents[0]!.events as { occurredAt: Date; latest?: boolean }[];
  const stock = (await loadStock(db)).units.find((u) => u.orderId === p.orderId)!.packages[0]!;
  const map = (await transitMap(db)).packages.find((x) => x.packageId === p.id)!;
  return {
    at: { 清单: listed.lastEventAt, 详情: detail.packages[0]!.lastEventAt, 时间线: evs.filter((e) => e.latest).map((e) => e.occurredAt.toISOString()).join(), 查件记录: (await getPackageTrackMeta(db, p.id))!.lastEventAt, 库存: stock.lastEventAt, 地图: map.lastEventAt },
    since: { 清单: listed.trackingSince, 详情: detail.packages[0]!.trackingSince, 库存: stock.trackingSince, 地图: map.trackingSince },
    mapSummary: map.lastSummary,
  };
}
const same = (at: string | null) => ({ 清单: at, 详情: at, 时间线: at ?? "", 查件记录: at, 库存: at, 地图: at });

describe("新单号查到了，比旧单号最后一条还早", () => {
  let p: Pkg;
  beforeAll(async () => {
    p = await tracked();
    await next(p);
    await query(p, [90, "新单号：已下单"], [70, "新单号：已揽收"]);
  });

  it("每个地方都照新单号的", async () => {
    const r = await everywhere(p);
    expect(r.at).toEqual(same(ago(70)));
    expect(r.since).toEqual({ 清单: null, 详情: null, 库存: null, 地图: null });
    expect(r.mapSummary).toBe("新单号：已揽收");
  });

  it("停更从新单号的算：70 小时，不是 60", async () => {
    const t = await times(p);
    expect(packageLight({ stage: "in_transit", trackingNo: p.no, latest: "新单号：已揽收", ...t }, T0).staleHours).toBe(70);
    const stale = JSON.parse(await runTool({ db, privacy: { allowProductName: false, allowAmount: false }, nowMs: T0, refs: new Map() } as unknown as Parameters<typeof runTool>[0], "list_shipments", { filter: "stale", hours: 65 }));
    expect(stale.shipments.map((s: { hoursSinceLastEvent: number }) => s.hoursSinceLastEvent)).toEqual([70]);
    expect((await purchaseSummary(db, { days: 30, allowAmount: false, nowMs: T0 })).attention.find((a) => a.packageId === p.id)?.quietHours).toBe(70);
  });

  it("手动改阶段、手动加的也算现在这个单号的", async () => {
    await appendPackageEvent(db, p.id, { occurredAt: ago(1), summary: "阶段更正", eventType: "user_stage_correct" });
    expect((await times(p)).lastEventAt).toBe(ago(1));
  });
});

it("新旧单号的最后一条在同一时刻：认新单号的", async () => {
  const p = await tracked();
  await next(p);
  await query(p, [60, "新单号：已揽收"]);
  const evs = (await getOrder(db, p.orderId))!.packageEvents[0]!.events as { summary: string; latest?: boolean }[];
  expect(evs.filter((e) => e.latest).map((e) => e.summary)).toEqual(["新单号：已揽收"]);
  expect((await transitMap(db)).packages.find((x) => x.packageId === p.id)!.lastSummary).toBe("新单号：已揽收");
});

it("新单号还没查到：照旧单号的，并给出换单号的时间", async () => {
  const p = await tracked();
  await next(p);
  const [leg] = await db.select().from(packageLegs).where(and(eq(packageLegs.packageId, p.id), eq(packageLegs.seq, 2)));
  const since = leg!.createdAt.toISOString();
  // 只有将来的预告，也算没查到
  await query(p, [-20, "新单号：预计明天送达"]);
  const r = await everywhere(p);
  expect(r.at).toEqual(same(ago(60)));
  expect(r.since).toEqual({ 清单: since, 详情: since, 库存: since, 地图: since });
});

it("单号填错改对：查到了只认对的；第一段、后面的段都一样", async () => {
  for (const later of [false, true]) {
    const p = await tracked();
    if (later) {
      await next(p);
      await query(p, [50, "错单号：派送中"]);
    }
    expect((await setPackageTracking(db, p.id, { trackingNo: `${p.no}-FIXED` })).ok).toBe(true);
    expect((await times(p)).trackingSince).not.toBeNull();
    await query(p, [80, "对的单号：已揽收"]);
    expect((await everywhere(p)).at).toEqual(same(ago(80)));
    expect((await times(p)).trackingSince).toBeNull();
  }
});

describe("点错了「已签收」又撤销", () => {
  const latest = async (p: Pkg) => (await db.select().from(packages).where(eq(packages.id, p.id)))[0]!.latestSummary;

  it("每个地方都和没点过一样：最后轨迹、停更、最新动态（清关、派送是看它认的）", async () => {
    const p = await tracked();
    const [before, said] = [await everywhere(p), await latest(p)];
    expect(before.at.清单).toBe(ago(60));
    expect(said).toBe("旧单号：派送中");
    await completePackage(db, p.id);
    expect(Date.parse((await times(p)).lastEventAt!)).toBeGreaterThanOrEqual(T0);
    expect(await undoCompletePackage(db, p.id)).toMatchObject({ ok: true, restoredStage: "in_transit" });
    expect([await everywhere(p), await latest(p)]).toEqual([before, said]);
    // 时间线里两条都还在
    const evs = (await getOrder(db, p.orderId))!.packageEvents[0]!.events as { summary: string }[];
    expect(evs.slice(0, 2).map((e) => e.summary)).toEqual(["撤销「已签收」，改回「运输中」", "手动标记已签收"]);
  });

  it("标上以后快递又有新的：撤销用新的", async () => {
    const p = await tracked();
    await completePackage(db, p.id);
    await appendPackageEvent(db, p.id, { occurredAt: ago(2), summary: "旧单号：再次派送", eventType: "track_push" });
    await undoCompletePackage(db, p.id);
    expect([(await times(p)).lastEventAt, await latest(p)]).toEqual([ago(2), "旧单号：再次派送"]);
  });

  it("还没查到过轨迹的：撤销后还是没有，不把「撤销」写成最新动态", async () => {
    const p = await fresh();
    const [before, said] = [await times(p), await latest(p)];
    await completePackage(db, p.id);
    await undoCompletePackage(db, p.id);
    expect([await times(p), await latest(p)]).toEqual([before, said]);
  });

  it("后来真的签收了：照后来那次", async () => {
    const p = await tracked();
    await completePackage(db, p.id);
    await undoCompletePackage(db, p.id);
    await completePackage(db, p.id);
    expect(Date.parse((await times(p)).lastEventAt!)).toBeGreaterThanOrEqual(T0);
  });
});

describe("删掉最后一段", () => {
  const drop = async (p: Pkg) => {
    const [leg] = await db.select().from(packageLegs).where(and(eq(packageLegs.packageId, p.id), eq(packageLegs.seq, 2)));
    expect((await removeLastPackageLeg(db, p.id, leg!.id)).ok).toBe(true);
  };

  it("换回上一个单号的，删掉的再晚也不算", async () => {
    const p = await tracked();
    await next(p);
    await query(p, [3, "填错的单号：派送中"]);
    expect((await times(p)).lastEventAt).toBe(ago(3));
    await drop(p);
    expect((await everywhere(p)).at).toEqual(same(ago(60)));
  });

  it("上一个单号从没查到过：写还没轨迹，不拿删掉的顶上", async () => {
    const p = await fresh();
    await next(p);
    await query(p, [3, "填错的单号：派送中"]);
    await drop(p);
    expect((await everywhere(p)).at).toEqual(same(null));
  });
});

it("老数据：轨迹没记段、包裹没有段，都照原来的算", async () => {
  const [o] = await db.insert(orders).values({ platform: "Amazon.co.jp", orderNo: "DEMO-LAST-OLD", status: "运输中" }).returning();
  const [p] = await db.insert(packages).values({ trackingNo: "DEMO-LAST-OLD", carrier: "Demo Post", stage: "in_transit" }).returning();
  await db.insert(orderPackages).values({ orderId: o!.id, packageId: p!.id });
  const old = { id: p!.id, orderId: o!.id, no: "DEMO-LAST-OLD" };
  expect(await times(old)).toEqual({ lastEventAt: null, trackingSince: null });
  await db.insert(events).values([30, 9, -40].map((h) => ({ objectType: "package", objectId: old.id, occurredAt: new Date(ago(h)), summary: `${h}` })));
  expect(await times(old)).toEqual({ lastEventAt: ago(9), trackingSince: null });
  // 段是后来补建的，比轨迹晚：没记段的不当成错单号的
  await db.insert(packageLegs).values({ packageId: old.id, seq: 1, trackingNo: old.no, createdAt: new Date(T0 + 60_000) });
  expect(await times(old)).toEqual({ lastEventAt: ago(9), trackingSince: null });
});

it("一次问几个和问几千个，结果一样", async () => {
  const ids = (await db.select({ id: packages.id }).from(packages)).map((r) => r.id);
  const few = await trackTimesByPackageIds(db, ids);
  const filler = Array.from({ length: 600 }, (_, i) => `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`);
  const many = await trackTimesByPackageIds(db, [...ids, ...filler]);
  expect(few.size).toBe(ids.length);
  expect([...many].sort()).toEqual([...few].sort());
});
