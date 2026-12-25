/**
 * v3.7 找重复的订单：同一个订单号建了几张单（单号带前缀或看不见的字符，邮件来时没认出来）。
 * 「不是重复的」记在审计里，以后不再列；同一个号又多出一张时会再列出来。
 */
import { and, eq, inArray, isNotNull } from "drizzle-orm";
import type { DuplicateGroup, DuplicateOrder, OrderSource } from "../../../shared/contracts/duplicates.ts";
import { groupMap } from "../../../shared/domain/groupMap.ts";
import { cleanOrderNo } from "../../../shared/domain/orderNo.ts";
import { isSplitOnPurpose, realAccount, sameOrderKey } from "../../../shared/domain/sameOrder.ts";
import { foldRepeats } from "../../../shared/domain/stock.ts";
import type { AppDb } from "../../db/client.ts";
import { auditLogs, orderItems, orderPackages, orders, packages } from "../../db/schema.ts";
import { writeEpoch } from "../../db/writeEpoch.ts";
import { currentActor } from "../../identity.ts";
import { fail, type Done, type StockFail } from "../actionResult.ts";
import { shanghaiDay } from "../fxRates.ts";
import { seesMoney } from "../stock/redact.ts";
import { withBoxes } from "./boxes.ts";
import { byWorth, isSeparate, type Side } from "./mergeDefaults.ts";
import { trackingText } from "./queries.ts";
import { unitsOfItems } from "./usedUnits.ts";

const KEEP = "order.not_duplicate";
const CANCELLED = /已取消|cancel/i;
const cache = new WeakMap<object, { epoch: number; value: Promise<DuplicateGroup[]> }>();

export async function duplicateGroups(db: AppDb): Promise<DuplicateGroup[]> {
  const epoch = writeEpoch(db);
  const hit = cache.get(db);
  let value = hit && epoch !== null && hit.epoch === epoch ? hit.value : undefined;
  if (!value) {
    value = findGroups(db);
    if (epoch !== null) {
      cache.set(db, { epoch, value });
      value.catch(() => cache.delete(db));
    }
  }
  const groups = await value;
  return seesMoney() ? groups : groups.map((g) => ({ ...g, orders: g.orders.map((o) => ({ ...o, amount: null, currency: null })) }));
}

type Head = { id: string; orderNo: string | null; platform: string; accountKey: string | null };

/** 同号的归一组；不是亚马逊的，两边写了不同账号就分开。 */
export function groupSameOrders<T extends Head>(rows: readonly T[]): Map<string, T[]> {
  const byKey = new Map<string, T[]>();
  for (const o of rows) {
    const key = isSplitOnPurpose(o.accountKey) ? "" : sameOrderKey(o);
    if (key) byKey.set(key, [...(byKey.get(key) ?? []), o]);
  }
  const out = new Map<string, T[]>();
  for (const [key, list] of byKey) {
    const accounts = key.startsWith("amazon｜") ? [] : [...new Set(list.map((o) => realAccount(o.accountKey)).filter(Boolean))];
    if (accounts.length < 2) out.set(key, list);
    else for (const a of accounts) out.set(`${key}｜${a}`, list.filter((o) => realAccount(o.accountKey) === a));
  }
  for (const [key, list] of out) if (list.length < 2) out.delete(key);
  return out;
}

async function findGroups(db: AppDb): Promise<DuplicateGroup[]> {
  const heads = await db.select({ id: orders.id, orderNo: orders.orderNo, platform: orders.platform, accountKey: orders.accountKey }).from(orders).where(isNotNull(orders.orderNo));
  const groups = groupSameOrders(heads);
  if (!groups.size) return [];
  const kept = (await db.select({ diff: auditLogs.diff }).from(auditLogs).where(eq(auditLogs.action, KEEP))).map((r) => new Set((r.diff as { orderIds?: string[] } | null)?.orderIds ?? []));
  for (const [key, list] of groups) if (kept.some((ids) => list.every((o) => ids.has(o.id)))) groups.delete(key);
  const ids = [...groups.values()].flatMap((l) => l.map((o) => o.id));
  if (!ids.length) return [];

  const rows = new Map((await db.select().from(orders).where(inArray(orders.id, ids))).map((o) => [o.id, o]));
  const { sides, sources, items, parcels } = await sidesOf(db, [...rows.values()]);
  const { used } = await unitsOfItems(db, items.map((i) => i.id));
  const counted = groupMap((await withBoxes(db, items)).filter((i) => !i.cancelled), (i) => i.orderId);
  const orderOfItem = new Map(items.map((i) => [i.id, i.orderId]));

  const out: { newest: number; group: DuplicateGroup }[] = [];
  for (const [key, list] of groups) {
    const full = list.flatMap((h) => rows.get(h.id) ?? []).sort((a, b) => byWorth(sides.get(a.id)!, sides.get(b.id)!));
    if (full.length < 2) continue;
    const best = sides.get(full[0]!.id)!;
    const view = full.map((o): DuplicateOrder => {
      const own = items.filter((i) => i.orderId === o.id);
      const live = own.filter((i) => !i.cancelled);
      const boxes = parcels(o.id);
      return {
        id: o.id, orderNo: o.orderNo, platform: o.platform, status: o.status, name: (live[0] ?? own[0])?.name ?? noted(o),
        quantity: foldRepeats(counted.get(o.id) ?? []).reduce((n, i) => n + i.quantity, 0), amount: o.amount, currency: o.currency,
        packages: boxes.length, trackingNos: boxes.flatMap((b) => b.no?.trim() || []), createdDay: shanghaiDay(o.createdAt), source: sources.get(o.id)!,
        traded: used.filter((u) => u.traded && orderOfItem.get(u.unit.orderItemId) === o.id).length, recommended: o.id === best.id, separate: isSeparate(sides.get(o.id)!, best),
      };
    });
    out.push({ newest: Math.max(...full.map((o) => o.createdAt.getTime())), group: { key, orderNo: cleanOrderNo(full[0]!.orderNo), orders: view } });
  }
  return out.sort((a, b) => b.newest - a.newest || (a.group.key < b.group.key ? -1 : 1)).map((g) => g.group);
}

/** 老数据的商品名写在备注里 */
const noted = (o: { notes: string | null }) => o.notes?.split(/[；;\n]/)[0]?.trim() ?? "";

/** 每张单拿来比的几样：来源、商品、单号、金额。 */
export async function sidesOf(db: AppDb, rows: readonly (typeof orders.$inferSelect)[]) {
  const ids = rows.map((o) => o.id);
  const items = await db.select().from(orderItems).where(inArray(orderItems.orderId, ids)).orderBy(orderItems.id);
  const boxes = await db.select({ orderId: orderPackages.orderId, stage: packages.stage, no: packages.trackingNo }).from(orderPackages).innerJoin(packages, eq(packages.id, orderPackages.packageId)).where(inArray(orderPackages.orderId, ids)).orderBy(orderPackages.createdAt, orderPackages.packageId);
  const born = new Map((await db.select({ id: auditLogs.objectId, actor: auditLogs.actor }).from(auditLogs).where(and(eq(auditLogs.objectType, "order"), eq(auditLogs.action, "order.create"), inArray(auditLogs.objectId, ids)))).map((r) => [r.id, r.actor]));
  const parcels = (id: string) => boxes.filter((b) => b.orderId === id && b.stage !== "cancelled");
  // 从核实队列建的单，件数也是从邮件里认的
  const sources = new Map(rows.map((o): [string, OrderSource] => [o.id, born.get(o.id) === "mail_job" || /^(?:review|trk)\|/.test(o.accountKey ?? "") ? "mail" : born.has(o.id) ? "manual" : "unknown"]));
  const sides = new Map(rows.map((o): [string, Side] => {
    const live = items.filter((i) => i.orderId === o.id && !i.cancelled).map((i) => i.name);
    return [o.id, {
      id: o.id, cancelled: CANCELLED.test(o.status), fromMail: sources.get(o.id) === "mail", createdAt: o.createdAt, products: live.length ? live : [noted(o)].filter(Boolean),
      tracking: parcels(o.id).map((b) => trackingText(b.no)).filter(Boolean), amount: o.amount == null ? null : Number(o.amount), currency: o.currency,
    }];
  }));
  return { sides, sources, items, parcels };
}

/** 记下这几张是分开的，以后不再一起列出来。 */
export async function markSeparate(db: AppDb, orderIds: readonly string[], orderNo: string): Promise<void> {
  await db.insert(auditLogs).values({ actor: currentActor(), action: KEEP, objectType: "order", objectId: orderIds[0]!, summary: `看过了，订单号 ${orderNo} 的 ${orderIds.length} 张单不是重复的`, diff: { orderIds: [...orderIds].sort() } });
}

/** 「不是重复的」：这几张以后不再一起列出来。 */
export async function keepDuplicates(db: AppDb, rawIds: unknown): Promise<Done | StockFail> {
  const ids = [...new Set(Array.isArray(rawIds) ? rawIds : [])].filter((x): x is string => typeof x === "string");
  const group = (await duplicateGroups(db)).find((g) => ids.length > 1 && g.orders.length === ids.length && g.orders.every((o) => ids.includes(o.id)));
  if (!group) return fail(409, "这一组刚变过，刷新看看。");
  await markSeparate(db, ids, group.orderNo);
  return { ok: true, changed: ids.length };
}
