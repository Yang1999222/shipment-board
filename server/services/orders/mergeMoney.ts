/**
 * 同号的几张分几次合：前几次还有别的单共用这个号，人填的金额没补给谁（见 mergeFields.ts 的 shared），只留在最近删除里。
 * 最后一次合完、号不再共用了，从这里找回来；不找的话，来信会把金额填成信里的数。
 */
import { and, eq, inArray } from "drizzle-orm";
import type { AppDb } from "../../db/client.ts";
import { deletedShipments, type orders } from "../../db/schema.ts";
import type { Payload } from "../trash.ts";
import { MERGED } from "../trashState.ts";
import { type MergeDiff, mergedInto } from "./mergedInto.ts";
import { mergeFields, type MergedFields } from "./mergeFields.ts";
import { typedAmounts } from "./touched.ts";
import { asFieldLocks } from "./writes.ts";

type Order = typeof orders.$inferSelect;
/** top = 这次合的几张里的那一张，或者以前直接并进保留的单的那一张 */
type Left = { order: Order; top: string };

const moneyText = (o: Order) => `${Number(o.amount)}${o.currency ? ` ${o.currency}` : ""}`;

/**
 * 金额是从哪张补的（记进 order.merge，恢复了 with 里的哪张就退掉）。mergeFields 没补到、号又不再共用了，就去更早合掉的里找：
 * 只有一个数就补进 `f`，几个不同的数不猜，写进 `notes`。lateTop = 以前就并进保留的单的那一张，动了它带来的金额，要先恢复这次的才轮到它。
 */
export async function settlePaid(tx: AppDb, p: { keep: Order; dropIds: string[]; f: MergedFields; notes: string[]; shared: boolean }): Promise<{ paid: MergeDiff["amount"]; lateTop: string | null }> {
  const { keep, dropIds, f } = p;
  const payer = dropIds.find((d) => f.filledBy.get(d)?.includes("amount"));
  const none = { paid: payer ? { from: payer, with: [payer] } : null, lateTop: null };
  const now: Order = { ...keep, ...f.patch };
  if (p.shared || now.amount != null) return none;
  const late = await leftBehind(tx, [keep.id, ...dropIds]);
  const [one] = late;
  if (!one) return none;
  if (late.length > 1) {
    p.notes.push(`之前合掉的几张填过不同的金额（${late.map((x) => moneyText(x.order)).join("、")}），没有替你选，在订单里补上。`);
    return none;
  }
  const { id, amount, currency, fxRate, preDiscountAmount, fieldLocks } = one.order;
  // 别的都和现在一样，只差钱：照平常补字段的规矩走一遍
  const extra = mergeFields(now, [{ ...now, id, amount, currency, fxRate, preDiscountAmount, fieldLocks }], (o) => asFieldLocks(o.fieldLocks), new Set(), false);
  const fields = extra.filledBy.get(id)!;
  Object.assign(f.patch, extra.patch);
  f.filled.push(...extra.filled.filter((x) => !f.filled.includes(x)));
  f.differs.push(...extra.differs);
  const isNew = dropIds.includes(one.top);
  if (isNew) f.filledBy.set(one.top, [...(f.filledBy.get(one.top) ?? []), ...fields]);
  return { paid: fields.includes("amount") ? { from: id, with: isNew ? [one.top] : dropIds } : null, lateTop: isNew ? null : one.top };
}

/** 更早并进这几张里、还并着的单填过的金额，只要人填的；一样的只留一个。有金额的那张代表并在它里面的。 */
async function leftBehind(tx: AppDb, ids: readonly string[]): Promise<Left[]> {
  const inner = [...(await mergedInto(tx, ids)).values()].flatMap((m) => m.ids);
  if (!inner.length) return [];
  const rows = (await tx.select({ v: deletedShipments.payload }).from(deletedShipments).where(and(eq(deletedShipments.state, MERGED), inArray(deletedShipments.orderId, inner)))).map((r) => r.v as unknown as Payload);
  const into = new Map<string, Order[]>();
  for (const p of rows) {
    const order = p.orders?.[0] as unknown as Order | undefined;
    const keepId = p.merged?.[0]?.keepId;
    if (order && keepId) into.set(keepId, [...(into.get(keepId) ?? []), order]);
  }
  const paid = (id: string): Order[] => (into.get(id) ?? []).flatMap((o) => (o.amount != null ? [o] : paid(o.id)));
  const [keepId, ...dropIds] = ids;
  const found: Left[] = [
    ...(into.get(keepId!) ?? []).flatMap((o) => (o.amount != null ? [{ order: o, top: o.id }] : paid(o.id).map((order) => ({ order, top: o.id })))),
    ...dropIds.flatMap((top) => paid(top).map((order) => ({ order, top }))),
  ];
  const typed = await typedAmounts(tx, found.map((x) => x.order.id));
  return found.filter((x) => typed.has(x.order.id)).filter((x, i, l) => l.findIndex((y) => moneyText(y.order) === moneyText(x.order)) === i);
}
