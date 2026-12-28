/** 一单里几样商品的先后（order_items.seq，v3.13）。 */
import { sql } from "drizzle-orm";
import type { AppDb } from "./client.ts";
import { orderItems } from "./schema.ts";

/** 给人看的先后：先填的在前。`.orderBy(...itemOrder)` */
export const itemOrder = [orderItems.seq, orderItems.id] as const;

/**
 * 照存着的数写回商品行以后（导入台账、从最近删除恢复）调一次：以后新加的排在它们后面。
 * 导进空库时库自己的计数还在开头，不推上去，再补一样商品会跑到最前面。
 */
export async function keepItemSeqAhead(db: Pick<AppDb, "execute">): Promise<void> {
  await db.execute(sql`SELECT setval(pg_get_serial_sequence('order_items', 'seq'), greatest(nextval(pg_get_serial_sequence('order_items', 'seq')), (SELECT max(seq) FROM order_items)))`);
}
