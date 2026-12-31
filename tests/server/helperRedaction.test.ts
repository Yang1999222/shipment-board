/**
 * v3.1 帮手（需求 §5.4、复审 A1）：任何接口都看不到买入价、成本、占用资金和利润。
 *
 * 这里直接遍历路由表 ROUTES，以后新加的接口自动被查到：
 * - 没标 helper 的：帮手一律 403，而且处理函数没有运行。
 * - 标了 helper 的：用编造的数据真的请求一遍，响应里不能有成本 / 利润的字段名，也不能有那些金额（写在文字里的也算）。
 *   地址固定、不用参数的 GET 自动测；带编号的、要参数的、会改数据的，要在下面的 CASES 里登记怎么请求，没登记测试就失败。
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { PGlite } from "@electric-sql/pglite";
import { shanghaiDay } from "../../server/services/fxRates.ts";
import { eq } from "drizzle-orm";
import { COST_KEYS, PROFIT_KEYS, type BoardToday, type SalesPage, type StockPage, type StockUnitDetail } from "../../shared/contracts/stock.ts";
import { createMemoryDb, type AppDb } from "../../server/db/client.ts";
import { applyMigrations } from "../../server/db/migrate.ts";
import {
  aiSummaries, boardMembers, consolidationPackages, consolidations, costEntries, mediaImages, orderItems, orderPackages, orders, packages, salesChannels, stockMoves, stockSettings, stockUnits, taskExternals, taskLinks, tasks,
} from "../../server/db/schema.ts";
import { cachedRead, RawJson } from "../../server/http/readCache.ts";
import { sendJsonText, sendPrepared, send } from "../../server/http/respond.ts";
import { dispatch, matchRoute, type Route } from "../../server/http/router.ts";
import { ADMIN_IDENTITY, LOCAL_IDENTITY, runAs, type Identity } from "../../server/identity.ts";
import { ROUTES } from "../../server/routes/index.ts";
import { createMember } from "../../server/services/members.ts";
import { call } from "./googleFake.ts";

type Req = { path: string; body?: unknown; /** 应该返回的状态，默认 200；报错的文字也要查 */ status?: number };
type World = Awaited<ReturnType<typeof seed>>;

const ID = "00000000-0000-4000-8000-000000000000";
const EXTERNAL = "DEMOOUTSIDE";
/** 「PATCH /api/sales/:id」：带编号的地方写成 :id */
const nameOf = (r: Route) =>
  `${r.method} ${typeof r.pattern === "string" ? r.pattern : r.pattern.source.replace(/^\^|\$$/g, "").replace(/\\\//g, "/").replace(/\([^)]*\)/g, ":id")}`;
const samplePath = (r: Route) => nameOf(r).slice(r.method.length + 1).replaceAll(":id", ID);

/**
 * ★ 登记：标了 helper: true 的接口怎么请求。键是 nameOf 的写法，值返回一个或几个请求。
 * w 是编造的数据：w.unit("价格") 造一件到手的货并返回件的编号，w.sell(件) 用老板身份卖出并返回那一笔。
 * 成功的和报错的都登记，报错的写上 status。
 */
const CASES: Record<string, (w: World) => Req[] | Promise<Req[]>> = {
  "GET /api/stock": () => ["", "?status=all&size=200", "?status=all&q=DEMO", "?todo=unlisted", "?todo=toship"].map((q) => ({ path: `/api/stock${q}` })),
  "GET /api/stock/units/:id": (w) => [
    ...[w.plain, w.soldChanged, w.shared, w.noCost].map((id) => ({ path: `/api/stock/units/${id}` })),
    { path: `/api/stock/units/${ID}`, status: 404 },
  ],
  "GET /api/stock/thumb/:id": (w) => [{ path: `/api/stock/thumb/${w.productImage}` }, { path: `/api/stock/thumb/${w.orderShot}`, status: 404 }],
  "GET /api/sales": () => ["", "?status=toship", "?q=DEMO"].map((q) => ({ path: `/api/sales${q}` })),
  "POST /api/stock/list": async (w) => [
    { path: "/api/stock/list", body: { unitIds: [await w.unit("5101.11")], price: "9001", channelIds: [w.channelId] } },
    { path: "/api/stock/list", body: { unitIds: [w.soldChanged], price: "9001" }, status: 409 },
    { path: "/api/stock/list", body: { unitIds: [w.plain], price: "贵" }, status: 400 },
  ],
  "POST /api/stock/unlist": async (w) => [
    { path: "/api/stock/unlist", body: { unitIds: [await w.unit("5102.12")] } },
    { path: "/api/stock/unlist", body: { unitIds: [w.soldChanged] }, status: 409 },
  ],
  "POST /api/stock/check": async (w) => {
    const unitIds = [await w.unit("5103.13")];
    return [...["need", "done"].map((state) => ({ path: "/api/stock/check", body: { unitIds, state } })), { path: "/api/stock/check", body: { unitIds, state: "x" }, status: 400 }];
  },
  "POST /api/stock/receive": (w) => [
    { path: "/api/stock/receive", body: { packageIds: [w.transitPackage] } },
    { path: "/api/stock/receive", body: { packageIds: [ID] }, status: 409 },
    { path: "/api/stock/receive", body: {}, status: 400 },
  ],
  "POST /api/sales": async (w) => {
    const unitIds = [await w.unit("5104.14"), await w.unit("5105.15")];
    const body = { unitIds, channelId: w.channelId, price: "19002", platformFee: "12" };
    return [{ path: "/api/sales", body }, { path: "/api/sales", body, status: 409 }, { path: "/api/sales", body: { ...body, price: "-1" }, status: 400 }];
  },
  "POST /api/sales/batch": async (w) => {
    const rows = [{ unitId: await w.unit("5116.27"), price: "9101" }, { unitId: await w.unit("5117.28"), price: "9102", platformFee: "3" }];
    const body = { channelId: w.channelId, state: "shipped", rows };
    const path = "/api/sales/batch";
    return [{ path, body: { ...body, state: "done" }, status: 403 }, { path, body }, { path, body, status: 409 }, { path, body: { ...body, rows: [] }, status: 400 }];
  },
  "POST /api/sales/import/preview": async (w) => {
    await w.unit("5113.24");
    const rows = [{ row: 2, externalOrderNo: "900000000001", price: "9100", title: "DEMO" }];
    return [
      { path: "/api/sales/import/preview", body: { channelId: w.channelId, rows } },
      { path: "/api/sales/import/preview", body: { channelId: ID, rows }, status: 400 },
    ];
  },
  "POST /api/sales/import/commit": async (w) => {
    const sold = await w.unit("5115.26");
    await w.sell(sold);
    const row = (no: string) => [{ row: 2, externalOrderNo: no, price: "9100", title: "DEMO" }];
    const body = { channelId: w.channelId, returns: [] };
    return [
      { path: "/api/sales/import/commit", body: { ...body, rows: row("900000000002"), choices: { "900000000002": [await w.unit("5114.25")] } } },
      { path: "/api/sales/import/commit", body: { ...body, rows: row("900000000003"), choices: { "900000000003": [sold] } }, status: 409 },
    ];
  },
  "GET /api/sales/:id": async (w) => [{ path: `/api/sales/${(await w.sell(await w.unit("5112.23"))).id}` }, { path: `/api/sales/${ID}`, status: 404 }],
  "PATCH /api/sales/:id": async (w) => {
    const s = await w.sell(await w.unit("5106.16"));
    const path = `/api/sales/${s.id}`;
    return [
      { path, body: { rowVersion: s.rowVersion, price: "9003" } },
      { path, body: { rowVersion: s.rowVersion, price: "9004" }, status: 409 },
      { path, body: { price: "9004" }, status: 400 },
    ];
  },
  "POST /api/sales/:id/ship": async (w) => {
    const path = `/api/sales/${(await w.sell(await w.unit("5107.17"))).id}/ship`;
    return [{ path, body: { shippingFee: "8" } }, { path, body: { shippingFee: "8" }, status: 409 }];
  },
  "POST /api/sales/:id/cancel": async (w) => {
    const path = `/api/sales/${(await w.sell(await w.unit("5108.18"))).id}/cancel`;
    return [{ path }, { path, status: 409 }];
  },
  "POST /api/sales/:id/return": async (w) => {
    const path = `/api/sales/${(await w.sell(await w.unit("5109.19"), { shippingFee: "8" })).id}/return`;
    return [{ path, body: { needsCheck: true } }, { path, status: 409 }];
  },
  "PATCH /api/me": () => [{ path: "/api/me", body: { name: "DEMO 帮手甲" } }, { path: "/api/me", body: { name: "" }, status: 400 }],
  "PUT /api/me/password": () => [
    { path: "/api/me/password", body: { current: "wrong-pass-00", next: "helper-pass-02" }, status: 400 },
    { path: "/api/me/password", body: { current: "helper-pass-01", next: "helper-pass-02" } },
  ],
  "POST /api/client-error": () => [{ path: "/api/client-error", body: { message: "DEMO 页面出错" } }],
};

// ---- 编造的数据 --------------------------------------------------------------

/** 写在备注、费用说明、AI 小结里的金额；别处不会出现。 */
const NOTE_AMOUNTS = ["90817.26", "80716.35", "70615.44"];

async function seed(db: AppDb) {
  await db.update(stockSettings).set({ startedAt: new Date("2026-01-01") });
  const channelId = (await db.select().from(salesChannels)).find((c) => c.name === "闲鱼")!.id;
  let n = 0;
  async function order(amount: string | null, o: { quantity?: number; stage?: string; currency?: string; fxRate?: string } = {}) {
    n++;
    const [row] = await db
      .insert(orders)
      .values({
        platform: "Amazon.co.jp", orderNo: `DEMO-H-${n}`, currency: o.currency ?? "CNY", amount, fxRate: o.fxRate, createdAt: new Date(Date.UTC(2026, 5, n)), orderedAt: new Date(Date.UTC(2026, 5, n)),
        notes: `进价 ${NOTE_AMOUNTS[0]}`, remark: `这单花了 ¥${NOTE_AMOUNTS[0]}`,
      })
      .returning();
    const [item] = await db.insert(orderItems).values({ orderId: row!.id, name: `DEMO 商品 ${n}`, quantity: o.quantity ?? 1, unitPrice: amount }).returning();
    const [pkg] = await db.insert(packages).values({ stage: o.stage ?? "delivered", carrier: "UPS", trackingNo: `1Z999AA101234567${String(n).padStart(2, "0")}` }).returning();
    await db.insert(orderPackages).values({ orderId: row!.id, packageId: pkg!.id });
    const units = async () => (await staff<StockPage>("GET", "/api/stock?status=all&size=200")).units.filter((u) => u.orderId === row!.id).map((u) => u.id);
    return { orderId: row!.id, itemId: item!.id, packageId: pkg!.id, units };
  }
  async function staff<T>(method: string, path: string, body?: unknown): Promise<T> {
    const r = await call(db, method, path, body);
    if (r.status !== 200) throw new Error(`${method} ${path} → ${r.status} ${r.text}`);
    return r.json as T;
  }
  const unit = async (amount: string) => (await (await order(amount)).units())[0]!;
  const sell = async (unitId: string, more: Record<string, unknown> = {}) =>
    (await staff<{ sale: SalesPage["sales"][number] }>("POST", "/api/sales", { unitIds: [unitId], channelId, price: "9000", platformFee: "10", ...more })).sale;

  // 便宜的先买、贵的后买，按成本排和默认排不一样
  const plain = await unit("48261.93");
  const cheap = await unit("1187.31");
  // 日元订单 + 包裹上的费用 + 整箱的费用，三件平摊
  const jp = await order("735194", { quantity: 3, stage: "in_transit", currency: "JPY", fxRate: "0.0482" });
  const [box] = await db.insert(consolidations).values({ consolidationNo: "DEMO-BOX-1" }).returning();
  await db.insert(consolidationPackages).values({ consolidationId: box!.id, packageId: jp.packageId, role: "inbound" });
  await db.insert(costEntries).values([
    { kind: "import_tax", scopeType: "package", scopeId: jp.packageId, amount: "1733.77", currency: "CNY", paidAt: new Date("2026-06-20"), note: `补税 ${NOTE_AMOUNTS[1]}` },
    { kind: "forwarding_fee", scopeType: "consolidation", scopeId: box!.id, amount: "2911.59", currency: "CNY", paidAt: new Date("2026-06-20") },
  ]);
  const shared = (await jp.units())[0]!;
  const noCost = (await (await order(null)).units())[0]!;

  // 卖出后成本真的变一次：对账会写一条「成本变动」的状态记录
  const changed = await order("36127.41");
  const soldChanged = (await changed.units())[0]!;
  await sell(soldChanged, { note: "DEMO 买家要发票", shippingFee: "6" });
  await db.update(orders).set({ amount: "36927.88" }).where(eq(orders.id, changed.orderId));
  await staff("GET", "/api/stock");
  await sell(await unit("6241.07")); // 还没发货，留在「待发货」里

  // 从飞书、Notion、Google 拉来的待办：标题、原文链接、外面的编号都带 EXTERNAL
  for (const provider of ["feishu", "notion", "google_tasks"]) {
    const [t] = await db.insert(tasks).values({ type: "manual", title: `${EXTERNAL} ${provider}`, source: provider, kind: "work", dueAt: new Date() }).returning();
    await db.insert(taskExternals).values({ taskId: t!.id, provider, externalId: `${EXTERNAL}-${provider}` });
    await db.insert(taskLinks).values({ taskId: t!.id, url: `https://example.com/${EXTERNAL}`, title: EXTERNAL });
  }

  await db.insert(aiSummaries).values({ kind: "daily", period: shanghaiDay(new Date()), content: `占用资金 ${NOTE_AMOUNTS[2]} 元，本月利润 5120.66 元。` });
  const image = { orderId: jp.orderId, mimeType: "image/png", byteSize: 8, data: Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]) };
  const [product, shot] = await db.insert(mediaImages).values([{ ...image, kind: "product", isMain: true }, { ...image, kind: "order_shot" }]).returning();
  return { db, order, unit, sell, staff, channelId, plain, cheap, shared, noCost, soldChanged, transitPackage: (await order("5110.21", { stage: "in_transit" })).packageId, productImage: product!.id, orderShot: shot!.id };
}

// ---- 查漏 --------------------------------------------------------------------

const HIDDEN = new Set<string>([...COST_KEYS, ...PROFIT_KEYS]);

function leaves(v: unknown, at = ""): { at: string; key: string; value: unknown }[] {
  if (Array.isArray(v)) return v.flatMap((x, i) => leaves(x, `${at}[${i}]`));
  if (!v || typeof v !== "object") return [{ at, key: "", value: v }];
  return Object.entries(v).flatMap(([key, x]) => {
    const path = at ? `${at}.${key}` : key;
    return [...(HIDDEN.has(key) ? [{ at: path, key, value: x }] : []), ...leaves(x, path)];
  });
}

/** 一段文字里的数字；编号和时间先去掉，免得碰巧撞上。 */
function numbersIn(v: unknown): number[] {
  const text = String(v ?? "")
    .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, " ")
    .replace(/\d{4}-\d{2}-\d{2}T[\d:.]+Z?/g, " ")
    .replace(/(\d)[,，](?=\d{3}(?!\d))/g, "$1");
  return (text.match(/\d+(?:\.\d+)?/g) ?? []).map(Number);
}

/** 现在库里所有的成本和利润：直接取自数据表，加上老板看到的响应里那些字段。元、分、取整都算。 */
async function secretAmounts(w: World): Promise<Set<number>> {
  const out: unknown[] = [...NOTE_AMOUNTS, "5120.66"];
  for (const u of await w.db.select().from(stockUnits)) out.push(u.itemCostCny, u.feesCny, u.costCny);
  for (const o of await w.db.select().from(orders)) out.push(o.amount);
  for (const i of await w.db.select().from(orderItems)) out.push(i.unitPrice);
  for (const c of await w.db.select().from(costEntries)) out.push(c.amount);
  for (const m of await w.db.select().from(stockMoves)) if (m.reason === "成本变动") out.push(m.from, m.to);
  for (const path of ["/api/stock?status=all&size=200", "/api/sales?size=200", "/api/board/today", "/api/sales/summary"]) {
    const hidden = (v: unknown, inside: boolean): void => {
      if (Array.isArray(v)) return v.forEach((x) => hidden(x, inside));
      if (v && typeof v === "object") return Object.entries(v).forEach(([k, x]) => hidden(x, inside || HIDDEN.has(k)));
      if (inside) out.push(v);
    };
    hidden(await w.staff("GET", path), false);
  }
  const secrets = new Set<number>();
  // 1000 以下的不查：0、1、件数这类会误报；编造的成本都在 1000 以上
  for (const raw of out) for (const n of numbersIn(raw)) if (n >= 1000) for (const x of [n, Math.round(n), Math.round(n * 100)]) secrets.add(x);
  // 卖价帮手能看；年份（编的数据是 2026 年的，卖出记在今天）会出现在日期里
  for (const n of [9000, 9001, 9003, 9004, 19002, 2026, Number(shanghaiDay().slice(0, 4))]) secrets.delete(n);
  return secrets;
}

function findLeaks(json: unknown, secrets: Set<number>): string[] {
  return leaves(json).flatMap(({ at, key, value }) => (key ? [`${at}（字段名）`] : numbersIn(value).some((n) => secrets.has(n)) ? [at] : []));
}

// ---- 测试 --------------------------------------------------------------------

let db: AppDb;
let client: PGlite;
let w: World;
let helper: Identity;

beforeAll(async () => {
  ({ db, client } = await createMemoryDb());
  await applyMigrations(db);
  w = await seed(db);
  const m = await createMember(db, { name: "DEMO 帮手", password: "helper-pass-01", role: "helper" }, "admin");
  helper = { kind: "member", id: m.id, name: m.name, role: "helper" };
}, 90_000);
afterAll(() => client.close());

const asHelper = (method: string, path: string, body?: unknown) => runAs(helper, () => call(db, method, path, body));
/** 用给定的路由表走一遍 dispatch，返回状态和正文。 */
async function run(routes: readonly Route[], who: Identity, method: string, path: string) {
  const out = { status: 0, text: "" };
  const res = {
    headersSent: false, writableEnded: false, req: { headers: {} }, setHeader() {},
    set statusCode(v: number) { out.status = v; },
    end(data?: string | Buffer) { out.text = String(data ?? ""); res.headersSent = res.writableEnded = true; },
  };
  const url = new URL(`http://127.0.0.1${path}`);
  const handled = await runAs(who, () => dispatch(routes, { req: { method } as IncomingMessage, res: res as unknown as ServerResponse, url, path: url.pathname, db }));
  return { ...out, handled, json: out.text ? (JSON.parse(out.text) as Record<string, unknown>) : null };
}

describe("帮手：没标 helper 的接口一律 403", () => {
  const ran: string[] = [];
  const spied: Route[] = ROUTES.map((r) => ({ ...r, handle: async ({ res }) => { ran.push(nameOf(r)); send(res, 200, { ok: true }); } }));
  const closed = ROUTES.filter((r) => !r.helper);

  it("每一条都拦下，处理函数没有运行；认不出的角色也一样", async () => {
    expect(closed.length).toBeGreaterThan(150);
    const wrong: string[] = [];
    for (const who of [helper, { ...helper, role: "owner" } as unknown as Identity]) {
      for (const r of closed) {
        const path = samplePath(r);
        if (!matchRoute(r, r.method, path)) wrong.push(`${nameOf(r)}：samplePath 造不出能对上的地址，带编号的地方请写 ([^/]+)`);
        const got = await run(spied, who, r.method, path);
        if (got.status !== 403 || got.json?.code !== "helper_forbidden") wrong.push(`${nameOf(r)} → ${got.status} ${got.text}`);
      }
    }
    expect(wrong).toEqual([]);
    expect(ran).toEqual([]);
  });

  it("老板和成员照常能用", async () => {
    for (const who of [LOCAL_IDENTITY, ADMIN_IDENTITY, { ...helper, role: "member" } as Identity]) {
      expect((await run(spied, who, "GET", "/api/orders")).status).toBe(200);
    }
  });

  it("含金额、原文、截图的接口确实关着", async () => {
    for (const path of ["/api/orders", "/api/orders?view=board", "/api/bill?month=2026-06", "/api/sales/summary", "/api/ledger/export", "/api/audit", "/api/tasks", "/api/ai/logs", "/api/members", `/api/images?orderId=${ID}`, `/api/images/${w.orderShot}/full`, `/api/images/${w.productImage}/full`]) {
      const got = await asHelper("GET", path);
      expect([path, got.status, got.json?.code]).toEqual([path, 403, "helper_forbidden"]);
    }
  });

  it("外部待办：老板在待办、链接、导出里看得到，帮手一处都拿不到", async () => {
    for (const path of ["/api/tasks", "/api/tasks?includeClosed=1", "/api/task-links", "/api/ledger/export"]) {
      expect((await call(db, "GET", path)).text, path).toContain(EXTERNAL);
      const got = await asHelper("GET", path);
      expect([path, got.status, got.text.includes(EXTERNAL)]).toEqual([path, 403, false]);
    }
    for (const path of ["/api/task-sync/status", "/api/google/status"]) expect((await asHelper("GET", path)).status, path).toBe(403);
    expect((await asHelper("POST", "/api/ai/chat", { question: "有什么待办？" })).status).toBe(403);
  });

  it("同一路径有几条时逐条判断：前面没标的就停，不会漏到后面标了的；标了的没回应，也不会漏到没标的", async () => {
    const seen: string[] = [];
    const route = (id: string, extra: Partial<Route>, answers = true): Route => ({ method: "GET", pattern: "/api/x", handle: async ({ res }) => { seen.push(id); if (answers) send(res, 200, { ok: true }); }, ...extra });
    expect((await run([route("a", {}), route("b", { helper: true })], helper, "GET", "/api/x")).status).toBe(403);
    expect(seen).toEqual([]);
    expect((await run([route("c", { helper: true }, false), route("d", { pattern: /^\/api\/x/ })], helper, "GET", "/api/x")).status).toBe(403);
    expect(seen).toEqual(["c"]);
    // 标错了：既要管理员又标了帮手，还是拦下
    const both = await run([route("e", { helper: true, role: "admin" })], helper, "GET", "/api/x");
    expect([both.status, both.json?.code, seen]).toEqual([403, "admin_only", ["c"]]);
  });
});

describe("帮手：标了 helper 的接口，响应里没有成本和利润", () => {
  const open = ROUTES.filter((r) => r.helper);

  it("CASES 里登记的都还在路由表里", () => {
    const names = new Set(open.map(nameOf));
    expect(Object.keys(CASES).filter((k) => !names.has(k)), "这些接口没了或改了名，请删掉登记").toEqual([]);
  });

  for (const r of open) {
    const name = nameOf(r);
    it(name, async () => {
      const auto = r.method === "GET" && typeof r.pattern === "string";
      const make = CASES[name] ?? (auto ? () => [{ path: r.pattern as string }] : null);
      if (!make) {
        throw new Error(`「${name}」标了 helper: true，但没有登记怎么测。请在 tests/server/helperRedaction.test.ts 的 CASES 里加一行：\n  "${name}": (w) => [{ path: "…", body: {…} }],\n成功的和会报错的（写上 status）都登记，测试会用帮手身份请求并检查响应里有没有成本和利润。`);
      }
      for (const req of await make(w)) {
        const label = `${name} ${req.path} ${JSON.stringify(req.body ?? "")}`;
        const got = await asHelper(r.method, req.path, req.body);
        expect(got.status, `${label} 返回 ${got.text.slice(0, 200)}；地址要带参数才能用的话，请在 CASES 里登记`).toBe(req.status ?? 200);
        if (String(got.headers["content-type"]).startsWith("image/")) continue; // 图片内容看不出金额，种类在下面单独测
        expect(got.text, `${label} 露出了外部待办`).not.toContain(EXTERNAL);
        const leaks = findLeaks(got.json ?? got.text, await secretAmounts(w));
        expect(leaks, `${label} 露出了成本或利润`).toEqual([]);
      }
    }, 60_000);
  }

  it("查漏的方法本身管用：同样的请求换成老板身份就能查出来", async () => {
    const secrets = await secretAmounts(w);
    for (const path of ["/api/stock?status=all", `/api/stock/units/${w.shared}`, "/api/sales", "/api/board/today"]) {
      expect(findLeaks((await call(db, "GET", path)).json, secrets).length, path).toBeGreaterThan(0);
    }
    expect(findLeaks({ note: "进价 ¥48,261.93 元" }, secrets)).toEqual(["note"]);
    expect(findLeaks({ a: [{ b: 4826193 }] }, secrets)).toEqual(["a[0].b"]);
    expect(findLeaks({ price: "9000.00", id: w.plain }, secrets)).toEqual([]);
  });

  it("商品图能看，订单截图和单据不给", async () => {
    expect((await asHelper("GET", `/api/stock/thumb/${w.productImage}`)).headers["content-type"]).toBe("image/png");
    const shot = await asHelper("GET", `/api/stock/thumb/${w.orderShot}`);
    expect([shot.status, shot.headers["content-type"]]).toEqual([404, "application/json; charset=utf-8"]);
  });
});

describe("按字段名删不掉的几处", () => {
  const COST_MOVE = "成本变动";
  const boss = <T>(path: string) => w.staff<T>("GET", path);
  const ids = (p: StockPage) => p.units.map((u) => u.id);

  it("前提：成本真的变过、小结里有金额、按成本排和默认排不一样、有没填成本的件", async () => {
    const d = await boss<StockUnitDetail>(`/api/stock/units/${w.soldChanged}`);
    expect(d.moves.find((m) => m.reason === COST_MOVE)).toMatchObject({ from: "36127.41", to: "36927.88" });
    expect((await boss<BoardToday>("/api/board/today")).summary?.content).toContain(NOTE_AMOUNTS[2]);
    const all = await boss<StockPage>("/api/stock?size=200");
    const byCost = await boss<StockPage>("/api/stock?size=200&sort=cost");
    expect(ids(byCost)).not.toEqual(ids(all));
    expect((await boss<StockPage>("/api/stock?uncosted=1")).total).toBeLessThan(all.total);
  });

  it("GET /api/stock/units/:id 的 moves：「成本变动」那条的 from / to 就是改前改后的成本", async () => {
    const d = (await asHelper("GET", `/api/stock/units/${w.soldChanged}`)).json as StockUnitDetail;
    expect(d.moves.length).toBeGreaterThan(0);
    expect(d.moves.filter((m) => m.reason === COST_MOVE)).toEqual([]);
  });

  it("GET /api/board/today 的 summary.content：AI 小结正文写着占用资金和利润", async () => {
    const got = await asHelper("GET", "/api/board/today");
    expect(got.status).toBe(200);
    expect((got.json as BoardToday).summary ?? null).toBeNull();
  });

  it("GET /api/stock?sort=cost：按成本排好的顺序能看出哪件贵", async () => {
    const plain = (await asHelper("GET", "/api/stock?size=200")).json as StockPage;
    const sorted = await asHelper("GET", "/api/stock?size=200&sort=cost");
    if (sorted.status === 200) expect(ids(sorted.json as StockPage)).toEqual(ids(plain));
  });

  it("GET /api/stock?uncosted=1：能筛出哪几件没填成本", async () => {
    const plain = (await asHelper("GET", "/api/stock?size=200")).json as StockPage;
    const only = await asHelper("GET", "/api/stock?size=200&uncosted=1");
    if (only.status === 200) expect((only.json as StockPage).total).toBe(plain.total);
  });

  it("GET /api/stock/units/:id 的 moves：老板手动出库时写的备注原样给了帮手", async () => {
    const id = await w.unit("5111.22");
    await w.staff("POST", "/api/stock/write-off", { unitIds: [id], reason: "自用", note: "进价 5111.22" });
    const d = (await asHelper("GET", `/api/stock/units/${id}`)).json as StockUnitDetail;
    expect(JSON.stringify(d.moves)).not.toContain("5111.22");
  });
});

describe("出口和缓存按角色分开", () => {
  const payload = () => ({ ok: true, units: [{ name: "DEMO", listPrice: "88", paid: { amount: "50" }, cost: { total: "50" }, profit: "30" }], capital: { total: "50" }, months: [1] });
  const stripped = { ok: true, units: [{ name: "DEMO", listPrice: "88" }] };
  const member = { kind: "member", id: ID, name: "DEMO 成员", role: "member" } as const satisfies Identity;

  it("接口忘了调 projectForRole，出口也会删；已经拼好的 JSON 一样删", async () => {
    const routes: Route[] = [
      { method: "GET", pattern: "/a", helper: true, handle: async ({ res }) => send(res, 200, payload()) },
      { method: "GET", pattern: "/b", helper: true, handle: async ({ res }) => sendJsonText(res, 200, JSON.stringify(payload())) },
      { method: "GET", pattern: "/c", helper: true, handle: async ({ res }) => sendPrepared(res, 200, await cachedRead(db, "exit-c", async () => payload())) },
      { method: "GET", pattern: "/d", helper: true, handle: async ({ res }) => sendPrepared(res, 200, await cachedRead(db, "exit-d", async () => new RawJson(JSON.stringify(payload())))) },
    ];
    for (const path of ["/a", "/b", "/c", "/d"]) {
      // 老板先读：缓存里已经有带成本的那份，也不能给帮手
      expect([path, (await run(routes, ADMIN_IDENTITY, "GET", path)).json]).toEqual([path, payload()]);
      expect([path, (await run(routes, helper, "GET", path)).json]).toEqual([path, stripped]);
      expect([path, (await run(routes, member, "GET", path)).json]).toEqual([path, payload()]);
    }
  });

  it("管理员和成员共用一份，帮手单独一份；反过来帮手先读也不串", async () => {
    let builds = 0;
    const read = (who: Identity) => runAs(who, () => cachedRead(db, "aud", async () => ({ ...payload(), n: ++builds }))).then((p) => JSON.parse(p.json));
    expect(await read(helper)).toEqual({ ...stripped, n: 1 });
    expect(await read(ADMIN_IDENTITY)).toEqual({ ...payload(), n: 2 });
    expect(await read(member)).toEqual({ ...payload(), n: 2 });
    expect(await read(helper)).toEqual({ ...stripped, n: 1 });
    expect(builds).toBe(2);
  });

  it("帮手翻很多页，不会把看板预热好的那份挤掉", async () => {
    let builds = 0;
    const board = () => cachedRead(db, "warm", async () => ++builds);
    await board();
    await runAs(helper, async () => {
      for (let i = 0; i < 20; i++) await cachedRead(db, `h${i}`, async () => i);
    });
    await board();
    expect(builds).toBe(1);
  });
});

it("数据表里的帮手账号没被当成普通成员", async () => {
  const [row] = await db.select().from(boardMembers).where(eq(boardMembers.role, "helper"));
  expect(row).toMatchObject({ disabled: true, helperActive: true });
});
