/**
 * 发货信带来一个新单号：这一单里有「待填单号」的包裹，就填进去，不再多建一个（v3.11.0）。
 * 写着前一段旧单号的信，说的是原来那个包裹，也不另建。
 * 选哪个见 shared/domain/mailParcels.ts 的 seatFor；这里只管读出来。人分好的商品不动。
 */
import { and, asc, eq, inArray, ne } from "drizzle-orm";
import { countLines, rowIds } from "../../../shared/domain/mailCounts.ts";
import type { MailLine } from "../../../shared/domain/mailItems.ts";
import { seatFor, type EmptyBox } from "../../../shared/domain/mailParcels.ts";
import { carrierKey } from "../../../shared/domain/names.ts";
import { foldRepeats } from "../../../shared/domain/stock.ts";
import type { AppDb } from "../../db/client.ts";
import { consolidationPackages, costEntries, orderItems, orderPackages, packageForwarding, packageInbound, packageLegs, packages } from "../../db/schema.ts";
import { savedCarrier } from "../savedNames.ts";
import { withBoxes } from "./boxes.ts";
import { trackingText } from "./roughMatch.ts";

/** 这个单号是这一单哪个包裹用过的（包括前几段）；取消了的不算。 */
export async function parcelOnceNumbered(db: AppDb, orderId: string, trackingNo?: string): Promise<string | undefined> {
  const no = trackingText(trackingNo);
  if (!no) return undefined;
  const legs = await db.select({ id: packageLegs.packageId, no: packageLegs.trackingNo }).from(packageLegs).innerJoin(orderPackages, eq(orderPackages.packageId, packageLegs.packageId)).innerJoin(packages, eq(packages.id, packageLegs.packageId)).where(and(eq(orderPackages.orderId, orderId), ne(packages.stage, "cancelled"))).orderBy(asc(packages.createdAt), asc(packages.id));
  return legs.find((l) => trackingText(l.no) === no)?.id;
}

/** 这一单里等着填商家单号的包裹，先建的在前。签收了、取消了的不算；合箱、转运后面几段等着填的是转运商的单号，也不算。 */
export async function waitingParcels(db: AppDb, orderId: string): Promise<{ id: string; carrier: string | null; stage: string }[]> {
  const bare = (await db.select({ id: packages.id, no: packages.trackingNo, carrier: packages.carrier, stage: packages.stage }).from(orderPackages).innerJoin(packages, eq(packages.id, orderPackages.packageId)).where(eq(orderPackages.orderId, orderId)).orderBy(asc(orderPackages.createdAt), asc(packages.id)))
    .filter((p) => !p.no?.trim() && p.stage !== "delivered" && p.stage !== "cancelled");
  if (!bare.length) return [];
  const ids = bare.map((p) => p.id);
  const [legs, out] = await Promise.all([
    db.select({ packageId: packageLegs.packageId, box: packageLegs.consolidationId }).from(packageLegs).where(inArray(packageLegs.packageId, ids)),
    db.select({ id: consolidationPackages.packageId }).from(consolidationPackages).where(and(inArray(consolidationPackages.packageId, ids), eq(consolidationPackages.role, "outbound"))),
  ]);
  return bare.filter((p) => !out.some((o) => o.id === p.id) && legs.filter((l) => l.packageId === p.id).length < 2 && !legs.some((l) => l.packageId === p.id && l.box)).map(({ id, carrier, stage }) => ({ id, carrier, stage }));
}

/** 人在一个包裹上另外记的 */
export type Marks = { route: string | null; forwarder: string | null; warehouse: string | null; kg: string | null; at: Date | null; fees: { kind: string; amount: string; currency: string }[] };
/** 人在这几个包裹上另外记了什么：费用（先记的在前）、到货方式、转运商、入仓重量和时间。 */
export async function marksOn(db: AppDb, ids: string[]): Promise<Map<string, Marks>> {
  const [rows, fees] = await Promise.all([
    db.select({ id: packages.id, route: packages.route, forwarder: packageForwarding.forwarder, warehouse: packageForwarding.warehouse, kg: packageInbound.weightKg, at: packageInbound.inboundAt })
      .from(packages).leftJoin(packageForwarding, eq(packageForwarding.packageId, packages.id)).leftJoin(packageInbound, eq(packageInbound.packageId, packages.id)).where(inArray(packages.id, ids)),
    db.select({ id: costEntries.scopeId, kind: costEntries.kind, amount: costEntries.amount, currency: costEntries.currency }).from(costEntries).where(and(eq(costEntries.scopeType, "package"), inArray(costEntries.scopeId, ids))).orderBy(asc(costEntries.createdAt), asc(costEntries.id)),
  ]);
  return new Map(rows.map(({ id, ...mark }) => [id, { ...mark, fees: fees.filter((f) => f.id === id).map(({ id: _, ...f }) => f) }]));
}
/** 拿来比一不一样的 */
const marksKey = (m: Marks | undefined): string => (m ? JSON.stringify({ ...m, fees: m.fees.map((f) => `${f.kind} ${f.amount} ${f.currency}`).sort() }) : "");

/**
 * 等单号的几个包裹和这一单的商品，seatFor 照它们选。这个单号是哪个包裹前一段用过的，不是新的包裹，一个都不列。
 * 写着同一家快递的排前面；信里没写快递的，没写的排前面：填进写着别家的，以后就查不到轨迹。一样的，先建的在前。
 */
export async function emptyBoxes(db: AppDb, orderId: string, mail: { trackingNo: string; carrier?: string }) {
  const waiting = await waitingParcels(db, orderId);
  const used = waiting.length ? await db.select({ no: packageLegs.trackingNo }).from(packageLegs).innerJoin(orderPackages, eq(orderPackages.packageId, packageLegs.packageId)).where(eq(orderPackages.orderId, orderId)) : [];
  if (!waiting.length || used.some((l) => trackingText(l.no) === trackingText(mail.trackingNo))) return { own: [], empties: [] };
  const items = await db.select().from(orderItems).where(eq(orderItems.orderId, orderId)).orderBy(asc(orderItems.id));
  const carrier = carrierKey(await savedCarrier(db, mail.carrier, mail.trackingNo));
  const rows = await withBoxes(db, items);
  const boxesOf = new Map(rows.map((r) => [r.id, r.boxes]));
  const marks = waiting.length > 1 ? await marksOn(db, waiting.map((p) => p.id)) : new Map<string, Marks>();
  // 信里没写快递、这几个又都写着的：不是同一家的，分得出彼此
  const apart = !carrier && waiting.every((p) => p.carrier?.trim());
  const near = (p: { carrier: string | null }) => Number(carrierKey(p.carrier) !== carrier);
  return { own: foldRepeats(rows), empties: waiting.sort((a, b) => near(a) - near(b)).map((p): EmptyBox => ({
    id: p.id,
    fits: !carrier || !p.carrier?.trim() || carrierKey(p.carrier) === carrier,
    has: (list) => list.flatMap((r) => [r.id, ...r.repeats]).flatMap((id) => boxesOf.get(id) ?? []).reduce((n, b) => n + (b.packageId === p.id ? b.quantity : 0), 0),
    marks: `${marksKey(marks.get(p.id))}${apart ? carrierKey(p.carrier) : ""}`,
  })) };
}

type Numbered = { trackingNo: string; carrier?: string; items: readonly MailLine[] };

/** 带单号的信说的是哪个在等单号的包裹（seatFor）。要在锁着这一单的事务里调。 */
export async function emptySeatFor(db: AppDb, orderId: string, mail: Numbered): Promise<ReturnType<typeof seatFor>> {
  const { own, empties } = await emptyBoxes(db, orderId, mail);
  return seatFor(own, empties, mail.items);
}

/** 填进哪个包裹；没有合适的、说不准的，返回空的。 */
export const emptyParcelFor = async (db: AppDb, orderId: string, mail: Numbered): Promise<string | undefined> => (await emptySeatFor(db, orderId, mail)).id;

/**
 * 信里只写了哪家在送、没写单号：说的可能是这一单的哪几个包裹，最像的在前。都不像的返回空的，另建。
 * - 取消了的不算。这家在送的（前几段是这家也算）先，再是还不知道哪家的。
 * - 还没到的先，签收了的后。
 * - 信写了里面是哪几样、那个包裹里分好的商品一样都不是：是另一个。
 */
export async function parcelsByCarrier(db: AppDb, orderId: string, mail: { carrier: string; items: readonly MailLine[] }): Promise<{ id: string; stage: string }[]> {
  const live = await db.select({ id: packages.id, no: packages.trackingNo, carrier: packages.carrier, stage: packages.stage }).from(orderPackages).innerJoin(packages, eq(packages.id, orderPackages.packageId))
    .where(and(eq(orderPackages.orderId, orderId), ne(packages.stage, "cancelled"))).orderBy(asc(orderPackages.createdAt), asc(packages.id));
  if (!live.length) return [];
  const legs = await db.select({ packageId: packageLegs.packageId, carrier: packageLegs.carrier }).from(packageLegs).where(inArray(packageLegs.packageId, live.map((p) => p.id)));
  const key = carrierKey(mail.carrier);
  const same = live.filter((p) => carrierKey(p.carrier) === key || legs.some((l) => l.packageId === p.id && carrierKey(l.carrier) === key));
  const bare = live.filter((p) => !p.carrier?.trim() && !p.no?.trim() && !same.includes(p));
  const rows = mail.items.length ? await withBoxes(db, await db.select().from(orderItems).where(eq(orderItems.orderId, orderId)).orderBy(asc(orderItems.id))) : [];
  // 有一样认不准是哪行的，就不拿商品去分
  const hits = [...countLines(foldRepeats(rows), mail.items).values()];
  const said = new Set(hits.includes(null) ? [] : hits.flatMap((c) => rowIds(c!.rows)));
  const inside = (id: string) => rows.filter((r) => r.boxes.some((b) => b.packageId === id));
  const other = (id: string) => said.size > 0 && inside(id).length > 0 && !inside(id).some((r) => said.has(r.id));
  return [...same, ...bare].filter((p) => !other(p.id)).sort((a, b) => Number(a.stage === "delivered") - Number(b.stage === "delivered"));
}
