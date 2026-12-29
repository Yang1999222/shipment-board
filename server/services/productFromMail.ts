/**
 * Recover full product titles from linked / matching mail source bodies.
 * Amazon subjects often truncate with “…”, while the body still has `* Full Name`.
 */
import { and, desc, eq, inArray, ne, or, sql } from "drizzle-orm";
import {
  extractMail,
  preferFullerProductName,
} from "../../src/domain/extract.ts";
import { isPlausibleItemName } from "../../src/lib/displayName.ts";
import { isReturnMail, sameItem } from "../../shared/domain/mailItems.ts";
import { cleanOrderNo } from "../../shared/domain/orderNo.ts";
import { shownNote } from "../../shared/domain/orderNote.ts";
import { isSameOrder, isSplitPair } from "../../shared/domain/sameOrder.ts";
import { nameKey, repeatsOf } from "../../shared/domain/stock.ts";
import type { AppDb } from "../db/client.ts";
import { orderItems, orders, sourceRecords } from "../db/schema.ts";
import { mergedInto } from "./orders/mergedInto.ts";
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

async function resolveFullProductFromMail(
  db: AppDb,
  order: { id: string; orderNo?: string | null; notes?: string | null },
): Promise<{ best: string | null; /** 信里逐件列过的商品名 */ listed: string[] }> {
  const sources = await findMailSourcesForOrder(db, order);
  let best: string | undefined;
  const listed: string[] = [];
  for (const src of sources) {
    // 退货、退款、换货的信说的可能只是其中一样，名字也常写不全：不拿它改商品名
    if (isReturnMail(src.subject)) continue;
    const extracted = extractMail({
      subject: src.subject,
      from: src.sender,
      linkHosts: src.linkHosts,
      bodyText: src.rawText,
    });
    listed.push(...(extracted.items ?? []).map((i) => i.name));
    best =
      preferFullerProductName(best, extracted.itemName) ||
      best ||
      extracted.itemName ||
      undefined;
  }
  return { best: best && isPlausibleItemName(best) ? best : null, listed };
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
  const notes = asText(shownNote(order.notes));
  const current = preferFullerProductName(items[0]?.name, notes) || asText(items[0]?.name) || notes;

  const { best: fromMail, listed } = await resolveFullProductFromMail(db, order);
  const next = preferFullerProductName(current, fromMail) || fromMail || current;
  if (!next || next === current) {
    return { updated: false as const, product: next || null };
  }
  // 要改名的是哪一行：名字对得上的那行；单里只有一样的，就是它。有几样又都对不上，不知道是哪一样，不改
  const row = items.find((it) => sameItem(it.name, next)) ?? items[0];
  if (row && !sameItem(row.name, next) && new Set(items.map((it) => nameKey(it.name))).size > 1) return { updated: false as const, product: current || null };
  // 现在的名字是信里列过的一样商品，又和它不是同一样：是这一单的另一样，不能盖掉
  if (row && !sameItem(row.name, next) && listed.some((name) => sameItem(name, row.name))) return { updated: false as const, product: current || null };
  // 还并着别的单、同一个订单号还有别的单：信里的商品可能是另一张的，不是同一样就不改名
  if (!sameItem(current, next)) {
    if ((await mergedInto(db, [orderId])).has(orderId)) return { updated: false as const, product: current || null };
    const others = await db.select({ orderNo: orders.orderNo, platform: orders.platform, accountKey: orders.accountKey }).from(orders).where(and(maybeSameNo(orders.orderNo, order.orderNo), ne(orders.id, orderId)));
    if (others.some((o) => isSameOrder(order, o) || isSplitPair(order, o))) return { updated: false as const, product: current || null };
  }

  // Always ensure an order_items row carries the full title.
  const hasExact = items.some((it) => asText(it.name) === next);
  if (!hasExact) {
    if (row) {
      await db
        .update(orderItems)
        .set({ name: next })
        .where(inArray(orderItems.id, repeatsOf(items, row.id)));
    } else {
      await db.insert(orderItems).values({
        orderId,
        name: next,
        quantity: 1,
      });
    }
  }

  if (!notesLocked) {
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
