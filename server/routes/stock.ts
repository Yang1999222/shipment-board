/**
 * v3 进销存（M14）。返回的都过 projectForRole：帮手看不到成本和利润。
 *
 *   GET  /api/stock?status&q&todo&site&brand&category&channel&route&uncosted&hideOld&sort&page&size
 *   GET  /api/stock/units/:id            成本组成、状态记录、卖出记录
 *   POST /api/stock/units/:id/costs      {kind, amount, currency, paidDay?, note?} 只算在这一件上的费用（改 / 删走 /api/costs/:id）
 *   GET  /api/stock/refunds/:orderId      这一单记过的商家退款 refunds，退款信里写着、还没记的 mails；POST 记一笔 {amount, currency, paidDay?, note?, unitIds, back, mailIds?}
 *   POST /api/stock/refunds/:orderId/remove   删一笔 {ids, out?}（out = 撤销时一起放回库存的件）；/restore 放回 {ids}；都是要么全做要么不动
 *   GET  /api/stock/order-costs          每单的成本（清单用）
 *   GET  /api/stock/thumb/:id            商品图缩略图（只给商品图，单据截图不给）
 *   GET  /api/board/today                首页三个数 + 今天要处理
 *   POST /api/stock/list                 {unitIds, price?, channelIds?} 上架 / 改价
 *   POST /api/stock/unlist | /check | /write-off | /restore
 *   POST /api/stock/receive              {packageIds} 这些包裹全部到手（走原来的「已签收」）
 *   POST /api/stock/order-cost           {items: [{orderId, amount, currency}]} 补填没登记的金额
 *   GET  /api/stock/unpriced             没登记金额的订单（补价格窗口用；帮手没有）
 *   GET  /api/stock/mail-check           件数、商品、金额和邮件对不上的订单
 *   POST /api/stock/mail-check           {apply?: orderIds, keep?: orderIds} 按邮件改 / 不用改
 *   GET|PUT /api/stock/settings          {realizeDays, unsoldDays}
 *   GET  /api/sales?status&q&channel&month&page&size
 *   GET  /api/sales/summary?year
 *   GET  /api/sales/:id
 *   POST /api/sales                      SellBody
 *   POST /api/sales/batch                BatchSellBody 一次记一批，每件各一笔；有一行不行就全不记，返回 row / unitId / reason
 *   PATCH /api/sales/:id                 PatchSaleBody
 *   POST /api/sales/:id/ship | /cancel | /return | /realize
 */
import { and, eq } from "drizzle-orm";
import type { BatchSellBody, PatchSaleBody, ReturnBody, SellBody, StockQuery } from "../../shared/contracts/stock.ts";
import type { SaleStatus } from "../../shared/domain/costing.ts";
import { TODO_LABEL, type TodoKind } from "../../shared/domain/stock.ts";
import { mediaImages, stockSettings } from "../db/schema.ts";
import type { AppDb } from "../db/client.ts";
import { readBody, send } from "../http/respond.ts";
import type { Route, RouteContext } from "../http/router.ts";
import { currentActor } from "../identity.ts";
import { readImageBytes } from "../services/mediaImages.ts";
import type { Done, StockFail } from "../services/actionResult.ts";
import { backfillOrderRates } from "../services/bill.ts";
import { addCost } from "../services/costs.ts";
import { refundHintsOf } from "../services/refundMails.ts";
import { addRefund, orderRefunds, removeRefund, restoreRefund } from "../services/refunds.ts";
import { completePackage } from "../services/orders.ts";
import { cancelSale, createSale, createSales, patchSale, realizeSale, returnSale, shipSale, type SaleFail, type SaleOk } from "../services/sales/sales.ts";
import { listUnits, markCheck, restoreUnits, unlistUnits, writeOffUnits } from "../services/stock/actions.ts";
import { COST_MOVE, ensureStock } from "../services/stock/reconcile.ts";
import { fillOrderCosts, unpricedOrders } from "../services/orders/fillAmounts.ts";
import { fillOrderDaysByNo } from "../services/orders/fillDays.ts";
import { applyMailFixes, keepAsIs, mailFixes } from "../services/orders/mailCheck.ts";
import { projectForRole, seesMoney, todayForRole } from "../services/stock/redact.ts";
import { boardToday, loadStock, orderCostsOf, querySales, queryStock, saleViewOf, salesSummary, stockUnitDetail } from "../services/stock/view.ts";
import { isUuid } from "../services/trash.ts";

type Body = Record<string, unknown>;
const bodyOf = async (ctx: RouteContext) => ((await readBody(ctx.req)) || {}) as Body;
const reply = (ctx: RouteContext, r: { ok: boolean; status?: number }) => send(ctx.res, r.ok ? 200 : (r.status ?? 400), projectForRole(r));

function stockQuery(p: URLSearchParams): StockQuery {
  const s = (k: string) => p.get(k) || undefined;
  const todo = s("todo");
  const money = seesMoney(); // 帮手按成本排序、筛「没填成本」，能推出成本高低
  const sort = s("sort") as StockQuery["sort"];
  return {
    q: s("q")?.slice(0, 200), status: s("status") as StockQuery["status"], todo: todo && Object.hasOwn(TODO_LABEL, todo) ? (todo as TodoKind) : undefined,
    order: s("order"), site: s("site"), brand: s("brand"), category: s("category"), channel: s("channel"), route: s("route") as StockQuery["route"],
    uncosted: money && p.get("uncosted") === "1", hideOld: p.get("hideOld") === "1", sort: !money && sort === "cost" ? undefined : sort, page: Number(p.get("page")) || 1, size: Number(p.get("size")) || 50,
  };
}

/** 库存动作：对账 → 做 → 返回。 */
const action = (pattern: string, run: (db: AppDb, body: Body) => Promise<{ ok: boolean; status?: number }>, helper?: true): Route => ({
  method: "POST",
  pattern,
  helper,
  handle: async (ctx) => {
    const body = await bodyOf(ctx);
    await ensureStock(ctx.db);
    reply(ctx, await run(ctx.db, body));
  },
});

/** 刚有了金额或下单日期的单，在后台取它们下单那天的汇率；不等它，也不影响这次的结果。 */
function withRates(db: AppDb, r: Done | StockFail) {
  if (r.ok && r.changed) void backfillOrderRates(db);
  return r;
}

/** 卖出动作：做完把这一笔最新的样子带回去。 */
async function saleReply(ctx: RouteContext, r: SaleOk | SaleFail) {
  if (!r.ok) return reply(ctx, r);
  const data = await loadStock(ctx.db);
  const row = data.sales.find((s) => s.id === r.id);
  reply(ctx, { ok: true, sale: row ? saleViewOf(data, row) : null } as { ok: boolean });
}
const saleAction = (verb: string, run: (db: AppDb, id: string, body: Body) => Promise<SaleOk | SaleFail>, helper?: true): Route => ({
  method: "POST",
  pattern: new RegExp(`^/api/sales/([0-9a-f-]{36})/${verb}$`),
  helper,
  handle: async (ctx) => {
    const body = await bodyOf(ctx);
    await ensureStock(ctx.db);
    await saleReply(ctx, await run(ctx.db, ctx.match[1]!, body));
  },
});

const refundAction = (verb: string, run: (db: AppDb, orderId: string, body: Body) => Promise<{ ok: boolean; status?: number }>): Route => ({
  method: "POST",
  pattern: new RegExp(`^/api/stock/refunds/([^/]+)/${verb}$`),
  handle: async (ctx) => {
    if (!isUuid(ctx.match[1])) return send(ctx.res, 404, { ok: false, message: "订单不存在" });
    reply(ctx, await run(ctx.db, ctx.match[1], await bodyOf(ctx)));
  },
});

const dayCount = (v: unknown) => (Number.isInteger(v) && (v as number) >= 1 && (v as number) <= 365 ? (v as number) : null);

export const stockRoutes: Route[] = [
  { method: "GET", pattern: "/api/stock", helper: true, handle: async (ctx) => reply(ctx, queryStock(await loadStock(ctx.db), stockQuery(ctx.url.searchParams))) },
  { method: "GET", pattern: "/api/board/today", helper: true, handle: async (ctx) => {
    reply(ctx, todayForRole(await boardToday(ctx.db)));
  } },
  {
    method: "GET",
    pattern: /^\/api\/stock\/units\/([^/]+)$/,
    helper: true,
    handle: async (ctx) => {
      const d = isUuid(ctx.match[1]) ? await stockUnitDetail(ctx.db, ctx.match[1]) : null;
      // 「成本变动」的前后值就是成本；出库备注是管理员写的，可能带进价
      const shown = d && !seesMoney() ? { ...d, moves: d.moves.filter((m) => m.reason !== COST_MOVE).map((m) => ({ ...m, note: null })) } : d;
      reply(ctx, shown ?? ({ ok: false, status: 404, message: "这件货不在库存里了" } as { ok: boolean; status: number }));
    },
  },
  {
    method: "GET",
    pattern: /^\/api\/stock\/thumb\/([^/]+)$/,
    helper: true,
    handle: async ({ res, db, match }) => {
      const id = match[1]!;
      const [hit] = isUuid(id) ? await db.select({ id: mediaImages.id }).from(mediaImages).where(and(eq(mediaImages.id, id), eq(mediaImages.kind, "product"))) : [];
      const img = hit ? await readImageBytes(db, id, "thumb") : null;
      if (!img) return send(res, 404, { ok: false, message: "图片不存在" });
      res.statusCode = 200;
      res.setHeader("Content-Type", img.mimeType);
      res.setHeader("Content-Length", String(img.bytes.length));
      res.setHeader("X-Content-Type-Options", "nosniff");
      res.setHeader("Cache-Control", "private, max-age=31536000, immutable");
      res.setHeader("Content-Security-Policy", "default-src 'none'; sandbox");
      res.end(img.bytes);
    },
  },
  {
    method: "POST",
    pattern: /^\/api\/stock\/units\/([^/]+)\/costs$/,
    handle: async (ctx) => {
      if (!isUuid(ctx.match[1])) return send(ctx.res, 404, { ok: false, message: "这件货不在库存里了" });
      reply(ctx, await addCost(ctx.db, "unit", ctx.match[1], await bodyOf(ctx)));
    },
  },
  {
    method: "GET",
    pattern: /^\/api\/stock\/refunds\/([^/]+)$/,
    handle: async (ctx) => {
      if (!isUuid(ctx.match[1])) return send(ctx.res, 404, { ok: false, message: "订单不存在" });
      // 刚录的单还没有件，先建好，信里的钱才有地方对
      await ensureStock(ctx.db);
      reply(ctx, { ok: true, refunds: await orderRefunds(ctx.db, ctx.match[1]), mails: await refundHintsOf(ctx.db, ctx.match[1]) } as { ok: boolean });
    },
  },
  {
    method: "POST",
    pattern: /^\/api\/stock\/refunds\/([^/]+)$/,
    handle: async (ctx) => {
      if (!isUuid(ctx.match[1])) return send(ctx.res, 404, { ok: false, message: "订单不存在" });
      reply(ctx, await addRefund(ctx.db, ctx.match[1], await bodyOf(ctx)));
    },
  },
  refundAction("remove", removeRefund),
  refundAction("restore", restoreRefund),
  action("/api/stock/list", (db, b) => listUnits(db, b as never), true),
  action("/api/stock/unlist", (db, b) => unlistUnits(db, b.unitIds), true),
  action("/api/stock/check", (db, b) => markCheck(db, b.unitIds, b.state), true),
  action("/api/stock/write-off", (db, b) => writeOffUnits(db, b.unitIds, b.reason, b.note)),
  action("/api/stock/restore", (db, b) => restoreUnits(db, b.unitIds)),
  action("/api/stock/order-cost", (db, b) => fillOrderCosts(db, b.items).then((r) => withRates(db, r))),
  action("/api/stock/order-days", (db, b) => fillOrderDaysByNo(db, b.items).then((r) => withRates(db, r))),
  action(
    "/api/stock/receive",
    async (db, b) => {
      const ids = [...new Set(Array.isArray(b.packageIds) ? b.packageIds : [])];
      if (!ids.length || ids.length > 200 || !ids.every(isUuid)) return { ok: false, status: 400, message: "没有选包裹，或一次超过 200 个" };
      let changed = 0;
      for (const id of ids) {
        const r = await completePackage(db, id, { actor: currentActor() });
        if (!r.ok) return { ok: false, status: 409, message: `${changed ? `前 ${changed} 个已经记好；` : ""}${(r as { message?: string }).message ?? "有个包裹没记成到手"}` };
        changed++;
      }
      return { ok: true, changed } as { ok: boolean };
    },
    true,
  ),
  { method: "GET", pattern: "/api/stock/order-costs", handle: async (ctx) => reply(ctx, { ok: true, orders: orderCostsOf(await loadStock(ctx.db)) } as { ok: boolean }) },
  { method: "GET", pattern: "/api/stock/unpriced", handle: async (ctx) => reply(ctx, await unpricedOrders(ctx.db, await loadStock(ctx.db))) },
  { method: "GET", pattern: "/api/stock/mail-check", handle: async (ctx) => reply(ctx, { ok: true, fixes: await mailFixes(ctx.db) } as { ok: boolean }) },
  {
    method: "POST",
    pattern: "/api/stock/mail-check",
    handle: async (ctx) => {
      const b = await bodyOf(ctx);
      const r = b.keep ? await keepAsIs(ctx.db, b.keep) : withRates(ctx.db, await applyMailFixes(ctx.db, b.apply));
      if (r.ok) await ensureStock(ctx.db);
      reply(ctx, r);
    },
  },
  {
    method: "GET",
    pattern: "/api/stock/settings",
    handle: async ({ res, db }) => {
      const [s] = await db.select().from(stockSettings);
      send(res, 200, { ok: true, realizeDays: s?.realizeDays ?? 10, unsoldDays: s?.unsoldDays ?? 30 });
    },
  },
  {
    method: "PUT",
    pattern: "/api/stock/settings",
    role: "admin",
    handle: async (ctx) => {
      const b = await bodyOf(ctx);
      const realizeDays = dayCount(b.realizeDays);
      const unsoldDays = dayCount(b.unsoldDays);
      if (!realizeDays || !unsoldDays) return send(ctx.res, 400, { ok: false, message: "天数要是 1 到 365 的整数" });
      await ctx.db.update(stockSettings).set({ realizeDays, unsoldDays, updatedAt: new Date() }).where(eq(stockSettings.id, 1));
      send(ctx.res, 200, { ok: true, realizeDays, unsoldDays });
    },
  },
  {
    method: "GET",
    pattern: "/api/sales",
    helper: true,
    handle: async (ctx) => {
      const p = ctx.url.searchParams;
      reply(ctx, querySales(await loadStock(ctx.db), { q: p.get("q") ?? undefined, status: (p.get("status") as SaleStatus) || undefined, channel: p.get("channel") || undefined, month: p.get("month") || undefined, page: Number(p.get("page")) || 1, size: Number(p.get("size")) || 50 }));
    },
  },
  { method: "GET", pattern: "/api/sales/summary", handle: async (ctx) => reply(ctx, salesSummary(await loadStock(ctx.db), Number(ctx.url.searchParams.get("year")) || undefined)) },
  {
    method: "POST",
    pattern: "/api/sales",
    helper: true,
    handle: async (ctx) => {
      const body = await bodyOf(ctx);
      await ensureStock(ctx.db);
      await saleReply(ctx, await createSale(ctx.db, body as unknown as SellBody));
    },
  },
  {
    method: "POST",
    pattern: "/api/sales/batch",
    helper: true,
    handle: async (ctx) => {
      const body = (await bodyOf(ctx)) as unknown as BatchSellBody;
      // 「交易成功」帮手单笔点不了，成批也一样
      if (body.state === "done" && !seesMoney()) return send(ctx.res, 403, { ok: false, message: "帮手账号不能记「交易成功」，请选「已经发货」" });
      await ensureStock(ctx.db);
      const r = await createSales(ctx.db, body);
      if (!r.ok) return reply(ctx, r);
      const data = await loadStock(ctx.db);
      const made = new Set(r.ids);
      reply(ctx, { ok: true, sales: data.sales.filter((s) => made.has(s.id)).map((s) => saleViewOf(data, s)) } as { ok: boolean });
    },
  },
  {
    method: "GET",
    pattern: /^\/api\/sales\/([0-9a-f-]{36})$/,
    helper: true,
    handle: async (ctx) => {
      const data = await loadStock(ctx.db);
      const row = data.sales.find((s) => s.id === ctx.match[1]);
      reply(ctx, row ? ({ ok: true, sale: saleViewOf(data, row) } as { ok: boolean }) : ({ ok: false, status: 404, message: "这笔卖出不存在了" } as { ok: boolean }));
    },
  },
  {
    method: "PATCH",
    pattern: /^\/api\/sales\/([0-9a-f-]{36})$/,
    helper: true,
    handle: async (ctx) => {
      const body = await bodyOf(ctx);
      if (!Number.isInteger(body.rowVersion)) return send(ctx.res, 400, { ok: false, message: "缺少版本号，刷新后再改。" });
      await saleReply(ctx, await patchSale(ctx.db, ctx.match[1]!, body as unknown as PatchSaleBody));
    },
  },
  saleAction("ship", (db, id, b) => shipSale(db, id, b), true),
  saleAction("cancel", (db, id) => cancelSale(db, id), true),
  saleAction("return", (db, id, b) => returnSale(db, id, b as ReturnBody), true),
  saleAction("realize", (db, id) => realizeSale(db, id)),
];
