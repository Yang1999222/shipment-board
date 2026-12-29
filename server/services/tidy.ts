/** v3.7 数据整理：各模块各数各的，这里只汇总个数。数据没变就用上次的。 */
import { eq, sql } from "drizzle-orm";
import type { TidySummary } from "../../shared/contracts/tidy.ts";
import type { TidyItem, TidyKind } from "../../shared/domain/tidy.ts";
import type { AppDb } from "../db/client.ts";
import { reviewItems } from "../db/schema.ts";
import { keep } from "../db/keep.ts";
import { writeEpoch } from "../db/writeEpoch.ts";
import { listCategories } from "./categories.ts";
import { forwarderFees } from "./forwarderFees.ts";
import { needsCount } from "./mailIngest/needsAction.ts";
import { unpricedOrders } from "./orders/fillAmounts.ts";
import { duplicateGroups } from "./orders/duplicates.ts";
import { mailFixes } from "./orders/mailCheck.ts";
import { refundHints } from "./refundMails.ts";
import { loadStock } from "./stock/view.ts";
import { previewTidyNames } from "./tidyNames.ts";

type Count = { total: number; extra?: number };
/** 数「没有分类」看的表。多读了一张就要加进来。 */
export const CATEGORY_TABLES = ["orders", "categories", "order_categories"];

/** 顺序就是页面上的顺序。 */
const PARTS: [TidyKind, (db: AppDb) => Promise<Count>][] = [
  ["mail", async (db) => {
    const fixes = await mailFixes(db);
    return { total: fixes.length, extra: fixes.reduce((n, f) => n + f.lines.reduce((m, l) => m + (l.from ?? 0) - l.to, 0), 0) };
  }],
  ["dup", async (db) => {
    const groups = await duplicateGroups(db);
    // 分开买的不算多出来的
    return { total: groups.length, extra: groups.reduce((n, g) => n + g.orders.filter((o) => !o.recommended && !o.separate).length, 0) };
  }],
  ["names", async (db) => {
    const p = await previewTidyNames(db);
    return { total: p.changes.reduce((n, c) => n + c.count, 0) + p.unknown.length };
  }],
  ["price", async (db) => ({ total: (await unpricedOrders(db, await loadStock(db))).orders.length })],
  ["fee", async (db) => ({ total: (await forwarderFees(db)).length })],
  // 说会退、还没到账的不催
  ["refund", async (db) => ({ total: (await refundHints(db)).filter((h) => h.done).length })],
  ["category", async (db) => ({ total: await keep(db, "uncategorized", CATEGORY_TABLES, async () => (await listCategories(db)).uncategorized) })],
  ["review", async (db) => {
    const [r] = await db.select({ n: sql<number>`count(*)::int` }).from(reviewItems).where(eq(reviewItems.status, "open"));
    // 要人去办的，首页「今天要处理」已经列了
    return { total: Math.max(0, (r?.n ?? 0) - (await needsCount(db))) };
  }],
];

const cache = new WeakMap<object, { epoch: number; value: Promise<TidySummary> }>();

export function tidySummary(db: AppDb): Promise<TidySummary> {
  const epoch = writeEpoch(db);
  const hit = cache.get(db);
  if (hit && epoch !== null && hit.epoch === epoch) return hit.value;
  const value = count(db);
  if (epoch !== null) {
    cache.set(db, { epoch, value });
    // 有一项没数出来的不记住，下次再数
    void value.then((v) => v.missed.length && cache.delete(db), () => cache.delete(db));
  }
  return value;
}

async function count(db: AppDb): Promise<TidySummary> {
  const items: TidyItem[] = [];
  const missed: TidyKind[] = [];
  for (const [kind, run] of PARTS) {
    // 一项数不出来，不能让别的也看不到
    const c = await run(db).catch((err): Count => {
      console.error(`[数据整理] ${kind} 没数出来：${(err as Error).message}`);
      missed.push(kind);
      return { total: 0 };
    });
    if (c.total) items.push({ kind, total: c.total, ...(c.extra ? { extra: c.extra } : {}) });
  }
  return { ok: true, items, missed };
}
