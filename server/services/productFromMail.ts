/**
 * Recover full product titles from linked / matching mail source bodies.
 * Amazon subjects often truncate with “…”, while the body still has `* Full Name`.
 */
import { and, desc, eq, ne, or, sql } from "drizzle-orm";
import {
  extractMail,
  preferFullerProductName,
} from "../../src/domain/extract.ts";
import { isPlausibleItemName } from "../../src/lib/displayName.ts";
import { sameItem } from "../../shared/domain/mailItems.ts";
import { cleanOrderNo } from "../../shared/domain/orderNo.ts";
import { isSameOrder } from "../../shared/domain/sameOrder.ts";
import type { AppDb } from "../db/client.ts";
import { orderItems, orders, sourceRecords } from "../db/schema.ts";
import { maybeSameNo } from "./orders/roughMatch.ts";

function asText(value: unknown): string {
  return String(value || "").trim();
}

export async function findMailSourcesForOrder(
  db: AppDb,
  order: { id: string; orderNo?: string | null; notes?: string | null },
) {
  const orderNo = cleanOrderNo(order.orderNo);
  if (!orderNo) return [];

  // Prefer exact order-no hits in subject/body; limit scan for personal mailbox size.
  const rows = await db
    .select()
    .from(sourceRecords)
    .where(
      or(
        // strpos 比 like '%…%' 快三四倍，每封信、每次开详情都要找一遍
        sql`strpos(${sourceRecords.rawText}, ${orderNo}) > 0`,
        sql`strpos(${sourceRecords.subject}, ${orderNo}) > 0`,
      ),
    )
    .orderBy(desc(sourceRecords.receivedAt))
    .limit(20);
  return rows;
}

export async function resolveFullProductFromMail(
  db: AppDb,
  order: { id: string; orderNo?: string | null; notes?: string | null },
): Promise<string | null> {
  const sources = await findMailSourcesForOrder(db, order);
  let best: string | undefined;
  for (const src of sources) {
    const extracted = extractMail({
      subject: src.subject,
      from: src.sender,
      linkHosts: src.linkHosts,
      bodyText: src.rawText,
    });
    best =
      preferFullerProductName(best, extracted.itemName) ||
      best ||
      extracted.itemName ||
      undefined;
  }
  if (best && isPlausibleItemName(best)) return best;
  return null;
}

/**
 * If mail bodies hold a fuller product title than notes/items, persist it so
 * 订单备注 can show the complete name.
 */
export async function enrichOrderProductFromMail(db: AppDb, orderId: string) {
  const [order] = await db.select().from(orders).where(eq(orders.id, orderId));
  if (!order) return { updated: false as const, product: null };

  const locks =
    order.fieldLocks && typeof order.fieldLocks === "object"
      ? (order.fieldLocks as Record<string, { locked?: boolean }>)
      : {};
  const notesLocked = Boolean(locks.notes?.locked);

  const items = await db
    .select()
    .from(orderItems)
    .where(eq(orderItems.orderId, orderId));
  const current =
    preferFullerProductName(
      items[0]?.name,
      order.notes,
    ) || asText(items[0]?.name) || asText(order.notes) || "";

  const fromMail = await resolveFullProductFromMail(db, order);
  const next = preferFullerProductName(current, fromMail) || fromMail || current;
  if (!next || next === current) {
    return { updated: false as const, product: next || null };
  }
  // 同一个订单号还有别的单：信里的商品可能是另一张的，不是同一样就不改名
  if (!sameItem(current, next)) {
    const others = await db.select({ orderNo: orders.orderNo, platform: orders.platform, accountKey: orders.accountKey }).from(orders).where(and(maybeSameNo(orders.orderNo, order.orderNo), ne(orders.id, orderId)));
    if (others.some((o) => isSameOrder(order, o))) return { updated: false as const, product: current || null };
  }

  // Always ensure an order_items row carries the full title.
  const hasExact = items.some((it) => asText(it.name) === next);
  if (!hasExact) {
    if (items[0]) {
      await db
        .update(orderItems)
        .set({ name: next })
        .where(eq(orderItems.id, items[0].id));
    } else {
      await db.insert(orderItems).values({
        orderId,
        name: next,
        quantity: 1,
      });
    }
  }

  if (!notesLocked) {
    const notes = asText(order.notes);
    const shouldReplaceNotes =
      !notes ||
      notes === current ||
      preferFullerProductName(notes, next) === next;
    if (shouldReplaceNotes && notes !== next) {
      await db
        .update(orders)
        .set({ notes: next, updatedAt: new Date() })
        .where(eq(orders.id, orderId));
    }
  }

  return { updated: true as const, product: next };
}
