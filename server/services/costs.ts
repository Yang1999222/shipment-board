/**
 * v3 后来发生的费用（cost_entries）：转运费、补税，挂在一箱或一个包裹上。
 * 每笔费用只记在这里（consolidations.fee 只读旧值，不再写）。
 */
import { and, desc, eq, inArray, or, sql } from "drizzle-orm";
import { COST_KIND_LABEL, costSign, isCostKind, parseCostAmount, type CostKind, type CostScope, type CostView } from "../../shared/domain/costs.ts";
import { add } from "../../src/fx/core/money/index.ts";
import type { AppDb } from "../db/client.ts";
import { auditLogs, consolidationPackages, consolidations, costEntries, packages, stockUnits } from "../db/schema.ts";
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
    summary: `记${COST_KIND_LABEL[c.kind]} ${c.amount} ${c.currency}`,
    diff: { costId: row!.id, kind: c.kind, amount: c.amount, currency: c.currency },
  });
  return row!;
}

export async function addCost(db: AppDb, scopeType: unknown, scopeId: string, body: Record<string, unknown>): Promise<{ ok: true; cost: CostView } | CostError> {
  const input = readCostInput(body);
  if (!input.ok) return input;
  const table = scopeType === "consolidation" ? consolidations : scopeType === "package" ? packages : scopeType === "unit" ? stockUnits : null;
  if (!table) return { ok: false, status: 400, message: "费用要记在一箱、一个包裹或一件货上" };
  const row = await db.transaction(async (tx) => {
    const [owner] = await tx.select({ id: table.id }).from(table).where(eq(table.id, scopeId));
    return owner ? insertCost(tx as unknown as AppDb, scopeType as CostScope, scopeId, input.value) : null;
  });
  if (!row) return { ok: false, status: 404, message: scopeType === "consolidation" ? "这一箱不存在了" : scopeType === "unit" ? "这件货不存在了" : "包裹不存在" };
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
      summary: `删除${COST_KIND_LABEL[row.kind as CostKind] ?? "费用"} ${Number(row.amount)} ${row.currency}`,
      diff: { ...row, paidAt: row.paidAt.toISOString(), createdAt: row.createdAt.toISOString() },
    });
    return true;
  });
  return removed ? { ok: true } : { ok: false, status: 404, message: "这笔费用已经删掉了" };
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

export type FeeTotals = { cny: string; count: number; uncounted: number };

/** 账单页另列的一行：某一年付的转运费、税费（按付款日，北京时间）。 */
export async function yearFees(db: AppDb, year: number): Promise<FeeTotals> {
  const rows = await db
    .select()
    .from(costEntries)
    .where(sql`extract(year from ${costEntries.paidAt} at time zone 'Asia/Shanghai') = ${year}`);
  const fx = await loadFxIndex(db);
  let cny = "0";
  let uncounted = 0;
  for (const r of rows) {
    const v = costView(r, fx).cny;
    if (v == null) uncounted += 1;
    else cny = add(cny, costSign(r.kind) < 0 ? `-${v}` : v);
  }
  return { cny, count: rows.length, uncounted };
}
