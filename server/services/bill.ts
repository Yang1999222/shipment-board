/**
 * 账单: what the orders cost in CNY, by month, platform and currency.
 *
 * Each order is converted at the rate of its order date (fxRates.amountToCny).
 * Cancelled orders are left out; orders without an amount or with an unknown
 * currency are counted as 「未计入」 so the total never silently drops them.
 * Order-level amounts only (packages and items are not priced separately).
 */
import { nameLabels } from "../../shared/domain/names.ts";
import { notedName, shownNote } from "../../shared/domain/orderNote.ts";
import type { AppDb } from "../db/client.ts";
import { costEntries, orderItems, orders as ordersTable } from "../db/schema.ts";
import { add } from "../../src/fx/core/money/index.ts";
import { amountToCny, ensureHistory, loadFxIndex, normalizeCurrency, orderDay, shanghaiDay, type CnyValue } from "./fxRates.ts";
import { orderDataVersion } from "./orders/listSnapshot.ts";
import { billKeptOrders } from "./trash.ts";

export type BillOrder = {
  id: string;
  orderNo: string | null;
  platform: string;
  title: string;
  status: string;
  day: string;
  /** 没有下单日期，这一天是录入的日子 */
  dayRecorded?: true;
  currency: string | null;
  amount: string | null;
  cny: CnyValue | null;
  /** Why the order is not in the total, when it is not. */
  skipped?: "no_amount" | "unknown_currency" | "no_rate";
  /** v2.31.0 运单删了、账单保留（删除时没勾「同时删除关联的账单记录」）。 */
  deleted?: true;
};

type Sum = { cny: string; count: number };

function bump<K>(map: Map<K, Sum>, key: K, cny: string) {
  const cur = map.get(key) || { cny: "0", count: 0 };
  map.set(key, { cny: add(cur.cny, cny), count: cur.count + 1 });
}

type RateFill = Awaited<ReturnType<typeof ensureHistory>>;
/** 后台补汇率：正在取的，和等着接下去的那一次 */
const filling = new WeakMap<object, { now: Promise<RateFill>; next?: Promise<RateFill> }>();

/**
 * Backfill order-date rates for every foreign-currency order (startup, daily
 * sync, after a price or an order date was filled in). One history request
 * covers the whole missing range. Never throws.
 * 连着点几次：正在取的那次可能没看到刚存的单，所以再排一次，后来的都并进这一次。
 */
export function backfillOrderRates(db: AppDb): Promise<RateFill> {
  const cur = filling.get(db);
  if (cur) return (cur.next ??= cur.now.then(() => (filling.delete(db), backfillOrderRates(db))));
  const lane: { now: Promise<RateFill>; next?: Promise<RateFill> } = { now: fillRates(db) };
  filling.set(db, lane);
  void lane.now.then(() => void (lane.next || filling.delete(db)));
  return lane.now;
}

async function fillRates(db: AppDb): Promise<RateFill> {
  try {
    const rows = await db
      .select({
        orderedAt: ordersTable.orderedAt,
        createdAt: ordersTable.createdAt,
        currency: ordersTable.currency,
        amount: ordersTable.amount,
      })
      .from(ordersTable);
    const days = rows
      .filter((o) => o.amount != null && normalizeCurrency(o.currency) && normalizeCurrency(o.currency) !== "CNY")
      .map((o) => orderDay(o));
    // v3 转运费、税费按付款那天的汇率折
    const paid = await db.select({ at: costEntries.paidAt, currency: costEntries.currency }).from(costEntries);
    days.push(...paid.filter((c) => c.currency !== "CNY").map((c) => shanghaiDay(c.at)));
    return await ensureHistory(db, days);
  } catch (err) {
    console.error("[fx] order rate backfill failed", err instanceof Error ? err.message : err);
    return { inserted: 0, failed: true as const };
  }
}

function isCancelled(status: string | null | undefined) {
  return /已取消|cancel/i.test(String(status || ""));
}

/**
 * The bill for one calendar year (Asia/Shanghai). `fetchHistory` backfills
 * missing order-date rates first (one request); off in tests via FX_REFRESH=0.
 * 后台正在补的时候不等它，先用已有的汇率算。
 */
export async function buildBill(db: AppDb, opts: { year?: number; fetchHistory?: boolean } = {}) {
  // Only what the bill needs: no packages, tracking events or per-order CNY
  // (listOrders computes those for the ledger and is 2–3× slower).
  const [base, itemRows, kept] = await Promise.all([
    db
      .select({
        id: ordersTable.id,
        orderNo: ordersTable.orderNo,
        platform: ordersTable.platform,
        status: ordersTable.status,
        orderedAt: ordersTable.orderedAt,
        createdAt: ordersTable.createdAt,
        currency: ordersTable.currency,
        amount: ordersTable.amount,
        fxRate: ordersTable.fxRate,
        notes: ordersTable.notes,
      })
      .from(ordersTable),
    db.select({ orderId: orderItems.orderId, name: orderItems.name }).from(orderItems),
    billKeptOrders(db),
  ]);
  const firstItem = new Map<string, string>();
  for (const it of itemRows) if (!firstItem.has(it.orderId)) firstItem.set(it.orderId, it.name);

  const liveIds = new Set(base.map((o) => o.id));
  const ghosts = kept
    .filter((b) => !liveIds.has(String(b.id)))
    .map((b) => ({
      id: String(b.id),
      orderNo: (b.orderNo as string | null) ?? null,
      platform: String(b.platform ?? ""),
      status: String(b.status ?? ""),
      orderedAt: b.orderedAt ? new Date(String(b.orderedAt)) : null,
      createdAt: b.createdAt ? new Date(String(b.createdAt)) : new Date(0),
      currency: (b.currency as string | null) ?? null,
      amount: (b.amount as string | null) ?? null,
      fxRate: (b.fxRate as string | null) ?? null,
      notes: null as string | null,
      deletedTitle: String(b.title ?? ""),
    }));
  const all = [...base.map((o) => ({ ...o, deletedTitle: undefined as string | undefined })), ...ghosts].map((o) => ({
    ...o,
    day: orderDay(o),
  }));
  const platformOf = nameLabels("platform", all.map((o) => o.platform));
  const live = all.filter((o) => !isCancelled(o.status));
  if (opts.fetchHistory !== false && !filling.has(db)) {
    await ensureHistory(
      db,
      live.filter((o) => o.amount != null && normalizeCurrency(o.currency) !== "CNY").map((o) => o.day),
    );
  }
  const rows = await loadFxIndex(db);

  const years = [...new Set(live.map((o) => Number(o.day.slice(0, 4))))].sort((a, b) => b - a);
  const year = opts.year || years[0] || Number(shanghaiDay().slice(0, 4));

  const orders: BillOrder[] = [];
  for (const o of live) {
    const day = o.day;
    if (Number(day.slice(0, 4)) !== year) continue;
    const amount = o.amount == null ? null : String(o.amount);
    const currency = o.currency || null;
    const cny = amountToCny(rows, amount, currency, day, o.fxRate);
    const title = shownNote(o.deletedTitle) || firstItem.get(o.id) || notedName(o.notes) || o.orderNo || o.platform;
    orders.push({
      id: o.id,
      orderNo: o.orderNo,
      platform: platformOf(o.platform),
      title: String(title).slice(0, 120),
      status: o.status,
      day,
      ...(o.orderedAt ? {} : { dayRecorded: true as const }),
      currency,
      amount,
      cny,
      skipped: cny
        ? undefined
        : amount == null || amount === ""
          ? "no_amount"
          : !normalizeCurrency(currency)
            ? "unknown_currency"
            : "no_rate",
      ...(o.deletedTitle !== undefined ? { deleted: true as const } : {}),
    });
  }
  orders.sort((a, b) => (a.day < b.day ? 1 : a.day > b.day ? -1 : 0));

  const byMonth = new Map<string, Sum>();
  const byPlatform = new Map<string, Sum>();
  const byCurrency = new Map<string, Sum & { amount: string }>();
  let total = "0";
  let counted = 0;
  let approximate = 0;
  let builtin = 0;
  let manual = 0;
  for (const o of orders) {
    if (!o.cny) continue;
    counted += 1;
    total = add(total, o.cny.cny);
    bump(byMonth, o.day.slice(0, 7), o.cny.cny);
    bump(byPlatform, o.platform || "未知平台", o.cny.cny);
    const code = normalizeCurrency(o.currency) || "?";
    const cur = byCurrency.get(code) || { cny: "0", count: 0, amount: "0" };
    byCurrency.set(code, {
      cny: add(cur.cny, o.cny.cny),
      count: cur.count + 1,
      amount: add(cur.amount, o.amount || "0"),
    });
    if (o.cny.rateSource === "manual") manual += 1;
    else if (o.cny.rateSource === "builtin") builtin += 1;
    else if (!o.cny.exact) approximate += 1;
  }

  const months = Array.from({ length: 12 }, (_, i) => {
    const key = `${year}-${String(i + 1).padStart(2, "0")}`;
    const s = byMonth.get(key);
    return { month: key, cny: s?.cny || "0", count: s?.count || 0 };
  });
  const sortDesc = <T extends { cny: string }>(list: T[]) => list.sort((a, b) => Number(b.cny) - Number(a.cny));

  return {
    ok: true as const,
    year,
    years: years.length ? years : [year],
    total: {
      cny: total,
      counted,
      uncounted: orders.length - counted,
      cancelledExcluded: all.filter((o) => isCancelled(o.status) && o.day.startsWith(`${year}-`)).length,
      /** Converted with a rate locked on the order (汇率换算页写入，v2.3.0). */
      manual,
      /** Converted with the closest stored day's rate (weekends, gaps). */
      approximate,
      /** Converted with the built-in fallback rate (nothing stored). */
      builtin,
    },
    months,
    byPlatform: sortDesc([...byPlatform].map(([platform, s]) => ({ platform, ...s }))),
    byCurrency: sortDesc([...byCurrency].map(([currency, s]) => ({ currency, ...s }))),
    orders,
  };
}

/**
 * 账单缓存（v2.2.1）：同一年份、订单数据版本没变（orderDataVersion）、同一天，
 * 就直接回上次的结果。5000 单时每次重算 140–260 ms；任务、日志这类和账单无关的
 * 写入不会让它失效。同时来的相同请求只算一次。
 */
type BillEntry = { version: string; value: Promise<Awaited<ReturnType<typeof buildBill>>> };
const billCaches = new WeakMap<object, Map<string, BillEntry>>();
const BILL_KEYS = 6;

export async function cachedBill(db: AppDb, opts: { year?: number } = {}) {
  const version = `${await orderDataVersion(db)}|${shanghaiDay()}`;
  let map = billCaches.get(db);
  if (!map) billCaches.set(db, (map = new Map()));
  const key = String(opts.year ?? "latest");
  const hit = map.get(key);
  if (hit && hit.version === version) return hit.value;
  const value = buildBill(db, opts);
  const entry: BillEntry = { version, value };
  map.set(key, entry);
  while (map.size > BILL_KEYS) map.delete(map.keys().next().value as string);
  value.catch(() => {
    if (map.get(key) === entry) map.delete(key);
  });
  return value;
}
