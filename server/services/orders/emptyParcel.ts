/**
 * 发货信带来一个新单号：这一单里有「待填单号」的包裹，就填进去，不再多建一个（v3.11.0）。
 * 写着前一段旧单号的信，说的是原来那个包裹，也不另建。
 * 选哪个见 shared/domain/mailParcels.ts 的 emptyBoxFor；这里只管读出来。人分好的商品不动。
 */
import { and, asc, eq, inArray, ne } from "drizzle-orm";
import type { MailLine } from "../../../shared/domain/mailItems.ts";
import { emptyBoxFor, type EmptyBox } from "../../../shared/domain/mailParcels.ts";
import { carrierKey } from "../../../shared/domain/names.ts";
import { foldRepeats } from "../../../shared/domain/stock.ts";
import type { AppDb } from "../../db/client.ts";
import { consolidationPackages, orderItems, orderPackages, packageLegs, packages } from "../../db/schema.ts";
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

/** 等单号的几个包裹和这一单的商品，emptyBoxFor 照它们选。这个单号是哪个包裹前一段用过的，不是新的包裹，一个都不列。 */
export async function emptyBoxes(db: AppDb, orderId: string, mail: { trackingNo: string; carrier?: string }) {
  const waiting = await waitingParcels(db, orderId);
  const used = waiting.length ? await db.select({ no: packageLegs.trackingNo }).from(packageLegs).innerJoin(orderPackages, eq(orderPackages.packageId, packageLegs.packageId)).where(eq(orderPackages.orderId, orderId)) : [];
  if (!waiting.length || used.some((l) => trackingText(l.no) === trackingText(mail.trackingNo))) return { own: [], empties: [] };
  const items = await db.select().from(orderItems).where(eq(orderItems.orderId, orderId)).orderBy(asc(orderItems.id));
  const carrier = carrierKey(await savedCarrier(db, mail.carrier, mail.trackingNo));
  const rows = await withBoxes(db, items);
  const boxesOf = new Map(rows.map((r) => [r.id, r.boxes]));
  return { own: foldRepeats(rows), empties: waiting.map((p): EmptyBox => ({
    id: p.id,
    fits: !carrier || !p.carrier?.trim() || carrierKey(p.carrier) === carrier,
    has: (list) => list.flatMap((r) => [r.id, ...r.repeats]).flatMap((id) => boxesOf.get(id) ?? []).reduce((n, b) => n + (b.packageId === p.id ? b.quantity : 0), 0),
  })) };
}

/** 填进哪个包裹；没有合适的返回空的。要在锁着这一单的事务里调。 */
export async function emptyParcelFor(db: AppDb, orderId: string, mail: { trackingNo: string; carrier?: string; items: readonly MailLine[] }): Promise<string | undefined> {
  const { own, empties } = await emptyBoxes(db, orderId, mail);
  return emptyBoxFor(own, empties, mail.items);
}
