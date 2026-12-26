/**
 * 状态灯的服务端部分（R1.10，需求 §2.2.1）：清单和库存带出去的最后轨迹时间、换单号时间，
 * 「今天要处理」、库存筛选、AI 的停更和清关都用 shared/domain/packageLight.ts 一个判断。
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import type { BoardToday, StockPage, StockUnitDetail, StockUnitView } from "../../shared/contracts/stock.ts";
import { createMemoryDb, type AppDb } from "../../server/db/client.ts";
import { applyMigrations } from "../../server/db/migrate.ts";
import { events, orderItems, orderPackages, orders, packages } from "../../server/db/schema.ts";
import { runAs } from "../../server/identity.ts";
import { purchaseSummary } from "../../server/services/ai/analysis.ts";
import { ANALYSIS_TOOL, CHAT_TOOLS, runTool, type ChatRef } from "../../server/services/ai/chat.ts";
import { buildFacts } from "../../server/services/ai/summary.ts";
import { getOrder, listOrders } from "../../server/services/orders.ts";
import { addFollowupLeg, listPackageLegs, removeLastPackageLeg } from "../../server/services/packageLegs.ts";
import { STALE_AFTER_MS } from "../../shared/domain/packageLight.ts";
import { stockLight } from "../../src/lib/stockLight.ts";
import { call } from "./googleFake.ts";

const HOUR = 3_600_000;
let db: AppDb;
let client: PGlite;

type Box = { no?: string; stage?: string; latest?: string; /** 几小时前有轨迹，负数 = 时间写在将来 */ ago?: number[] };
async function order(name: string, boxes: Box[], extra: { quantity?: number; status?: string; amount?: string } = {}) {
  const [o] = await db.insert(orders).values({ platform: "demo", orderNo: `DEMO-${name}`, orderedAt: new Date(Date.now() - 6 * 24 * HOUR), currency: "CNY", amount: extra.amount ?? "7654.32", status: extra.status ?? "运输中" }).returning();
  await db.insert(orderItems).values({ orderId: o!.id, name: `DEMO ${name}`, quantity: extra.quantity ?? 1 });
  const ids: string[] = [];
  for (const [i, b] of boxes.entries()) {
    const [p] = await db.insert(packages).values({ carrier: "DemoExpress", trackingNo: b.no === undefined ? `LIGHT${name}${i}` : b.no || null, stage: b.stage ?? "in_transit", latestSummary: b.latest ?? null }).returning();
    await db.insert(orderPackages).values({ orderId: o!.id, packageId: p!.id, createdAt: new Date(Date.now() + i) });
    for (const h of b.ago ?? []) await db.insert(events).values({ objectType: "package", objectId: p!.id, occurredAt: new Date(Date.now() - h * HOUR), summary: b.latest ?? "运输中" });
    ids.push(p!.id);
  }
  return { id: o!.id, boxes: ids };
}
const stock = async (q = "") => (await call(db, "GET", `/api/stock?status=all&size=200${q}`)).json as StockPage;
const unitsOf = async (orderId: string) => (await stock(`&order=${orderId}`)).units;
const staleTodo = async () => ((await call(db, "GET", "/api/board/today")).json as BoardToday).todos.find((t) => t.kind === "stale")!;
const hoursAgo = (iso: string | null | undefined) => Math.round((Date.now() - Date.parse(iso!)) / HOUR);

type Tool = { total: number; shown: number; shipments: { trackingNo: string; hoursSinceLastEvent: number | null }[] };
async function list(input: Record<string, unknown>) {
  const refs = new Map<string, ChatRef & { explicit: boolean }>();
  const out = JSON.parse(await runTool({ db, privacy: { allowProductName: false, allowAmount: false } as never, nowMs: Date.now(), model: "m", refs, actions: [] }, "list_shipments", { limit: 30, ...input })) as Tool;
  return { ...out, nos: out.shipments.map((s) => s.trackingNo), refs: [...refs.values()] };
}

beforeAll(async () => {
  ({ db, client } = await createMemoryDb());
  await applyMigrations(db);
  await call(db, "GET", "/api/stock"); // 先开始用进销存：后面录的不算旧货
});
afterAll(async () => {
  await client.close();
});

describe("清单和订单详情带的两样时间", () => {
  it("lastEventAt：时间写在将来的轨迹不算最新，1 小时以内的算", async () => {
    const { id } = await order("FUTURE", [{ ago: [60, -30] }, { ago: [60, -0.5] }, { ago: [-30] }]);
    const shown = (await listOrders(db)).find((o) => o.id === id)!.packages!;
    const detail = (await getOrder(db, id))!.packages!;
    for (const list of [shown, detail]) {
      expect(hoursAgo(list[0]!.lastEventAt)).toBe(60);
      expect(Date.parse(list[1]!.lastEventAt!)).toBeGreaterThan(Date.now());
      expect(list[2]!.lastEventAt).toBeNull();
    }
  });

  it("trackingSince：第 2 段起才有，是最后一段开始的时间；删掉后续段又没有了", async () => {
    const { id, boxes } = await order("LEG", [{ stage: "at_warehouse", ago: [100] }, { ago: [100] }]);
    const read = async () => {
      const a = (await listOrders(db)).find((o) => o.id === id)!.packages!.map((p) => p.trackingSince);
      expect((await getOrder(db, id))!.packages!.map((p) => p.trackingSince)).toEqual(a);
      return a;
    };
    expect(await read()).toEqual([null, null]);
    expect(await addFollowupLeg(db, boxes[0]!, { carrier: "DemoPost", trackingNo: "LIGHTNEXT01" })).toMatchObject({ ok: true });
    const legs = await listPackageLegs(db, boxes[0]!);
    expect(await read()).toEqual([legs.at(-1)!.createdAt.toISOString(), null]);
    expect(await addFollowupLeg(db, boxes[0]!, { carrier: "DemoPost", trackingNo: "LIGHTNEXT02" })).toMatchObject({ ok: true });
    const third = (await listPackageLegs(db, boxes[0]!)).at(-1)!;
    expect(third.seq).toBe(3);
    expect(await read()).toEqual([third.createdAt.toISOString(), null]);
    for (const leg of (await listPackageLegs(db, boxes[0]!)).slice(1).reverse()) expect(await removeLastPackageLeg(db, boxes[0]!, leg.id)).toMatchObject({ ok: true });
    expect(await read()).toEqual([null, null]);
  });
});

describe("库存的件", () => {
  it("在包裹里的带那一个；还没分到包裹的带可能在的几个，已取消的不算；没包裹的是空的", async () => {
    const one = await order("ONE", [{ latest: "离开转运中心", ago: [70, -20] }]);
    const two = await order("TWO", [{ ago: [5] }, { stage: "delivered", ago: [9] }, { stage: "cancelled" }], { quantity: 2 });
    const none = await order("NONE", []);
    const [u] = await unitsOf(one.id);
    expect(u!.packages).toEqual([{ id: one.boxes[0], carrier: "DemoExpress", stage: "in_transit", trackingNo: "LIGHTONE0", latest: "离开转运中心", lastEventAt: expect.any(String), trackingSince: null }]);
    expect(hoursAgo(u!.packages[0]!.lastEventAt)).toBe(70);
    const pair = await unitsOf(two.id);
    expect(pair.map((x) => [x.packageId, x.packages.map((p) => p.id)])).toEqual([[null, two.boxes.slice(0, 2)], [null, two.boxes.slice(0, 2)]]);
    expect(stockLight(pair[0]!, Date.now())).toMatchObject({ color: "blue", text: "国际运输 · 1/2 已签收" });
    expect((await unitsOf(none.id))[0]!.packages).toEqual([]);
    // 单件抽屉是同一份
    const detail = (await call(db, "GET", `/api/stock/units/${u!.id}`)).json as StockUnitDetail;
    expect(detail.unit.packages).toEqual(u!.packages);
  });

  it("帮手看得到灯要的，看不到金额", async () => {
    const { id } = await order("HELPER", [{ ago: [70] }, { ago: [3] }], { amount: "8642.97" });
    const boss = (await unitsOf(id))[0]!;
    expect(boss.cost!.total).toBe("8642.97");
    const r = await runAs({ role: "helper" } as never, () => call(db, "GET", `/api/stock?status=all&order=${id}`));
    const unit = (r.json as StockPage).units[0] as StockUnitView;
    expect(unit.packages).toEqual(boss.packages);
    expect(unit.packages).toHaveLength(2);
    expect(unit.cost).toBeUndefined();
    expect(JSON.stringify(r.json)).not.toContain("8642");
  });
});

describe("停更只有一个判断", () => {
  it("「今天要处理」和 todo=stale：已入仓的、没单号的、刚换单号的不算；将来的轨迹压不住停更", async () => {
    const before = (await staleTodo()).items.map((i) => i.packageId);
    const quiet = await order("QUIET", [{ ago: [50] }], { quantity: 2 });
    const hidden = await order("HIDDEN", [{ ago: [130, -40] }]);
    const skipped = [
      await order("FRESH", [{ ago: [47] }]),
      await order("STORED", [{ stage: "at_warehouse", ago: [90] }]),
      await order("NONUMBER", [{ no: "", ago: [90] }]),
      await order("SILENT", [{}]),
      await order("MOVED", [{ stage: "at_warehouse", ago: [90] }]),
    ];
    await addFollowupLeg(db, skipped[4]!.boxes[0]!, { carrier: "DemoPost", trackingNo: "LIGHTMOVED1" });
    const todo = await staleTodo();
    const fresh = todo.items.filter((i) => !before.includes(i.packageId));
    expect(fresh.map((i) => [i.packageId, i.title, i.detail])).toEqual([
      [hidden.boxes[0], "DEMO HIDDEN", "停更 5 天 · DemoExpress LIGHTHIDDEN0"],
      [quiet.boxes[0], "DEMO QUIET 等 2 件", "停更 50 小时 · DemoExpress LIGHTQUIET0"],
    ]);
    const listed = new Set((await stock("&todo=stale")).units.map((u) => u.orderId));
    expect([quiet, hidden, ...skipped].map((o) => listed.has(o.id))).toEqual([true, true, false, false, false, false, false]);
    // 筛出来的就是亮红灯的
    const red = (await stock()).units.filter((u) => stockLight(u, Date.now()).color === "red").map((u) => u.id);
    expect((await stock("&todo=stale")).units.map((u) => u.id).sort()).toEqual(red.sort());
  });

  it("还没分到包裹的件：可能在的那个停更了也要列出来，写明不一定", async () => {
    const { id, boxes } = await order("MAYBE", [{ ago: [3] }, { ago: [75] }]);
    const item = (await staleTodo()).items.find((i) => i.orderId === id);
    expect(item).toMatchObject({ packageId: boxes[1], title: "DEMO MAYBE", detail: "停更 75 小时 · DemoExpress LIGHTMAYBE1 · 可能在这个包裹里" });
    expect((await stock("&todo=stale")).units.some((u) => u.orderId === id)).toBe(true);
  });

  it("每日小结的停更数和首页一样", async () => {
    const day = new Date(Date.now() + 8 * HOUR).toISOString().slice(0, 10);
    const facts = await buildFacts(db, { kind: "daily", period: day, day, from: day, to: day } as never);
    const todo = await staleTodo();
    expect(facts.logistics.stale).toBe(todo.total);
    expect(facts.logistics.top[0]!.packageId).toBe(todo.items[0]!.packageId);
  });
});

describe("AI 用同一个判断", () => {
  it("清关中按最新轨迹认：已放行、出口那头、已入仓的不算", async () => {
    const yes = await order("CUSTOMS", [{ latest: "进口清关处理中", ago: [4] }, { latest: "Held by customs", ago: [80] }]);
    await order("CLEARED", [{ latest: "清关完成，已放行", ago: [4] }, { latest: "出口清关中", ago: [4] }, { latest: "清关中", stage: "at_warehouse", ago: [4] }, { latest: "清关中", stage: "delivered", ago: [4] }]);
    const r = await list({ filter: "customs" });
    expect(r).toMatchObject({ total: 2, shown: 2 });
    expect(r.refs.map((x) => x.packageId).sort()).toEqual([...yes.boxes].sort());
    expect(r.nos).toEqual(["LIGHTCUSTOMS1", "LIGHTCUSTOMS0"]); // 最久没动静的在前
    expect(await list({ filter: "customs", limit: 1 })).toMatchObject({ total: 2, shown: 1, nos: ["LIGHTCUSTOMS1"] });
  });

  it("停更：已入仓、没单号、刚换单号的不算，将来的轨迹不算最新；每张卡上的小时数也一样", async () => {
    const r = await list({ filter: "stale", hours: 48 });
    expect(r.nos).toEqual(expect.arrayContaining(["LIGHTQUIET0", "LIGHTHIDDEN0", "LIGHTONE0"]));
    for (const no of ["LIGHTFRESH0", "LIGHTSTORED0", "LIGHTMOVED1", "LIGHTSILENT0"]) expect(r.nos).not.toContain(no);
    expect(r.nos).not.toContain(null);
    expect(r.nos[0]).toBe("LIGHTHIDDEN0");
    const hours = new Map(r.refs.map((x) => [x.trackingNo, x.staleHours]));
    expect(hours.get("LIGHTHIDDEN0")).toBe(130);
    expect(hours.get("LIGHTQUIET0")).toBe(50);
    expect(r.shipments[0]!.hoursSinceLastEvent).toBe(130);
    expect((await list({ filter: "stale", hours: 120 })).nos).toEqual(["LIGHTHIDDEN0"]);
    // 不是停更的，卡上没有小时数
    const open = await list({ filter: "open" });
    expect(open.refs.find((x) => x.trackingNo === "LIGHTSTORED0")!.staleHours).toBeNull();
    expect(open.refs.find((x) => x.trackingNo === "LIGHTMOVED1")!.staleHours).toBeNull();
  });

  it("没说几小时就按停更的判断；说了几小时照说的算；工具说明里写的是同一个数", async () => {
    const asked = await list({ filter: "stale", hours: 48 });
    const plain = await list({ filter: "stale" });
    expect(plain.nos).toEqual(asked.nos);
    expect(plain.nos).toContain("LIGHTQUIET0"); // 停了 50 小时
    expect((await list({ filter: "stale", hours: 72 })).nos).not.toContain("LIGHTQUIET0");
    const hours = STALE_AFTER_MS / HOUR;
    const tool = JSON.stringify(CHAT_TOOLS.find((t) => t.name === "list_shipments"));
    expect(tool).toContain(`超过 hours 小时（默认 ${hours}）没有新轨迹`);
    expect(tool).toContain(`多少小时没更新算停更，默认 ${hours}`);
    expect(ANALYSIS_TOOL.description).toContain(`超过 ${hours} 小时没新轨迹`);
  });

  it("购买与物流汇总里要跟进的包裹：超过 48 小时就算", async () => {
    const { data, attention } = await purchaseSummary(db, { days: 30, groupBy: "carrier", allowAmount: false, nowMs: Date.now() });
    expect(data.total.orders).toBeGreaterThan(0);
    const stale = new Map((await list({ filter: "stale", hours: 48 })).refs.map((x) => [x.packageId, x.staleHours]));
    expect(attention).toEqual([...stale].sort((a, b) => b[1]! - a[1]!).slice(0, 6).map(([packageId, quietHours]) => ({ packageId, quietHours })));
  });
});
