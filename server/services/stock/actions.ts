/** v3 库存动作（M14）：上架、下架、验货、手动出库。改订单的金额和件数在 services/orders/。调之前先 ensureStock(db)。 */
import { and, asc, eq, inArray, like } from "drizzle-orm";
import type { ListUnitsBody, ListUnitsResult } from "../../../shared/contracts/stock.ts";
import { centsText, toCents } from "../../../shared/domain/costing.ts";
import { nameKey, skuCode, skuPrefix, WRITE_OFF_REASONS } from "../../../shared/domain/stock.ts";
import type { AppDb } from "../../db/client.ts";
import { auditLogs, listings, orderItems, orders, salesChannels, stockMoves, stockUnits } from "../../db/schema.ts";
import { currentActor } from "../../identity.ts";
import { fail, type Done, type StockFail } from "../actionResult.ts";
import { shanghaiDay } from "../fxRates.ts";

export { fail, type Done, type StockFail };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const BATCH_MAX = 500;
const LISTED = "上架";
const RESTORED = "撤销出库";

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
      await log(tx, fresh, "listed", LISTED, row!.skuCode, now);
      out.push({ id: row!.id, sku: row!.skuCode, title: row!.title, units: list.length });
    }
    return { ok: true as const, listings: out };
  });
}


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
  change(db, ids, now, (u) => u.saleState === "written_off", { saleState: "unlisted" }, "unlisted", RESTORED);

/** 撤销退款时用：出库前上架着的回到「已上架」，上架日期照旧；别的和「撤销出库」一样。 */
export function restoreAsBefore(db: AppDb, ids: unknown, now = new Date()): Promise<Done | StockFail> {
  return db.transaction(async (t) => {
    const tx = t as unknown as AppDb;
    const units = await pick(tx, ids);
    if (!Array.isArray(units)) return units;
    const out = units.filter((u) => u.saleState === "written_off");
    if (!out.length) return { ok: true as const, changed: 0 };
    const moves = await tx.select().from(stockMoves).where(inArray(stockMoves.stockUnitId, out.map((u) => u.id))).orderBy(asc(stockMoves.at));
    const listed: Picked[] = [];
    for (const u of out) {
      const own = moves.filter((m) => m.stockUnitId === u.id);
      // 编码那条已经删了的，回不到上架
      if (!u.listingId || own.findLast((m) => m.to === "written_off")?.from !== "listed") continue;
      listed.push(u);
      const listedAt = own.findLast((m) => m.to === "listed" && m.reason === LISTED)?.at ?? now;
      await tx.update(stockUnits).set({ saleState: "listed", listedAt, updatedAt: now }).where(eq(stockUnits.id, u.id));
    }
    const rest = out.filter((u) => !listed.includes(u));
    if (rest.length) await tx.update(stockUnits).set({ saleState: "unlisted", updatedAt: now }).where(inArray(stockUnits.id, rest.map((u) => u.id)));
    await log(tx, listed, "listed", RESTORED, null, now);
    await log(tx, rest, "unlisted", RESTORED, null, now);
    return { ok: true as const, changed: out.length };
  });
}

/** need = 标「需验货」；done = 验好了。 */
export const markCheck = (db: AppDb, ids: unknown, state: unknown, now = new Date()): Promise<Done | StockFail> =>
  state === "need" ? change(db, ids, now, () => true, { needsCheck: true, checkedAt: null }, "check", "标记需验货")
  : state === "done" ? change(db, ids, now, () => true, { needsCheck: false, checkedAt: now }, "checked", "验货完成")
  : Promise.resolve(fail(400, "不认识这个操作"));
