/** v3 库存动作（M14）：上架、下架、验货、手动出库、补填成本。调之前先 ensureStock(db)。 */
import { and, eq, inArray, like } from "drizzle-orm";
import type { ListUnitsBody, ListUnitsResult } from "../../../shared/contracts/stock.ts";
import { centsText, toCents } from "../../../shared/domain/costing.ts";
import { nameKey, skuCode, skuPrefix, WRITE_OFF_REASONS } from "../../../shared/domain/stock.ts";
import type { AppDb } from "../../db/client.ts";
import { auditLogs, listings, orderItems, orders, salesChannels, stockMoves, stockUnits } from "../../db/schema.ts";
import { currentActor } from "../../identity.ts";
import { normalizeCurrency, shanghaiDay } from "../fxRates.ts";

export type StockFail = { ok: false; status: number; message: string };
export const fail = (status: number, message: string): StockFail => ({ ok: false, status, message });
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const BATCH_MAX = 500;

type Picked = { id: string; saleState: string; surplus: boolean; name: string; platform: string; listingId: string | null };

async function pick(tx: AppDb, raw: unknown): Promise<Picked[] | StockFail> {
  const ids = [...new Set(Array.isArray(raw) ? raw : [])] as string[];
  if (!ids.length || ids.some((id) => typeof id !== "string" || !UUID.test(id))) return fail(400, "先选要处理的件");
  if (ids.length > BATCH_MAX) return fail(400, `一次最多 ${BATCH_MAX} 件`);
  const rows = await tx
    .select({ id: stockUnits.id, saleState: stockUnits.saleState, surplus: stockUnits.surplus, name: orderItems.name, platform: orders.platform, listingId: stockUnits.listingId })
    .from(stockUnits)
    .innerJoin(orderItems, eq(orderItems.id, stockUnits.orderItemId))
    .innerJoin(orders, eq(orders.id, orderItems.orderId))
    .where(inArray(stockUnits.id, ids));
  return rows.length === ids.length ? rows : fail(404, "有件已经不在库存里了，刷新后再选。");
}

async function log(tx: AppDb, units: Picked[], to: string, reason: string, note: string | null, now: Date) {
  if (!units.length) return;
  const actor = currentActor();
  await tx.insert(stockMoves).values(units.map((u) => ({ stockUnitId: u.id, from: u.saleState, to, reason, note, actor, at: now })));
  await tx.insert(auditLogs).values({ actor, action: "stock.move", objectType: "stock", objectId: null, summary: `${reason} ${units.length} 件`, diff: { unitIds: units.map((u) => u.id), to, note } });
}

const blocked = (u: Picked, verb: string): StockFail | null =>
  u.saleState === "sold" ? fail(409, `「${u.name.slice(0, 30)}」已经卖出了，不能${verb}。`)
  : u.saleState === "written_off" ? fail(409, `「${u.name.slice(0, 30)}」已经出库了，先撤销出库。`)
  : null;

/** 上架：同款（名字一样）共用一个商家编码；已经有编码的沿用。已上架的再点就是改价、改渠道。 */
export async function listUnits(db: AppDb, body: ListUnitsBody, now = new Date()): Promise<ListUnitsResult | StockFail> {
  return db.transaction(async (t) => {
    const tx = t as unknown as AppDb;
    const units = await pick(tx, body.unitIds);
    if (!Array.isArray(units)) return units;
    for (const u of units) {
      const no = blocked(u, "上架") ?? (u.surplus ? fail(409, `「${u.name.slice(0, 30)}」的订单已取消或数量改少了，先核对订单。`) : null);
      if (no) return no;
    }
    let price: string | null | undefined;
    if (body.price !== undefined) {
      const s = String(body.price ?? "").replace(/[,，\s¥￥]/g, "");
      if (s && !/^\d{1,9}(\.\d{1,2})?$/.test(s)) return fail(400, "挂牌价要是数字，最多 2 位小数");
      price = s ? centsText(toCents(s)) : null;
    }
    const channelIds = [...new Set(body.channelIds ?? [])];
    if (channelIds.length) {
      if (channelIds.some((id) => !UUID.test(String(id)))) return fail(400, "渠道不对");
      const found = await tx.select({ id: salesChannels.id }).from(salesChannels).where(inArray(salesChannels.id, channelIds));
      if (found.length !== channelIds.length) return fail(400, "有渠道已经删掉了，刷新后再选。");
    }
    const groups = new Map<string, Picked[]>();
    for (const u of units) {
      const key = `${skuPrefix(u.platform)}|${nameKey(u.name)}`;
      groups.set(key, [...(groups.get(key) ?? []), u]);
    }
    const out: ListUnitsResult["listings"] = [];
    for (const [key, list] of groups) {
      const prefix = key.slice(0, key.indexOf("|"));
      const titleKey = nameKey(list[0]!.name);
      const same = await tx.select().from(listings).where(and(eq(listings.titleKey, titleKey), like(listings.skuCode, `${prefix}%`)));
      let row = same.find((l) => list.some((u) => u.listingId === l.id)) ?? same.sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())[0];
      if (row) {
        await tx.update(listings).set({ ...(price !== undefined ? { listPrice: price } : {}), ...(body.channelIds ? { channelIds } : {}), updatedAt: now }).where(eq(listings.id, row.id));
      } else {
        const day = shanghaiDay(now);
        const head = skuCode(prefix, day, 0).slice(0, -3);
        const used = await tx.select({ code: listings.skuCode }).from(listings).where(like(listings.skuCode, `${head}%`));
        const next = used.reduce((m, r) => Math.max(m, Number(r.code.slice(head.length)) || 0), 0) + 1;
        [row] = await tx.insert(listings).values({ skuCode: skuCode(prefix, day, next), title: list[0]!.name, titleKey, listPrice: price ?? null, channelIds, listedAt: now }).returning();
      }
      const fresh = list.filter((u) => u.saleState !== "listed");
      await tx.update(stockUnits).set({ listingId: row!.id, saleState: "listed", updatedAt: now }).where(inArray(stockUnits.id, list.map((u) => u.id)));
      if (fresh.length) await tx.update(stockUnits).set({ listedAt: now }).where(inArray(stockUnits.id, fresh.map((u) => u.id)));
      await log(tx, fresh, "listed", "上架", row!.skuCode, now);
      out.push({ id: row!.id, sku: row!.skuCode, title: row!.title, units: list.length });
    }
    return { ok: true as const, listings: out };
  });
}

export type Done = { ok: true; changed: number };

/** 这几个动作都是「选件 → 能改的改 → 记一笔」。 */
async function change(
  db: AppDb,
  unitIds: unknown,
  now: Date,
  run: (u: Picked) => boolean | StockFail,
  patch: Partial<typeof stockUnits.$inferInsert>,
  to: string,
  reason: string,
  note: string | null = null,
): Promise<Done | StockFail> {
  return db.transaction(async (t) => {
    const tx = t as unknown as AppDb;
    const units = await pick(tx, unitIds);
    if (!Array.isArray(units)) return units;
    const hit: Picked[] = [];
    for (const u of units) {
      const r = run(u);
      if (typeof r === "object") return r;
      if (r) hit.push(u);
    }
    if (hit.length) await tx.update(stockUnits).set({ ...patch, updatedAt: now }).where(inArray(stockUnits.id, hit.map((u) => u.id)));
    await log(tx, hit, to, reason, note, now);
    return { ok: true as const, changed: hit.length };
  });
}

export const unlistUnits = (db: AppDb, ids: unknown, now = new Date()) =>
  change(db, ids, now, (u) => blocked(u, "下架") ?? u.saleState === "listed", { saleState: "unlisted", listedAt: null }, "unlisted", "下架");

export function writeOffUnits(db: AppDb, ids: unknown, reason: unknown, note: unknown, now = new Date()): Promise<Done | StockFail> {
  if (!(WRITE_OFF_REASONS as readonly unknown[]).includes(reason)) return Promise.resolve(fail(400, "请选择出库原因"));
  const text = String(note ?? "").trim().slice(0, 200);
  return change(db, ids, now, (u) => (u.saleState === "sold" ? blocked(u, "出库")! : u.saleState !== "written_off"), { saleState: "written_off", listedAt: null }, "written_off", `出库：${String(reason)}`, text || null);
}

export const restoreUnits = (db: AppDb, ids: unknown, now = new Date()) =>
  change(db, ids, now, (u) => u.saleState === "written_off", { saleState: "unlisted" }, "unlisted", "撤销出库");

/** need = 标「需验货」；done = 验好了。 */
export const markCheck = (db: AppDb, ids: unknown, state: unknown, now = new Date()): Promise<Done | StockFail> =>
  state === "need" ? change(db, ids, now, () => true, { needsCheck: true, checkedAt: null }, "check", "标记需验货")
  : state === "done" ? change(db, ids, now, () => true, { needsCheck: false, checkedAt: now }, "checked", "验货完成")
  : Promise.resolve(fail(400, "不认识这个操作"));

/** 补填没登记金额的订单：写订单实付（按商品行摊到件）。只补空的，不覆盖已有的。 */
export async function fillOrderCosts(db: AppDb, raw: unknown, now = new Date()): Promise<Done | StockFail> {
  const items = Array.isArray(raw) ? raw : [];
  if (!items.length || items.length > BATCH_MAX) return fail(400, "没有要补填的订单");
  const clean: { id: string; amount: string; currency: string }[] = [];
  for (const it of items as Record<string, unknown>[]) {
    const amount = String(it?.amount ?? "").replace(/[,，\s]/g, "");
    const currency = normalizeCurrency(String(it?.currency ?? ""));
    if (!UUID.test(String(it?.orderId)) || !currency || !/^\d{1,12}(\.\d{1,4})?$/.test(amount) || Number(amount) <= 0) return fail(400, "金额要大于 0，并选好币种");
    clean.push({ id: String(it.orderId), amount, currency });
  }
  return db.transaction(async (tx) => {
    let changed = 0;
    for (const c of clean) {
      const [o] = await tx.select({ amount: orders.amount, v: orders.rowVersion }).from(orders).where(eq(orders.id, c.id));
      if (!o || (o.amount != null && Number(o.amount) > 0)) continue;
      await tx.update(orders).set({ amount: c.amount, currency: c.currency, rowVersion: o.v + 1, updatedAt: now }).where(eq(orders.id, c.id));
      await tx.insert(auditLogs).values({ actor: currentActor(), action: "order.fill_cost", objectType: "order", objectId: c.id, summary: `补填采购金额 ${c.amount} ${c.currency}`, diff: c });
      changed++;
    }
    return { ok: true as const, changed };
  });
}
