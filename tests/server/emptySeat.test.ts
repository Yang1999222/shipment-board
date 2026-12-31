/**
 * 一单有几个包裹在等单号，带单号的信来了填进哪个（v3.14.0）：自动收进来的、核实队列里人点「关联」的，填的是同一个。
 * 每种情况两条路各跑一遍。单号、编号、商品、信全是编的。
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { asc, eq } from "drizzle-orm";
import { createMemoryDb, type AppDb } from "../../server/db/client.ts";
import { applyMigrations } from "../../server/db/migrate.ts";
import { auditLogs, orderItemAllocations, orderItems, orderPackages, orders, packages, reviewItems } from "../../server/db/schema.ts";
import { replaceOrderAllocations } from "../../server/services/allocations.ts";
import { processSourceRecord } from "../../server/services/mailIngest/process.ts";
import { upsertSourceRecord } from "../../server/services/mailIngest/sourceStore.ts";
import { setPackageForwarding } from "../../server/services/forwarding.ts";
import { createOrder, linkPackage } from "../../server/services/orders.ts";
import { addFollowupLeg } from "../../server/services/packageLegs.ts";
import { setPackageInbound } from "../../server/services/packageInbound.ts";
import { setPackageRoute } from "../../server/services/packageRoute.ts";
import { resolveReviewItem } from "../../server/services/reviewItems.ts";
import { call } from "./googleFake.ts";

let db: AppDb;
let client: PGlite;
let n = 0;
beforeAll(async () => {
  vi.stubEnv("FX_REFRESH", "0");
  vi.stubEnv("MAIL_TRUSTED_SENDERS", "amazon.co.jp");
  ({ db, client } = await createMemoryDb());
  await applyMigrations(db);
}, 60_000);
afterAll(async () => {
  vi.unstubAllEnvs();
  await client.close();
});
beforeEach(() => client.exec("TRUNCATE orders, packages, source_records, audit_logs, consolidations, cost_entries, stock_units, review_items, tasks CASCADE"));

const NO = "250-9610001-1000001";
const GOODS = ["DEMO 保温杯 480ml", "DEMO 折叠台灯 暖光", "DEMO 收纳盒 大号", "DEMO 晴雨伞 三折"] as const;
const [CUP, LAMP, BOX] = GOODS;
const [T1, T2, T3] = ["JD9610000001", "JD9610000002", "JD9610000003"] as const;
const [YAMATO, SAGAWA] = ["ヤマト運輸", "佐川急便"] as const;
/** 名单里的发件人自动收进来；别人转发的进核实队列，人点「关联」 */
const WAYS = { 自动收信: "shipment-tracking@amazon.co.jp", 核实队列: "demo@example.com" } as const;
type Way = keyof typeof WAYS;

type Empty = { carrier?: string; items?: string[]; fee?: number; route?: "direct" | "forwarding"; forwarder?: "myus"; kg?: number };
type Letter = { track?: string; names?: string[]; carrier?: string; /** 亚马逊给这个包裹的编号 */ box?: string; kind?: "已发货" | "配送途中" | "已送达" };

const boxes = async () => (await db.select({ p: packages }).from(orderPackages).innerJoin(packages, eq(packages.id, orderPackages.packageId)).orderBy(asc(orderPackages.createdAt), asc(packages.id))).map((r) => r.p);
const numbers = async () => (await boxes()).map((p) => p.trackingNo);
const theOrder = async () => (await db.select().from(orders))[0]!;
/** 一单几样东西各一件（几个包裹里都有的，有几个就几件），几个包裹都还没有单号 */
async function waiting(...list: Empty[]) {
  const id = (await createOrder(db, { platform: "Amazon.co.jp", orderNo: NO, items: GOODS.map((name) => ({ name, quantity: list.filter((b) => b.items?.includes(name)).length || 1 })), actor: "user" })).order!.id;
  const items = await db.select().from(orderItems);
  const allocations: { orderItemId: string; packageId: string; quantity: number }[] = [];
  for (const b of list) {
    const packageId = (await linkPackage(db, id, { stage: "pending_ship", carrier: b.carrier, linkSource: "manual" }))!.id;
    for (const name of b.items ?? []) allocations.push({ orderItemId: items.find((i) => i.name === name)!.id, packageId, quantity: 1 });
    if (b.fee) expect((await call(db, "POST", `/api/packages/${packageId}/costs`, { kind: "forwarding_fee", amount: b.fee, currency: "CNY", paidDay: "2026-12-01" })).status).toBe(200);
    if (b.route) expect(await setPackageRoute(db, packageId, b.route)).toBe(true);
    if (b.forwarder) expect(await setPackageForwarding(db, packageId, { forwarder: b.forwarder })).toBe(true);
    if (b.kg) expect(await setPackageInbound(db, packageId, { weightKg: b.kg })).toMatchObject({ ok: true });
  }
  if (allocations.length) await replaceOrderAllocations(db, id, { allocations, actor: "user" });
  return id;
}
/** 来一封信；进了队列的，人点「关联」到这一单。返回：没填成时跟人说的话 */
async function letter(way: Way, m: Letter = {}): Promise<string | undefined> {
  n += 1;
  const { record } = await upsertSourceRecord(db, {
    source: "qq_mail", externalId: `e${n}`, receivedAt: new Date(Date.now() - 24 * 3_600_000 + n * 1000), subject: `${m.kind ?? "已发货"}：“DEMO”`, sender: WAYS[way],
    rawText: `amazon.co.jp\n订单编号 ${NO}\n${(m.names ?? []).map((name) => `* ${name}\n数量: 1\n900 JPY\n`).join("\n")}\n${m.track === "" ? "" : `运单号: ${m.track ?? T1}\n`}${m.carrier ? `配送業者: ${m.carrier}\n` : ""}${m.box ? `追踪包裹\n[https://www.amazon.co.jp/progress-tracker/package?_encoding=UTF8&orderId=${NO}&packageIndex=0&shipmentId=${m.box}&vt=NOTIFICATIONS]\n` : ""}`,
  });
  const done = await processSourceRecord(db, record.id);
  expect(done, JSON.stringify(done)).toMatchObject({ ok: true });
  const [item, ...more] = await db.select().from(reviewItems).where(eq(reviewItems.status, "open"));
  expect([Boolean(item), more.length]).toEqual([way === "核实队列", 0]);
  if (!item) return undefined;
  const r = await resolveReviewItem(db, item.id, { action: "link_existing", targetOrderId: (await theOrder()).id, actor: "user" });
  if (!r.ok) await db.delete(reviewItems);
  return r.ok ? undefined : r.message;
}

describe.each(Object.keys(WAYS) as Way[])("%s", (way) => {
  /** at：填进第几个（1 起） */
  const filled = (at: number, of = 2) => Array.from({ length: of }, (_, i) => (i === at - 1 ? T1 : null));

  it.each<[string, Letter]>([
    ["没有编号", {}],
    ["带着亚马逊的包裹编号", { box: "DEMOa1" }],
    ["是签收信", { kind: "已送达" }],
    ["写了承运商", { carrier: YAMATO }],
  ])("几个都还空着，信%s：填先建的那个，不另建", async (_, m) => {
    await waiting({}, {});
    expect(await letter(way, m)).toBeUndefined();
    expect(await numbers()).toEqual(filled(1));
  });

  it("一封封来：各填一个，里面是哪样照信分好；都填满了才另建", async () => {
    await waiting({}, {});
    for (const [track, name, box] of [[T1, CUP, "DEMOa1"], [T2, LAMP, "DEMOb2"], [T3, BOX, "DEMOc3"]] as const) await letter(way, { track, names: [name], box });
    const inside = await db.select({ no: packages.trackingNo, name: orderItems.name }).from(orderItemAllocations).innerJoin(packages, eq(packages.id, orderItemAllocations.packageId)).innerJoin(orderItems, eq(orderItems.id, orderItemAllocations.orderItemId));
    expect([await numbers(), inside.map((r) => `${r.no} ${r.name}`).sort()]).toEqual([[T1, T2, T3], [`${T1} ${CUP}`, `${T2} ${LAMP}`, `${T3} ${BOX}`]]);
  });

  it.each<[string, Empty[], Letter, number]>([
    ["第一个写着别的快递：填没写快递的那个", [{ carrier: YAMATO }, {}], { carrier: SAGAWA }, 2],
    ["第二个写着同一家：填它，没写的留给别的", [{}, { carrier: YAMATO }], { carrier: YAMATO }, 2],
    ["信里没写快递：先填没写快递的", [{ carrier: YAMATO }, {}], {}, 2],
    ["信里没写快递、几个写的是同一家：先建的", [{ carrier: YAMATO }, { carrier: YAMATO }], {}, 1],
    ["第一个分了保温杯，信里是台灯：填空着的那个", [{ items: [CUP] }, {}], { names: [LAMP] }, 2],
    ["第一个分了保温杯，信里是保温杯", [{ items: [CUP] }, {}], { names: [CUP] }, 1],
    ["别的快递的排除以后只剩一个，信里没列商品：就是它", [{ carrier: YAMATO, items: [CUP] }, { items: [LAMP] }], { carrier: SAGAWA }, 2],
    ["几个上面记的运费一样多", [{ fee: 30 }, { fee: 30 }], {}, 1],
    ["几个都写着走转运", [{ route: "forwarding" }, { route: "forwarding" }], {}, 1],
    ["记过运费，可信里的商品说得清是哪个", [{ items: [CUP], fee: 30 }, { items: [LAMP], fee: 50 }], { names: [LAMP] }, 2],
    ["装的一样，记的运费也一样：先建的", [{ items: [CUP], fee: 30 }, { items: [CUP], fee: 30 }], { names: [CUP] }, 1],
    ["装的一样、运费不一样，可只有一个写着信里那家快递", [{ items: [CUP], fee: 30, carrier: YAMATO }, { items: [CUP], fee: 50, carrier: SAGAWA }], { names: [CUP], carrier: SAGAWA }, 2],
  ])("%s", async (_, list, m, at) => {
    await waiting(...list);
    expect(await letter(way, m)).toBeUndefined();
    expect(await numbers()).toEqual(filled(at));
  });

  it.each<[string, Empty[], Letter]>([
    ["写着的快递都不是信里那家", [{ carrier: YAMATO }, { carrier: SAGAWA }], { carrier: "UPS" }],
    ["信里的商品哪个里面都没有", [{ items: [CUP] }, { items: [LAMP] }], { names: [BOX] }],
  ])("%s：是另外一个包裹，另建", async (_, list, m) => {
    await waiting(...list);
    expect(await letter(way, m)).toBeUndefined();
    expect(await numbers()).toEqual([null, null, T1]);
  });

  // 填错了，以后的签收、运费就算到别的商品上
  it.each<[string, Empty[], Letter]>([
    ["有一个分了商品，信里没列是哪样", [{ items: [CUP] }, {}], {}],
    ["记的运费不一样", [{ fee: 30 }, { fee: 50 }], {}],
    ["只有一个记了运费", [{}, { fee: 30 }], {}],
    ["一个走转运、一个直邮", [{ route: "forwarding" }, { route: "direct" }], {}],
    ["只有一个指定了转运商", [{}, { forwarder: "myus" }], {}],
    ["只有一个记了入仓重量", [{ kg: 1.5 }, {}], {}],
    ["信里没写快递，几个写的又不是同一家", [{ carrier: YAMATO }, { carrier: SAGAWA }], {}],
    ["装的一样、信里说的就是这样，可记的运费不一样", [{ items: [CUP], fee: 30 }, { items: [CUP], fee: 50 }], { names: [CUP] }],
    ["装的一样、信里说的就是这样，可只有一个记了运费", [{ items: [CUP] }, { items: [CUP], fee: 50 }], { names: [CUP] }],
  ])("%s：说不准，在等的都不填", async (_, list, m) => {
    await waiting(...list);
    const said = await letter(way, m);
    // 自动收信照旧另记一个；队列里请人自己填
    if (way === "自动收信") expect(await numbers()).toEqual([null, null, T1]);
    else expect([said, await numbers()]).toEqual([expect.stringContaining(`这一单有 2 个包裹在等单号，说不准 ${T1} 是哪一个`), [null, null]]);
  });

  it("取消了的那个包裹，前一段用过的单号又来了：是新的一个，不填进在等的", async () => {
    await waiting({}, {}, {});
    await letter(way);
    const first = (await boxes())[0]!.id;
    expect(await addFollowupLeg(db, first, { trackingNo: T3, carrier: "顺丰" })).toMatchObject({ ok: true });
    await db.update(packages).set({ stage: "cancelled" }).where(eq(packages.id, first));
    await letter(way);
    expect(await numbers()).toEqual([T3, null, null, T1]);
  });

  it("已经来过写着编号的信，还说不准是哪个包裹：几个空着的运费不一样，也不填", async () => {
    await waiting({}, { fee: 30 });
    await letter("自动收信", { track: "", box: "DEMOa1", names: [CUP] });
    expect(await numbers()).toEqual([null, null]);
    const said = await letter(way, { box: "DEMOb2" });
    expect(await numbers()).toEqual([null, null]);
    if (way === "核实队列") expect(said).toContain("说不准");
    else expect((await db.select().from(auditLogs)).map((l) => l.summary)).toContain(`信里写着单号 ${T1}，没有填：说不准是哪个包裹的`);
  });
});

it("两封信同时到：各填一个", async () => {
  await waiting({}, {});
  await Promise.all([letter("自动收信", { track: T1 }), letter("自动收信", { track: T2 })]);
  expect((await numbers()).sort()).toEqual([T1, T2]);
});

/**
 * 随机：几个包裹先建好等单号，有的分好了里面是哪样，有的记了运费，有的写了快递；带单号的信打乱了来，自动收的、人关联的混着。
 * 每一轮只由种子决定，出错时打印做过的步骤。单独重跑：SEAT_SEED=123 npx vitest run tests/server/emptySeat.test.ts -t 随机。多跑：SEAT_ROUNDS=300（从 SEAT_FROM 开始，默认 1）。
 */
describe("随机", () => {
  const env = (name: string) => (process.env[`SEAT_${name}`] ? Number(process.env[`SEAT_${name}`]) : undefined);
  const seeds = env("SEED") != null ? [env("SEED")!] : Array.from({ length: env("ROUNDS") ?? 24 }, (_, i) => (env("FROM") ?? 1) + i);
  it.each(seeds)("种子 %i：什么都没记的不多建，记了东西的不填错", async (seed) => {
    let s = seed * 104729 + 7;
    const rnd = (k: number) => ((s = (s * 1103515245 + 12345) & 0x7fffffff), Math.floor((s / 0x7fffffff) * k) % k);
    const pick = <T,>(list: readonly T[]) => list[rnd(list.length)]!;

    /** 每个包裹里真正是什么、哪家送的；一半的轮数人什么都没记 */
    const plain = rnd(2) === 0;
    const truth = GOODS.slice(0, 2 + rnd(3)).map((name, i) => ({ name, carrier: pick([YAMATO, SAGAWA]), track: `JD961000010${i}` }));
    const list = truth.map((t): Empty => (plain ? {} : { ...pick<Empty>([{}, {}, { items: [t.name] }, { fee: 30 }, { fee: 50 }]), ...(rnd(3) ? {} : { carrier: t.carrier }) }));
    /** 分好了商品的，只能是它自己那个单号；没分的，记的运费要一样 */
    const like = (i: number) => (list[i]!.items ? `装着 ${list[i]!.items}` : `运费 ${list[i]!.fee ?? 0}`);
    await waiting(...list);
    const ids = (await boxes()).map((p) => p.id);
    const steps = [list.map((b, i) => `第 ${i + 1} 个 ${like(i)} ${b.carrier ?? "没写快递"}`).join("；")];

    const mails = truth.flatMap((t, i) => Array.from({ length: 1 + rnd(2) }, () => ({ i, way: pick(["自动收信", "核实队列"] as const), track: t.track, names: rnd(2) ? [t.name] : [], carrier: rnd(2) ? t.carrier : undefined, box: rnd(2) ? `DEMOp${i}` : undefined, kind: pick(["已发货", "配送途中"] as const) })));
    for (let k = mails.length - 1; k > 0; k--) { const j = rnd(k + 1); [mails[k], mails[j]] = [mails[j]!, mails[k]!]; }
    for (const { i, way, ...m } of mails) {
      const was = await boxes();
      const said = await letter(way, m);
      const now = await boxes();
      steps.push(`${way}：第 ${i + 1} 个的信${m.names.length ? "，列了商品" : ""}${m.carrier ? `，${m.carrier}` : ""}${m.box ? "，有编号" : ""} → ${now.map((p) => p.trackingNo?.slice(-1) ?? "空").join(" ")}${said ? "（请人填）" : ""}`);
      const bad: string[] = [];
      const numbered = now.flatMap((p) => p.trackingNo ?? []);
      if (new Set(numbered).size < numbered.length) bad.push("同一个单号挂了两个包裹");
      if (said && now.map((p) => p.trackingNo).join() !== was.map((p) => p.trackingNo).join()) bad.push("请人自己填的，却动了");
      if (plain && (said || now.length !== truth.length || !numbered.includes(m.track))) bad.push("几个都空着，应该填进其中一个");
      const at = ids.indexOf(now.find((p) => p.trackingNo === m.track)?.id ?? "");
      if (at >= 0 && like(at) !== like(i)) bad.push(`填进了第 ${at + 1} 个，它${like(at)}`);
      if (at >= 0 && m.carrier && !was[at]!.trackingNo && list[at]!.carrier && list[at]!.carrier !== m.carrier) bad.push(`填进了第 ${at + 1} 个，它写着 ${list[at]!.carrier}`);
      expect(bad, `种子 ${seed}\n${steps.join("\n")}`).toEqual([]);
    }
  });
});
