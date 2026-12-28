/**
 * 件的到手日期 = 它所在的包裹哪天到的（v3.13.0）。对账（reconcile.ts）给刚到手、刚换包裹的件找日期时用。
 *
 * 照这个顺序找，前面的有了就不看后面的：
 * 1. 这一件以前就在这个包裹里：挪走时记下的日期，挪走再挪回来等于没动过。挪走以后包裹撤销过签收、换过单号的，不算。
 * 2. 现在这个单号的签收轨迹。
 * 3. 人标的「已签收」，撤销过的不算。
 * 4. 同一个包裹里别的件的日期；都挪走了的，用挪走时记下的。
 * 5. 最后一条动态。
 * 都没有就由对账定。
 *
 * 挪走时记下的日期写在操作记录里（LEFT），不另外加表。只认同一个包裹，不带到别的包裹去。
 *
 * 没选包裹的件不知道在哪，整单都签收了才算到手，也记一笔（SWEPT）。后来发现那时其实没到齐（撤销了标完成、
 * 撤销了「确认履约已齐」、删掉的包裹又恢复），照这一笔退回在途，不然点错一次就一直算在手。
 * 后来才加的、合并别的单带来的包裹不算；算到手以后人又动过的件（上架、卖出、验货）不退。
 */
import { and, desc, eq, inArray, isNotNull, max, ne } from "drizzle-orm";
import type { AnyPgColumn } from "drizzle-orm/pg-core";
import { groupMap } from "../../../shared/domain/groupMap.ts";
import { mapProviderStatusToStage } from "../../../src/domain/status.ts";
import type { AppDb } from "../../db/client.ts";
import { auditLogs, deletedShipments, orderPackages, orders, packages, stockMoves } from "../../db/schema.ts";
import { shanghaiDay } from "../fxRates.ts";
import { arrivalEvents, trackTimesByPackageIds } from "../lastTrack.ts";

export const LEFT = "stock.left_parcel";

/** 件离开了签收了的包裹：哪一件、原来哪天到手 */
export type Leaving = { unitId: string; packageId: string; receivedAt: Date };

/** 记下来。包裹这时不是已签收的不记：日期本来就不作数了。 */
export async function noteLeaving(db: Pick<AppDb, "select" | "insert">, list: readonly Leaving[]): Promise<void> {
  if (!list.length) return;
  const signed = new Set((await db.select({ id: packages.id }).from(packages).where(and(inArray(packages.id, [...new Set(list.map((l) => l.packageId))]), eq(packages.stage, "delivered")))).map((p) => p.id));
  const rows = [...groupMap(list.filter((l) => signed.has(l.packageId)), (l) => l.packageId)].map(([objectId, left]) => ({
    actor: "system", action: LEFT, objectType: "package", objectId,
    summary: `有 ${left.length} 件从签收了的包裹里挪走，到手日期先记着：${[...new Set(left.map((l) => shanghaiDay(l.receivedAt)))].sort().join("、")}`,
    diff: { units: Object.fromEntries(left.map((l) => [l.unitId, l.receivedAt.toISOString()])) },
  }));
  if (rows.length) await db.insert(auditLogs).values(rows);
}

export const SWEPT = "stock.whole_order";

/** 没选包裹的件，跟着整单算到手了 */
export type Swept = { unitId: string; orderId: string; receivedAt: Date };
/** boxes：那时在单上的、和删掉放在回收站里的包裹；confirmed：那时人点过「确认履约已齐」 */
type SweptNote = { units: Record<string, string>; boxes: string[]; confirmed: boolean };

const among = (column: AnyPgColumn, ids: readonly string[]) => (ids.length > 500 ? undefined : inArray(column, [...ids]));

export async function noteSwept(db: Pick<AppDb, "select" | "insert">, list: readonly Swept[]): Promise<void> {
  if (!list.length) return;
  const byOrder = groupMap([...list], (l) => l.orderId);
  const ids = [...byOrder.keys()];
  const linked = await db.select({ orderId: orderPackages.orderId, packageId: orderPackages.packageId }).from(orderPackages).where(among(orderPackages.orderId, ids));
  const trashed = await db.select({ orderId: deletedShipments.orderId, packageId: deletedShipments.packageId }).from(deletedShipments).where(and(eq(deletedShipments.state, "trash"), among(deletedShipments.orderId, ids)));
  const boxes = groupMap([...linked, ...trashed], (l) => l.orderId);
  const sure = await confirmedAmong(db, ids);
  const rows = [...byOrder].map(([objectId, mine]) => ({
    actor: "system", action: SWEPT, objectType: "order", objectId,
    summary: `包裹都签收了，没选包裹的 ${mine.length} 件也算到手`,
    diff: {
      units: Object.fromEntries(mine.map((l) => [l.unitId, l.receivedAt.toISOString()])),
      boxes: [...new Set((boxes.get(objectId) ?? []).flatMap((b) => b.packageId ?? []))],
      confirmed: sure.has(objectId),
    } satisfies SweptNote,
  }));
  for (let i = 0; i < rows.length; i += 500) await db.insert(auditLogs).values(rows.slice(i, i + 500));
}

const confirmedAmong = async (db: Pick<AppDb, "select">, ids: readonly string[]) =>
  new Set((await db.select({ id: orders.id }).from(orders).where(and(isNotNull(orders.fulfillmentConfirmedAt), among(orders.id, ids)))).map((o) => o.id));

/** 该退回在途的件。`open`：现在没到齐的单，还没签收的是哪几个包裹 */
export async function sweptBack(db: AppDb, open: ReadonlyMap<string, readonly string[]>, units: readonly { id: string; receivedAt: Date | null }[]): Promise<Set<string>> {
  const ids = [...open.keys()];
  if (!ids.length || !units.length) return new Set();
  const logs = await db.select({ id: auditLogs.objectId, diff: auditLogs.diff }).from(auditLogs).where(and(eq(auditLogs.action, SWEPT), among(auditLogs.objectId, ids)));
  if (!logs.length) return new Set();
  const [sure, touched] = await Promise.all([
    confirmedAmong(db, ids),
    db.select({ id: stockMoves.stockUnitId, at: max(stockMoves.at) }).from(stockMoves).where(and(ne(stockMoves.actor, "system"), among(stockMoves.stockUnitId, units.map((u) => u.id)))).groupBy(stockMoves.stockUnitId),
  ]);
  const lastOf = new Map(touched.map((t) => [t.id, t.at!]));
  const dayOf = new Map(units.filter((u) => !(lastOf.get(u.id)! >= u.receivedAt!)).map((u) => [u.id, u.receivedAt?.toISOString()]));
  return new Set(logs.flatMap(({ id, diff }) => {
    const was = diff as Partial<SweptNote> | null;
    const short = was?.boxes?.some((b) => open.get(id!)?.includes(b)) || (was?.confirmed && !sure.has(id!));
    // 日期对不上的，是后来又重新算过的，不归这一笔管
    return short ? Object.entries(was!.units ?? {}).flatMap(([unitId, iso]) => (dayOf.get(unitId) === iso ? [unitId] : [])) : [];
  }));
}

type Note = { at: number; units: Record<string, string> };
export type ArrivalOf = (packageId: string, unitId?: string) => { /** 哪天到的，找不到是空的 */ day: Date | null; /** 包裹最后一次变动：到得不会比它晚 */ touched: Date | null };

/** `seated`：对账之前坐在各个包裹里的件，记着的到手日期 */
export async function arrivalsOf(db: AppDb, packageIds: readonly string[], seated: ReadonlyMap<string, readonly Date[]>): Promise<ArrivalOf> {
  const ids = [...new Set(packageIds)];
  if (!ids.length) return () => ({ day: null, touched: null });
  const [found, last, logs] = await Promise.all([
    arrivalEvents(db, ids),
    trackTimesByPackageIds(db, ids),
    db.select({ id: auditLogs.objectId, at: auditLogs.createdAt, diff: auditLogs.diff }).from(auditLogs)
      .where(and(eq(auditLogs.action, LEFT), ids.length > 500 ? undefined : inArray(auditLogs.objectId, ids))).orderBy(desc(auditLogs.createdAt)),
  ]);
  const notes = groupMap(logs.map((l) => ({ id: l.id!, at: l.at.getTime(), units: (l.diff as { units?: Record<string, string> } | null)?.units ?? {} })), (l) => l.id);
  const earliest = (list: readonly number[]) => (list.length ? Math.min(...list) : null);

  const known = new Map(ids.map((id) => {
    const p = found.get(id);
    // 签收那一条；「已签收」以后又写了「运输中」之类的不管，承运商常在签收后补别的
    const signed = p?.track.filter((e) => mapProviderStatusToStage(e.text) === "delivered").at(-1)?.at ?? null;
    const hand = p?.hand.at(-1);
    // 标过又撤销、改回运输中的：在那以前记的都不作数
    const undone = p?.hand.filter((e) => !e.done).at(-1)?.saved ?? 0;
    // 填错的单号写过签收，改对以后那天不作数（lastTrack.ts 的 dropOtherArrival 清掉的，不能又找回来）
    const good = (iso: string) => !p?.foreign.has(Date.parse(iso));
    const mine: Note[] = (notes.get(id) ?? []).filter((x) => x.at > undone).map((x) => ({ at: x.at, units: Object.fromEntries(Object.entries(x.units).filter(([, iso]) => good(iso))) }));
    const others = earliest((seated.get(id) ?? []).map((d) => d.getTime())) ?? mine.map((x) => earliest(Object.values(x.units).map((iso) => Date.parse(iso)))).find((x) => x != null) ?? null;
    const latest = last.get(id)?.lastEventAt;
    return [id, { mine, changed: p?.numberedAt ?? 0, day: signed ?? (hand?.done ? hand.at : null) ?? others ?? (latest ? Date.parse(latest) : null), touched: p?.touched ?? null }] as const;
  }));
  return (packageId, unitId) => {
    const p = known.get(packageId);
    const own = unitId ? p?.mine.find((x) => x.at > p.changed && x.units[unitId])?.units[unitId] : undefined;
    const day = own ? Date.parse(own) : p?.day;
    return { day: day == null ? null : new Date(day), touched: p?.touched ?? null };
  };
}
