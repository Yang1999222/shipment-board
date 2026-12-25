/** mailIngest · 同一个订单号有几张单时，这封信说的是哪张。 */
import { and, eq, inArray } from "drizzle-orm";
import { sameItem } from "../../../shared/domain/mailItems.ts";
import { foldRepeats } from "../../../shared/domain/stock.ts";
import type { AppDb } from "../../db/client.ts";
import { orderItems, reviewItems } from "../../db/schema.ts";
import { trackingOwners, trackingText, type TrackingOwner } from "../orders.ts";
import { withBoxes } from "../orders/boxes.ts";

/** owners = 按快递单号认出来的（几张单共用一个包裹时有几条）；没有 = 按商品名认出来的。 */
export type Picked = { orderId: string; owners?: TrackingOwner[] };

/** 先看快递单号，再看商品名；只和其中一张对得上才算，认不出返回 null。`cancelling`：取消信，已经取消的那样也算数，不然同一封再来会轮到另一张。 */
export async function pickSameOrder(db: AppDb, orderIds: string[], mail: { trackingNo?: string; names: string[]; cancelling?: boolean }): Promise<Picked | null> {
  const owners = mail.trackingNo ? ((await trackingOwners(db, mail.trackingNo)).get(trackingText(mail.trackingNo)) ?? []).filter((o) => orderIds.includes(o.orderId)).sort((a, b) => orderIds.indexOf(a.orderId) - orderIds.indexOf(b.orderId)) : [];
  if (owners.length) return { orderId: owners[0]!.orderId, owners };
  if (!mail.names.length) return null;
  const items = await db.select({ orderId: orderItems.orderId, name: orderItems.name }).from(orderItems).where(and(inArray(orderItems.orderId, orderIds), mail.cancelling ? undefined : eq(orderItems.cancelled, false)));
  const hits = new Set(items.filter((i) => mail.names.some((n) => sameItem(i.name, n))).map((i) => i.orderId));
  return hits.size === 1 ? { orderId: [...hits][0]! } : null;
}

/** 确认信里的商品，这几张单加起来都记着、一件不少。 */
export async function listedIn(db: AppDb, orderIds: string[], lines: readonly { name: string; quantity: number }[]): Promise<boolean> {
  const rows = await withBoxes(db, await db.select().from(orderItems).where(and(inArray(orderItems.orderId, orderIds), eq(orderItems.cancelled, false))));
  const items = orderIds.flatMap((id) => foldRepeats(rows.filter((r) => r.orderId === id)));
  const pieces = (list: readonly { quantity: number }[]) => list.reduce((n, i) => n + i.quantity, 0);
  return lines.length > 0 && pieces(items) >= pieces(lines) && lines.every((l) => pieces(items.filter((i) => sameItem(i.name, l.name))) >= l.quantity);
}

/** 这封信已经在核实队列里等着的那一条：重新处理时接着用，不再加一条。 */
export async function openReviewOf(db: AppDb, sourceRecordId: string): Promise<string | undefined> {
  const [r] = await db.select({ id: reviewItems.id }).from(reviewItems).where(and(eq(reviewItems.sourceRecordId, sourceRecordId), eq(reviewItems.status, "open"))).limit(1);
  return r?.id;
}
