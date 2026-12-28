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
 */
import { and, desc, eq, inArray } from "drizzle-orm";
import { groupMap } from "../../../shared/domain/groupMap.ts";
import { mapProviderStatusToStage } from "../../../src/domain/status.ts";
import type { AppDb } from "../../db/client.ts";
import { auditLogs, packages } from "../../db/schema.ts";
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
