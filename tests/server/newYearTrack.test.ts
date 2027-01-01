/** 跨年那几天的轨迹、下单时间存进去是哪一刻。电脑在丹佛（比北京晚 15 小时）也要对。数据全是编的。 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { asc, eq } from "drizzle-orm";
import { createMemoryDb, type AppDb } from "../../server/db/client.ts";
import { applyMigrations } from "../../server/db/migrate.ts";
import { events, orders, packages } from "../../server/db/schema.ts";
import { createOrder } from "../../server/services/orders.ts";
import { refreshPackageTrack } from "../../server/services/trackRefresh.ts";

const fake = vi.hoisted(() => ({ events: [] as { time: string; description: string }[] }));
vi.mock("../../scripts/providers/index.mjs", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../scripts/providers/index.mjs")>()),
  queryWithActiveProvider: async () => ({ ok: true, provider: "fake", status: "transit", events: fake.events }),
}));

const bj = (s: string) => new Date(`${s}:00+08:00`);
const clock = (s: string) => vi.useFakeTimers({ toFake: ["Date"], now: bj(s) });
const TZ = process.env.TZ;
let db: AppDb;
let client: PGlite;
beforeEach(async () => {
  process.env.TZ = "America/Denver";
  ({ db, client } = await createMemoryDb());
  await applyMigrations(db);
}, 60_000);
afterEach(async () => {
  vi.useRealTimers();
  if (TZ == null) delete process.env.TZ;
  else process.env.TZ = TZ;
  await client.close();
});

describe("查件", () => {
  it("没写年份、没写时区的轨迹：先后不乱，最新动态是 1 月那条", async () => {
    clock("2027-01-02 12:00");
    const [p] = await db.insert(packages).values({ trackingNo: "DEMO-NY-1", carrier: "Demo Post", stage: "in_transit" }).returning();
    fake.events = [
      { time: "01-02 10:00", description: "到达 演示分拣中心" },
      { time: "12-31 23:30", description: "离开 演示口岸" },
      { time: "2026-12-30 08:00:00", description: "航班起飞" },
    ];
    await refreshPackageTrack(db, p!.id, { force: true });
    const got = await db.select({ s: events.summary, at: events.occurredAt }).from(events).where(eq(events.objectId, p!.id)).orderBy(asc(events.occurredAt));
    expect(got.map((e) => [e.s, e.at.toISOString()])).toEqual([
      ["航班起飞", bj("2026-12-30 08:00").toISOString()],
      ["离开 演示口岸", bj("2026-12-31 23:30").toISOString()],
      ["到达 演示分拣中心", bj("2027-01-02 10:00").toISOString()],
    ]);
    expect((await db.select().from(packages).where(eq(packages.id, p!.id)))[0]!.latestSummary).toBe("到达 演示分拣中心");
    // 再查一次还是这三条
    await refreshPackageTrack(db, p!.id, { force: true });
    expect(await db.$count(events, eq(events.objectId, p!.id))).toBe(3);
  });

  it("刚发生的轨迹没写时区，电脑在美国也不会当成将来的", async () => {
    clock("2026-12-31 20:00");
    const [p] = await db.insert(packages).values({ trackingNo: "DEMO-NY-2", carrier: "Demo Post", stage: "in_transit", latestSummary: "旧的" }).returning();
    fake.events = [{ time: "2026-12-31 19:30:00", description: "已到达 演示营业部" }];
    await refreshPackageTrack(db, p!.id, { force: true });
    expect((await db.select().from(packages).where(eq(packages.id, p!.id)))[0]!.latestSummary).toBe("已到达 演示营业部");
  });
});

describe("下单时间", () => {
  const dayOf = async (id: string) => (await db.select({ d: orders.orderedAt }).from(orders).where(eq(orders.id, id)))[0]!.d?.toISOString() ?? null;
  const make = async (orderNo: string, orderedAt: string) => {
    const r = await createOrder(db, { platform: "Amazon.co.jp", orderNo, orderedAt, items: [{ name: "DEMO 杯子" }], actor: "test" });
    return (r as unknown as { order: { id: string } }).order.id;
  };
  it("没写年份的空着，不记成 2001 年；写了钟点的按北京时间", async () => {
    clock("2027-01-02 12:00");
    expect(await dayOf(await make("250-0000001-0000001", "12-31"))).toBeNull();
    expect(await dayOf(await make("250-0000001-0000002", "2026-12-31 19:20"))).toBe(bj("2026-12-31 19:20").toISOString());
    expect(await dayOf(await make("250-0000001-0000003", "2026/12/31"))).toBe("2026-12-31T00:00:00.000Z");
  });
});
