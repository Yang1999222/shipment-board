/**
 * v3 卖出（M14）：成交、发货、取消、退货退回、转已实现。只有这里写 sales / sale_lines 和件的「已卖出」。
 *
 * - 一笔可以含几件（组合卖出），整组一个利润。利润不存，读的时候用件的当前成本现算，成本后来变了跟着变。
 * - 同一件同时只能在一笔有效卖出里：先按状态抢件，数据库还有部分唯一索引兜底。
 * - 没发货才能取消（不计盈亏）；发了货的走退货退回（只亏退不回的手续费和运费）。
 * - 函数都可以传事务进来；调之前先 ensureStock(db)（不能在事务里调它）。
 */
import { and, eq, inArray } from "drizzle-orm";
import type { BatchSellBody, PatchSaleBody, ReturnBody, SellBody, SoldState } from "../../../shared/contracts/stock.ts";
import { readFee, readPrice } from "../../../shared/domain/batchSell.ts";
import { centsText, feeFromRate, toCents, type SaleStatus } from "../../../shared/domain/costing.ts";
import type { AppDb } from "../../db/client.ts";
import { auditLogs, orderItems, saleLines, sales, salesChannels, stockMoves, stockUnits } from "../../db/schema.ts";
import { currentActor } from "../../identity.ts";
import { shanghaiDay } from "../fxRates.ts";

export type SaleFail = { ok: false; status: number; message: string; /** 一次记一批时：第几行、哪一件、原因 */ row?: number; unitId?: string; reason?: string };
export type SaleOk = { ok: true; id: string };
type SaleRow = typeof sales.$inferSelect;

const fail = (status: number, message: string): SaleFail => ({ ok: false, status, message });
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const SELL_MAX_UNITS = 200;

class Stop extends Error {
  result: SaleFail;
  constructor(result: SaleFail) {
    super(result.message);
    this.result = result;
  }
}
const stop = (status: number, message: string): never => {
  throw new Stop(fail(status, message));
};

/** 整个动作在一个事务里；中途 stop() 就全部撤回并返回原因。 */
async function atomically<T>(db: AppDb, run: (tx: AppDb) => Promise<T>): Promise<T | SaleFail> {
  try {
    return await db.transaction(async (tx) => run(tx as unknown as AppDb));
  } catch (err) {
    if (err instanceof Stop) return err.result;
    if (/sale_lines_active_unit_uidx/.test(String((err as Error)?.message) + String((err as { cause?: Error })?.cause?.message))) return fail(409, "有件刚被另一笔卖出了，刷新后再选。");
    if (/sales_channel_external_uidx/.test(String((err as Error)?.message) + String((err as { cause?: Error })?.cause?.message))) return fail(409, "这个渠道已经有同样订单号的卖出了。");
    throw err;
  }
}

/** 金额文字 → 分；空的按 fallback，写错的停下说明。 */
function money(raw: unknown, label: string, fallback?: number): number {
  const s = String(raw ?? "").replace(/[,，\s¥￥]/g, "");
  if (!s) return fallback ?? (stop(400, `请填写${label}`) as never);
  if (!/^\d{1,9}(\.\d{1,2})?$/.test(s)) stop(400, `${label}要是不小于 0 的数字，最多 2 位小数`);
  return toCents(s)!;
}

/** 日期 → 那天中午（北京时间）；空的用现在。不能晚于今天。 */
function dayAt(raw: unknown, label: string, now: Date): Date {
  if (raw == null || raw === "") return now;
  const day = String(raw);
  const t = /^\d{4}-\d{2}-\d{2}$/.test(day) ? Date.parse(`${day}T12:00:00+08:00`) : Number.NaN;
  if (!Number.isFinite(t) || shanghaiDay(new Date(t)) !== day) stop(400, `${label}不对`);
  if (day > shanghaiDay(now)) stop(400, `${label}不能晚于今天`);
  return day === shanghaiDay(now) ? now : new Date(t);
}

const text = (v: unknown, max: number) => String(v ?? "").trim().slice(0, max) || null;

async function moveUnits(db: AppDb, ids: string[], from: string, to: string, reason: string, note: string | null, at: Date) {
  if (ids.length) await db.insert(stockMoves).values(ids.map((id) => ({ stockUnitId: id, from, to, reason, note, actor: currentActor(), at })));
}

async function audit(db: AppDb, action: string, id: string, summary: string, diff: Record<string, unknown>) {
  await db.insert(auditLogs).values({ actor: currentActor(), action, objectType: "sale", objectId: id, summary, diff });
}

export type CreateSaleOptions = {
  source?: "manual" | "import";
  importBatchId?: string;
  /** 导入时表格写了「交易成功」就直接 realized */
  status?: "expected" | "realized";
  soldAt?: Date;
  now?: Date;
};

export async function createSale(db: AppDb, body: SellBody, opts: CreateSaleOptions = {}): Promise<SaleOk | SaleFail> {
  const now = opts.now ?? new Date();
  return atomically(db, async (tx) => {
    const ids = [...new Set(Array.isArray(body.unitIds) ? body.unitIds : [])];
    if (!ids.length || ids.some((id) => typeof id !== "string" || !UUID.test(id))) stop(400, "先选要卖出的件");
    if (ids.length > SELL_MAX_UNITS) stop(400, `一笔最多 ${SELL_MAX_UNITS} 件`);
    const [channel] = UUID.test(String(body.channelId)) ? await tx.select().from(salesChannels).where(eq(salesChannels.id, body.channelId)) : [];
    if (!channel) return stop(400, "请选择渠道");
    const price = money(body.price, "成交价");
    const fee = money(body.platformFee, "手续费", feeFromRate(price, channel.defaultFeeRate));
    const shipped = body.shippedDay || (body.shippingFee != null && body.shippingFee !== "");
    const shippingFee = money(body.shippingFee, "运费", 0);
    const soldAt = opts.soldAt ?? dayAt(body.soldDay, "成交日期", now);
    const shippedAt = shipped ? dayAt(body.shippedDay, "发货日期", now) : null;
    const units = await tx
      .select({ id: stockUnits.id, saleState: stockUnits.saleState, surplus: stockUnits.surplus, name: orderItems.name })
      .from(stockUnits)
      .innerJoin(orderItems, eq(orderItems.id, stockUnits.orderItemId))
      .where(inArray(stockUnits.id, ids));
    if (units.length !== ids.length) stop(404, "有件已经不在库存里了，刷新后再选。");
    for (const u of units) {
      if (u.saleState === "sold") stop(409, `「${u.name.slice(0, 30)}」已经卖出了，刷新后再选。`);
      if (u.saleState === "written_off") stop(409, `「${u.name.slice(0, 30)}」已经出库了，先撤销出库。`);
      if (u.surplus) stop(409, `「${u.name.slice(0, 30)}」的订单已取消或数量改少了，先核对订单。`);
    }
    const [row] = await tx
      .insert(sales)
      .values({
        channelId: channel.id, soldAt, price: centsText(price)!, platformFee: centsText(fee)!, shippingFee: centsText(shippingFee)!, shippedAt,
        externalOrderNo: text(body.externalOrderNo, 80), status: opts.status ?? "expected", realizedAt: opts.status === "realized" ? now : null,
        source: opts.source ?? "manual", importBatchId: opts.importBatchId, note: text(body.note, 300), createdBy: currentActor(),
      })
      .returning();
    await tx.insert(saleLines).values(ids.map((id) => ({ saleId: row!.id, stockUnitId: id })));
    await tx.update(stockUnits).set({ saleState: "sold", soldAt, updatedAt: now }).where(inArray(stockUnits.id, ids));
    for (const state of ["listed", "unlisted"]) await moveUnits(tx, units.filter((u) => u.saleState === state).map((u) => u.id), state, "sold", "卖出", channel.name, now);
    await audit(tx, "sale.create", row!.id, `卖出 ${ids.length} 件：${channel.name} ${centsText(price)}`, { unitIds: ids, price: centsText(price), fee: centsText(fee) });
    return { ok: true as const, id: row!.id };
  });
}

const SOLD_STATES: readonly SoldState[] = ["unshipped", "shipped", "done"];

/**
 * 一次记一批：每件各是一笔，都走 createSale。一个事务，有一行不行就全部不写，并说清是哪一行。
 * 重复提交：第二次那些件已经卖出了，整批被挡，不会记两遍。
 */
export async function createSales(db: AppDb, body: BatchSellBody, now = new Date()): Promise<{ ok: true; ids: string[] } | SaleFail> {
  return atomically(db, async (tx) => {
    const rows = Array.isArray(body.rows) ? body.rows : [];
    if (!rows.length) stop(400, "还没有填卖价的件");
    if (rows.length > SELL_MAX_UNITS) stop(400, `一次最多记 ${SELL_MAX_UNITS} 件，分几次保存`);
    if (!SOLD_STATES.includes(body.state)) stop(400, "请选择卖到哪一步了");
    const [channel] = UUID.test(String(body.channelId)) ? await tx.select().from(salesChannels).where(eq(salesChannels.id, body.channelId)) : [];
    if (!channel) return stop(400, "请选择渠道");
    if (channel.disabled) stop(400, `渠道「${channel.name}」已经停用，先到设置里启用`);
    const soldAt = dayAt(body.soldDay, "成交日期", now);
    const shipped = body.state !== "unshipped";
    const seen = new Set<string>();
    const ids: string[] = [];
    let total = 0;
    for (const [i, raw] of rows.entries()) {
      const row = (raw ?? {}) as Partial<BatchSellBody["rows"][number]>;
      const unitId = String(row.unitId ?? "");
      const refuse = (status: number, reason: string): never => {
        throw new Stop({ ok: false, status, message: `第 ${i + 1} 行：${reason.replace(/。$/, "")}。这次一笔都没有记。`, row: i + 1, unitId, reason });
      };
      if (seen.has(unitId)) refuse(400, "这一件在前面已经填过了");
      seen.add(unitId);
      const price = readPrice(String(row.price ?? ""));
      const fee = readFee(String(row.platformFee ?? ""));
      const shipping = readFee(String(row.shippingFee ?? ""));
      if (price == null) return refuse(400, "成交价要是大于 0 的数字，最多 2 位小数");
      if (fee === undefined) return refuse(400, "手续费要是不小于 0 的数字，最多 2 位小数");
      if (shipping === undefined) return refuse(400, "运费要是不小于 0 的数字，最多 2 位小数");
      if (shipping && !shipped) refuse(400, "没发货的先不填运费，发货时再填");
      const r = await createSale(
        tx,
        {
          unitIds: [unitId], channelId: channel.id, price: centsText(price)!,
          ...(fee == null ? {} : { platformFee: centsText(fee)! }), ...(shipped ? { shippingFee: centsText(shipping ?? 0)!, shippedDay: shanghaiDay(soldAt) } : {}),
        },
        { soldAt, status: body.state === "done" ? "realized" : "expected", now },
      );
      if (!r.ok) return refuse(r.status, r.message);
      ids.push(r.id);
      total += price;
    }
    await tx.insert(auditLogs).values({
      actor: currentActor(), action: "sale.batch", objectType: "sale", objectId: ids[0]!,
      summary: `一次记 ${ids.length} 笔卖出：${channel.name}，共 ${centsText(total)}`, diff: { saleIds: ids, state: body.state, soldDay: shanghaiDay(soldAt) },
    });
    return { ok: true as const, ids };
  });
}

/** 取这一笔；版本对不上（别处刚改过）就停下。 */
async function lockSale(tx: AppDb, id: string, rowVersion?: number): Promise<SaleRow> {
  const [row] = UUID.test(id) ? await tx.select().from(sales).where(eq(sales.id, id)).for("update") : [];
  if (!row) return stop(404, "这笔卖出不存在了");
  if (rowVersion != null && row.rowVersion !== rowVersion) stop(409, "这笔卖出刚在别处改过，刷新后再改。");
  return row;
}
const linesOf = async (tx: AppDb, id: string) => (await tx.select({ id: saleLines.stockUnitId }).from(saleLines).where(and(eq(saleLines.saleId, id), eq(saleLines.active, true)))).map((r) => r.id);
const save = (tx: AppDb, row: SaleRow, patch: Partial<SaleRow>, now: Date) => tx.update(sales).set({ ...patch, rowVersion: row.rowVersion + 1, updatedAt: now }).where(eq(sales.id, row.id));

export async function patchSale(db: AppDb, id: string, body: PatchSaleBody, now = new Date()): Promise<SaleOk | SaleFail> {
  return atomically(db, async (tx) => {
    const row = await lockSale(tx, id, body.rowVersion);
    if (row.status === "cancelled") stop(409, "已取消的卖出不能改");
    const patch: Partial<SaleRow> = {};
    if (body.price !== undefined) patch.price = centsText(money(body.price, "成交价"))!;
    if (body.platformFee !== undefined) patch.platformFee = centsText(money(body.platformFee, "手续费", 0))!;
    if (body.shippingFee !== undefined) patch.shippingFee = centsText(money(body.shippingFee, "运费", 0))!;
    if (body.soldDay !== undefined) patch.soldAt = dayAt(body.soldDay, "成交日期", now);
    if (body.shippedDay !== undefined) patch.shippedAt = body.shippedDay ? dayAt(body.shippedDay, "发货日期", now) : null;
    if (body.externalOrderNo !== undefined) patch.externalOrderNo = text(body.externalOrderNo, 80);
    if (body.note !== undefined) patch.note = text(body.note, 300);
    if (body.channelId !== undefined) {
      const [c] = UUID.test(String(body.channelId)) ? await tx.select({ id: salesChannels.id }).from(salesChannels).where(eq(salesChannels.id, body.channelId)) : [];
      patch.channelId = c?.id ?? stop(400, "请选择渠道");
    }
    if (!Object.keys(patch).length) return { ok: true as const, id };
    await save(tx, row, patch, now);
    if (patch.soldAt) await tx.update(stockUnits).set({ soldAt: patch.soldAt }).where(inArray(stockUnits.id, await linesOf(tx, id)));
    const before = Object.fromEntries(Object.keys(patch).map((k) => [k, row[k as keyof SaleRow]]));
    await audit(tx, "sale.patch", id, "修改卖出", { before, after: patch });
    return { ok: true as const, id };
  });
}

/** 发货：只记运费和日期，不跟踪发给买家的快递。 */
export async function shipSale(db: AppDb, id: string, body: { shippingFee?: string; shippedDay?: string }, now = new Date()): Promise<SaleOk | SaleFail> {
  return atomically(db, async (tx) => {
    const row = await lockSale(tx, id);
    if (row.status === "cancelled" || row.status === "returned") stop(409, "这笔已经取消或退货了");
    if (row.shippedAt) stop(409, "这笔已经记过发货了，要改运费请点修改。");
    const fee = centsText(money(body.shippingFee, "运费", 0))!;
    await save(tx, row, { shippingFee: fee, shippedAt: dayAt(body.shippedDay, "发货日期", now) }, now);
    await moveUnits(tx, await linesOf(tx, id), "sold", "sold", "发货", `运费 ${fee}`, now);
    await audit(tx, "sale.ship", id, `发货，运费 ${fee}`, { shippingFee: fee });
    return { ok: true as const, id };
  });
}

async function release(tx: AppDb, row: SaleRow, status: SaleStatus, reason: string, patch: Partial<SaleRow>, needsCheck: boolean, now: Date) {
  const ids = await linesOf(tx, row.id);
  await tx.update(saleLines).set({ active: false }).where(eq(saleLines.saleId, row.id));
  // 编码留着：再上架还是同一个；状态回到未上架
  if (ids.length) await tx.update(stockUnits).set({ saleState: "unlisted", soldAt: null, listedAt: null, ...(needsCheck ? { needsCheck: true, checkedAt: null } : {}), updatedAt: now }).where(inArray(stockUnits.id, ids));
  await moveUnits(tx, ids, "sold", "unlisted", reason, null, now);
  await save(tx, row, { ...patch, status, closedAt: now, realizedAt: null }, now);
}

/** 没发货就取消（买家没付款、发货前退款）：件回到未上架，不计盈亏。 */
export async function cancelSale(db: AppDb, id: string, now = new Date()): Promise<SaleOk | SaleFail> {
  return atomically(db, async (tx) => {
    const row = await lockSale(tx, id);
    if (row.status === "cancelled" || row.status === "returned") stop(409, "这笔已经取消或退货了");
    if (row.shippedAt) stop(409, "已经发货了，货退回来请点「退货退回」。");
    await release(tx, row, "cancelled", "取消卖出", {}, false, now);
    await audit(tx, "sale.cancel", id, "取消卖出", {});
    return { ok: true as const, id };
  });
}

/** 买家退货，货收到了：件回到在手可以再卖；手续费、运费按退不回的部分记亏损（不填就用原来的）。 */
export async function returnSale(db: AppDb, id: string, body: ReturnBody = {}, now = new Date()): Promise<SaleOk | SaleFail> {
  return atomically(db, async (tx) => {
    const row = await lockSale(tx, id);
    if (row.status === "cancelled" || row.status === "returned") stop(409, "这笔已经取消或退货了");
    if (!row.shippedAt) stop(409, "还没发货，直接点「取消卖出」。");
    const platformFee = centsText(money(body.platformFee, "退不回的手续费", toCents(row.platformFee)!))!;
    const shippingFee = centsText(money(body.shippingFee, "运费", toCents(row.shippingFee)!))!;
    await release(tx, row, "returned", "退货退回", { platformFee, shippingFee }, body.needsCheck !== false, now);
    await audit(tx, "sale.return", id, `退货退回，损失手续费 ${platformFee}、运费 ${shippingFee}`, { platformFee, shippingFee });
    return { ok: true as const, id };
  });
}

/** 手动确认「交易成功」，或导入表格写了交易成功。没记发货的一并当已发货。 */
export async function realizeSale(db: AppDb, id: string, now = new Date()): Promise<SaleOk | SaleFail> {
  return atomically(db, async (tx) => {
    const row = await lockSale(tx, id);
    if (row.status === "realized") return { ok: true as const, id };
    if (row.status !== "expected") stop(409, "这笔已经取消或退货了");
    await save(tx, row, { status: "realized", realizedAt: now, shippedAt: row.shippedAt ?? now }, now);
    await audit(tx, "sale.realize", id, "交易成功", {});
    return { ok: true as const, id };
  });
}
