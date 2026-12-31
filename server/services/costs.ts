/**
 * v3 后来发生的费用（cost_entries）：转运费、补税，挂在一箱或一个包裹上。
 * 每笔费用只记在这里（consolidations.fee 只读旧值，不再写）。
 */
import { and, desc, eq, inArray, ne, or, sql } from "drizzle-orm";
import { refundKey } from "../../shared/domain/refund.ts";
import { costLabel, costSign, isCostKind, parseCostAmount, type CostKind, type CostScope, type CostView } from "../../shared/domain/costs.ts";
import { add } from "../../src/fx/core/money/index.ts";
import type { AppDb } from "../db/client.ts";
import { auditLogs, consolidationPackages, consolidations, costEntries, packages, sales, stockUnits } from "../db/schema.ts";
import { currentActor } from "../identity.ts";
import { amountToCny, loadFxIndex, normalizeCurrency, shanghaiDay, type FxRow } from "./fxRates.ts";

type CostRow = typeof costEntries.$inferSelect;

export type CostInput = { kind: CostKind; amount: string; currency: string; paidAt: Date; note: string | null };
export type CostError = { ok: false; status: number; message: string };

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

/** 页面传来的一笔费用；不合规返回说明，不写库。 */
export function readCostInput(body: Record<string, unknown>, now = new Date()): { ok: true; value: CostInput } | CostError {
  const bad = (message: string): CostError => ({ ok: false, status: 400, message });
  if (!isCostKind(body.kind)) return bad("费用类型不对");
  const amount = parseCostAmount(body.amount);
  if ("error" in amount) return bad(amount.error);
  const currency = normalizeCurrency(String(body.currency ?? ""));
  if (!currency) return bad("请选择币种");
  let paidAt = now;
  if (body.paidDay != null && body.paidDay !== "") {
    const day = String(body.paidDay);
    const t = DAY_RE.test(day) ? Date.parse(`${day}T12:00:00+08:00`) : Number.NaN;
    if (!Number.isFinite(t) || shanghaiDay(new Date(t)) !== day) return bad("付款日期不对");
    if (day > shanghaiDay(now)) return bad("付款日期不能晚于今天");
    paidAt = new Date(t);
  }
  const note = String(body.note ?? "").trim().slice(0, 200) || null;
  return { ok: true, value: { kind: body.kind, amount: amount.value, currency, paidAt, note } };
}

export function costView(row: CostRow, fx: FxRow[]): CostView {
  const day = shanghaiDay(row.paidAt);
  return {
    id: row.id,
    kind: row.kind as CostKind,
    scopeType: row.scopeType as CostScope,
    scopeId: row.scopeId,
    amount: String(Number(row.amount)),
    currency: row.currency,
    cny: amountToCny(fx, row.amount, row.currency, day, row.fxRate)?.cny ?? null,
    paidDay: day,
    note: row.note,
  };
}

/** 写一笔费用 + 操作记录；`db` 可以是事务。 */
export async function insertCost(db: AppDb, scopeType: CostScope, scopeId: string, c: CostInput): Promise<CostRow> {
  const actor = currentActor();
  const [row] = await db
    .insert(costEntries)
    .values({ kind: c.kind, scopeType, scopeId, amount: c.amount, currency: c.currency, paidAt: c.paidAt, note: c.note, createdBy: actor })
    .returning();
  await db.insert(auditLogs).values({
    actor,
    action: "cost.add",
    objectType: scopeType,
    objectId: scopeId,
    summary: `记${costLabel(c.kind, scopeType)} ${c.amount} ${c.currency}`,
    diff: { costId: row!.id, kind: c.kind, amount: c.amount, currency: c.currency },
  });
  return row!;
}

/** 新增订单时一起填的运费：记成这个包裹的转运费，付款日就是下单那天。`db` 是建单的事务。 */
export async function insertFreight(db: AppDb, packageId: string, fee: { amount: string; currency: string }, orderedAt?: Date): Promise<void> {
  const day = orderedAt ? shanghaiDay(orderedAt) : "";
  const c = readCostInput({ kind: "forwarding_fee", ...fee, paidDay: day < shanghaiDay(new Date()) ? day : "", note: "新增订单时填的运费" });
  if (!c.ok) throw new Error(c.message);
  await insertCost(db, "package", packageId, c.value);
}

const ownerTable = (scope: unknown) => (scope === "consolidation" ? consolidations : scope === "package" ? packages : scope === "unit" ? stockUnits : null);
const ownerGone = (scope: unknown): CostError => ({ ok: false, status: 404, message: scope === "consolidation" ? "这一箱不存在了" : scope === "unit" ? "这件货不存在了" : "包裹不存在" });

export async function addCost(db: AppDb, scopeType: unknown, scopeId: string, body: Record<string, unknown>): Promise<{ ok: true; cost: CostView } | CostError> {
  const input = readCostInput(body);
  if (!input.ok) return input;
  const table = ownerTable(scopeType);
  if (!table) return { ok: false, status: 400, message: "费用要记在一箱、一个包裹或一件货上" };
  const row = await db.transaction(async (tx) => {
    const [owner] = await tx.select({ id: table.id }).from(table).where(eq(table.id, scopeId));
    return owner ? insertCost(tx as unknown as AppDb, scopeType as CostScope, scopeId, input.value) : null;
  });
  if (!row) return ownerGone(scopeType);
  return { ok: true, cost: costView(row, await loadFxIndex(db)) };
}

export async function removeCost(db: AppDb, id: string): Promise<{ ok: true } | CostError> {
  const removed = await db.transaction(async (tx) => {
    const [row] = await tx.delete(costEntries).where(eq(costEntries.id, id)).returning();
    if (!row) return false;
    await tx.insert(auditLogs).values({
      actor: currentActor(),
      action: "cost.remove",
      objectType: row.scopeType,
      objectId: row.scopeId,
      summary: `删除${costLabel(row.kind, row.scopeType)} ${Number(row.amount)} ${row.currency}`,
      diff: { ...row, paidAt: row.paidAt.toISOString(), createdAt: row.createdAt.toISOString() },
    });
    return true;
  });
  return removed ? { ok: true } : { ok: false, status: 404, message: "这笔费用已经删掉了" };
}

/**
 * 「撤销」删掉的一笔费用（v3.10.1）：删的时候整行记在操作记录里，原样放回去——
 * 编号、付款日、锁定的汇率都不变。已经在的不再加一笔。
 */
export async function restoreCost(db: AppDb, id: string): Promise<{ ok: true; cost: CostView } | CostError> {
  const done = await db.transaction(async (tx): Promise<{ row: CostRow } | CostError> => {
    const [there] = await tx.select().from(costEntries).where(eq(costEntries.id, id));
    if (there) return { row: there };
    const [log] = await tx
      .select({ diff: auditLogs.diff })
      .from(auditLogs)
      .where(and(eq(auditLogs.action, "cost.remove"), sql`${auditLogs.diff}->>'id' = ${id}`))
      .orderBy(desc(auditLogs.createdAt))
      .limit(1);
    const old = log?.diff as (Omit<CostRow, "paidAt" | "createdAt"> & { paidAt: string; createdAt: string }) | undefined;
    const table = ownerTable(old?.scopeType);
    if (!old || !table) return { ok: false, status: 404, message: "没找到删掉的这笔费用，请重新记一笔" };
    const [owner] = await tx.select({ id: table.id }).from(table).where(eq(table.id, old.scopeId));
    if (!owner) return ownerGone(old.scopeType);
    const [row] = await tx
      .insert(costEntries)
      .values({ ...old, paidAt: new Date(old.paidAt), createdAt: new Date(old.createdAt) })
      .returning();
    await tx.insert(auditLogs).values({
      actor: currentActor(),
      action: "cost.restore",
      objectType: old.scopeType,
      objectId: old.scopeId,
      summary: `放回${costLabel(old.kind, old.scopeType)} ${Number(old.amount)} ${old.currency}`,
      diff: { costId: id },
    });
    return { row: row! };
  });
  return "row" in done ? { ok: true, cost: costView(done.row, await loadFxIndex(db)) } : done;
}

/** 一个包裹的费用：记在它身上的，加上它所在箱子的（整箱金额，不分摊）。 */
export async function packageCosts(db: AppDb, packageId: string): Promise<CostView[]> {
  const boxes = db
    .select({ id: consolidationPackages.consolidationId })
    .from(consolidationPackages)
    .where(eq(consolidationPackages.packageId, packageId));
  const rows = await db
    .select()
    .from(costEntries)
    .where(
      or(
        and(eq(costEntries.scopeType, "package"), eq(costEntries.scopeId, packageId)),
        and(eq(costEntries.scopeType, "consolidation"), inArray(costEntries.scopeId, boxes)),
      ),
    )
    .orderBy(desc(costEntries.paidAt), costEntries.id);
  const fx = await loadFxIndex(db);
  return rows.map((r) => costView(r, fx));
}

type FeeSum = { cny: string; count: number; uncounted: number };
export type FeeTotals = FeeSum & { /** 商家退款另算，有才写 */ refunds?: FeeSum };

/** 商家退款：记在件上的 deposit_refund（记在箱子上的是仓库退押金） */
export const isRefund = (r: CostRow) => r.scopeType === "unit" && r.kind === "deposit_refund";

/** 付过费用、收过退款、卖出过东西的年份（北京时间）。去年买的货今年才卖，今年还没下单，账单里也要选得到今年 */
export async function moneyYears(db: AppDb): Promise<number[]> {
  const paid = sql<number>`extract(year from ${costEntries.paidAt} at time zone 'Asia/Shanghai')::int`;
  const sold = sql<number>`extract(year from ${sales.soldAt} at time zone 'Asia/Shanghai')::int`;
  const [a, b] = await Promise.all([db.selectDistinct({ y: paid }).from(costEntries), db.selectDistinct({ y: sold }).from(sales).where(ne(sales.status, "cancelled"))]);
  return [...a, ...b].map((r) => r.y);
}

/** 账单页另列的一行：某一年付的转运费、税费（按付款日，北京时间）。商家退款不是运费，单独一项。 */
export async function yearFees(db: AppDb, year: number): Promise<FeeTotals> {
  const rows = await db
    .select()
    .from(costEntries)
    .where(sql`extract(year from ${costEntries.paidAt} at time zone 'Asia/Shanghai') = ${year}`);
  const fx = await loadFxIndex(db);
  const sum = (list: CostRow[], sign: (r: CostRow) => number): FeeSum => {
    let cny = "0";
    let uncounted = 0;
    for (const r of list) {
      const v = costView(r, fx).cny;
      if (v == null) uncounted += 1;
      else cny = add(cny, sign(r) < 0 ? `-${v}` : v);
    }
    return { cny, count: list.length, uncounted };
  };
  // 一笔退款分在几件上存成几条，说笔数时算一笔
  const once = (list: CostRow[]) => new Set(list.map(refundKey)).size;
  const refunds = rows.filter(isRefund);
  return { ...sum(rows.filter((r) => !isRefund(r)), (r) => costSign(r.kind)), ...(refunds.length ? { refunds: { cny: sum(refunds, () => 1).cny, count: once(refunds), uncounted: once(refunds.filter((r) => costView(r, fx).cny == null)) } } : {}) };
}
