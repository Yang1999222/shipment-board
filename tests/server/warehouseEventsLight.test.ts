/**
 * v3.8.0 转运仓库「展开轨迹」：换过单号的包裹，灯挂在哪一条上。
 * 从服务端函数一路走到页面（内存数据库、编的单号），因为新旧单号的轨迹是服务端混在一起给的。
 */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { PGlite } from "@electric-sql/pglite";
import { eq } from "drizzle-orm";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createMemoryDb, type AppDb } from "../../server/db/client.ts";
import { applyMigrations } from "../../server/db/migrate.ts";
import { orderPackages, orders, packages } from "../../server/db/schema.ts";
import { getOrder } from "../../server/services/orders/queries.ts";
import { addFollowupLeg, setPackageTracking } from "../../server/services/packageLegs.ts";
import { refreshPackageTrack } from "../../server/services/trackRefresh.ts";
import { WarehousePackageList } from "../../src/components/WarehousePackageList.tsx";
import { apiOrderToShipments } from "../../src/lib/serverOrders.ts";

const fake = vi.hoisted(() => ({ events: [] as { time: string; description: string }[] }));
vi.mock("../../scripts/providers/index.mjs", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  queryWithActiveProvider: async () => ({ ok: true, provider: "fake", status: "transit", events: fake.events }),
}));
// 轨迹默认收着，测试里没有浏览器可点：让「展开了没有」一开始就是 true
vi.mock("react", async (importOriginal) => {
  const react = await importOriginal<typeof import("react")>();
  return { ...react, useState: ((init: unknown) => react.useState(init === false ? true : init)) as typeof react.useState };
});

let db: AppDb;
let client: PGlite;
let made = 0;
beforeAll(async () => {
  ({ db, client } = await createMemoryDb());
  await applyMigrations(db);
});
afterAll(() => client.close());

type Pkg = { id: string; orderId: string; no: string };
/** 一单一个已入仓的包裹，旧单号查到过两条轨迹（最新的是 2 小时前）。 */
async function inWarehouse(): Promise<Pkg> {
  const no = `DEMO-WH-${++made}`;
  const [o] = await db.insert(orders).values({ platform: "Amazon.co.jp", orderNo: `${no}-ORDER`, status: "运输中" }).returning();
  const [p] = await db.insert(packages).values({ trackingNo: no, carrier: "Demo Post", stage: "at_warehouse" }).returning();
  await db.insert(orderPackages).values({ orderId: o!.id, packageId: p!.id });
  const pkg = { id: p!.id, orderId: o!.id, no };
  await query(pkg, [30, "旧单号：已揽收"], [2, "旧单号：派送中"]);
  return pkg;
}
async function query(p: Pkg, ...list: [number, string][]) {
  fake.events = list.map(([h, description]) => ({ time: new Date(Date.now() - h * 3_600_000).toISOString(), description }));
  await refreshPackageTrack(db, p.id, { force: true });
}
/** 换成第二段的单号，再到仓。 */
async function nextLeg(p: Pkg) {
  expect((await addFollowupLeg(db, p.id, { trackingNo: `${p.no}-NEXT`, carrier: "Demo CN" })).ok).toBe(true);
  await db.update(packages).set({ stage: "at_warehouse" }).where(eq(packages.id, p.id));
}

/** 页面上展开的轨迹，从上到下：「灯的颜色 文字」，灰点写「点」。 */
async function rows(p: Pkg): Promise<string[]> {
  const detail = JSON.parse(JSON.stringify(await getOrder(db, p.orderId)));
  const [s] = apiOrderToShipments(detail);
  const qc = new QueryClient();
  qc.setQueryData(["order-detail", p.orderId], detail);
  const props = { w: { id: "w1", freeDays: 14 }, buckets: { inbound: [{ s, stage: "at_warehouse" }], awaiting: [], departed: [] }, onOpenShipment: () => {}, onViewAll: () => {} };
  const html = renderToStaticMarkup(createElement(QueryClientProvider, { client: qc }, createElement(WarehousePackageList, props as never)));
  const list = /<ol class="wh-events">(.*?)<\/ol>/.exec(html)?.[1] ?? "";
  return [...list.matchAll(/<li>(.*?)<\/li>/g)].map(([, li]) => `${/data-light="(\w+)"/.exec(li!)?.[1] ?? "点"} ${/<span>([^<]*)<\/span>$/.exec(li!)?.[1]}`);
}

describe("没换过单号", () => {
  it("灯在最新那条上，更早的是灰点", async () => {
    expect(await rows(await inWarehouse())).toEqual(["purple 旧单号：派送中", "点 旧单号：已揽收"]);
  });
});

describe("换了后续单号", () => {
  let p: Pkg;
  beforeAll(async () => {
    p = await inWarehouse();
    await nextLeg(p);
  });

  it("新单号还没查到轨迹：旧单号那几条都不挂灯", async () => {
    expect(await rows(p)).toEqual(["点 旧单号：派送中", "点 旧单号：已揽收"]);
  });

  it("新单号查到更新的轨迹：灯挂在新单号最新那条上", async () => {
    await query(p, [1, "新单号：已到仓"]);
    expect(await rows(p)).toEqual(["purple 新单号：已到仓", "点 旧单号：派送中", "点 旧单号：已揽收"]);
  });
});

// 下面两处现在不对：it.fails 是「已知没过」，修好以后它会报错，把 .fails 去掉就行
describe("已知不对：灯挂到了旧单号上", () => {
  let late: Pkg;
  let fixed: Pkg;
  beforeAll(async () => {
    late = await inWarehouse();
    await nextLeg(late);
    await query(late, [5, "新单号：已揽收"]);
    fixed = await inWarehouse();
    expect((await setPackageTracking(db, fixed.id, { trackingNo: `${fixed.no}-FIXED` })).ok).toBe(true);
  });

  it("两种情况的轨迹都在页面上", async () => {
    expect((await rows(late)).map((r) => r.split(" ")[1]).sort()).toEqual(["旧单号：已揽收", "旧单号：派送中", "新单号：已揽收"].sort());
    expect(await rows(fixed)).toHaveLength(2);
  });

  it.fails("新单号的轨迹比旧单号最后一条还早：灯也该在新单号上", async () => {
    expect((await rows(late)).filter((r) => !r.startsWith("点"))).toEqual(["purple 新单号：已揽收"]);
  });

  it.fails("第一段的单号填错改对了、新的还没查到：错单号那条不该挂灯", async () => {
    expect((await rows(fixed)).filter((r) => !r.startsWith("点"))).toEqual([]);
  });
});
