/**
 * v3.15 一封信把单子改成了什么样：处理前后各看一眼，记下哪里不一样。
 * 「认错了」的时候拿出来给人看，由人决定改不改回。记在这封信的 process_result.changed 里。
 */
import { AsyncLocalStorage } from "node:async_hooks";
import { eq, inArray, sql } from "drizzle-orm";
import { shownNote } from "../../../shared/domain/orderNote.ts";
import type { AppDb } from "../../db/client.ts";
import { orderItems, orderPackages, orders, packages, sourceRecords } from "../../db/schema.ts";

type Item = { name: string; quantity: number; unitPrice: string | null; cancelled: boolean };
type Box = { no: string; carrier: string; stage: string };
type Snap = { fields: Record<string, string>; items: Map<string, Item>; boxes: Map<string, Box> };
export type OrderChange = { orderId: string; lines: string[] };

const watching = new AsyncLocalStorage<Map<string, Snap | null>>();

const STAGE: Record<string, string> = { pending_ship: "待发货", in_transit: "运输中", awaiting_pickup: "待取件", delivered: "已签收", cancelled: "已取消", unknown: "没有物流" };
const num = (v: string | null) => (v == null ? "" : String(Number(v)));

async function snap(db: AppDb, orderId: string): Promise<Snap | null> {
  const [o] = await db.select().from(orders).where(eq(orders.id, orderId));
  if (!o) return null;
  const items = await db.select().from(orderItems).where(eq(orderItems.orderId, orderId));
  const boxes = await db.select({ id: packages.id, no: packages.trackingNo, carrier: packages.carrier, stage: packages.stage }).from(orderPackages).innerJoin(packages, eq(packages.id, orderPackages.packageId)).where(eq(orderPackages.orderId, orderId));
  return {
    fields: {
      状态: o.status ?? "",
      实付: o.amount == null ? "" : `${num(o.amount)} ${o.currency ?? ""}`.trim(),
      下单日期: o.orderedAt ? new Date(new Date(o.orderedAt).getTime() + 8 * 3_600_000).toISOString().slice(0, 10) : "",
      预计到货: o.expectedDeliveryDate ?? "",
      备注: shownNote(o.notes) ?? "",
    },
    items: new Map(items.map((i) => [i.id, { name: i.name, quantity: i.quantity, unitPrice: i.unitPrice, cancelled: i.cancelled }])),
    boxes: new Map(boxes.map((b) => [b.id, { no: b.no?.trim() ?? "", carrier: b.carrier?.trim() ?? "", stage: b.stage }])),
  };
}

const was = (a: string, b: string) => `${a || "空着"} → ${b || "空着"}`;
const boxText = (b: Box) => (b.no ? `单号 ${b.no}` : "还没有单号");

function compare(a: Snap, b: Snap): string[] {
  const out: string[] = [];
  for (const [k, v] of Object.entries(b.fields)) if (v !== a.fields[k]) out.push(`${k}：${was(a.fields[k]!, v)}`);
  for (const [id, i] of b.items) {
    const old = a.items.get(id);
    if (!old) {
      out.push(`多了一样商品：${i.name} ×${i.quantity}`);
      continue;
    }
    if (old.name !== i.name) out.push(`商品名：${was(old.name, i.name)}`);
    if (old.quantity !== i.quantity) out.push(`${i.name} 的件数：${old.quantity} → ${i.quantity}`);
    if (num(old.unitPrice) !== num(i.unitPrice)) out.push(`${i.name} 的标价：${was(num(old.unitPrice), num(i.unitPrice))}`);
    if (old.cancelled !== i.cancelled) out.push(`${i.name}：${i.cancelled ? "改成了已取消" : "从已取消恢复了"}`);
  }
  for (const [id, i] of a.items) if (!b.items.has(id)) out.push(`少了一样商品：${i.name} ×${i.quantity}`);
  for (const [id, p] of b.boxes) {
    const old = a.boxes.get(id);
    if (!old) {
      out.push(`多了一个包裹：${boxText(p)}`);
      continue;
    }
    if (old.no !== p.no) out.push(`包裹的单号：${was(old.no, p.no)}`);
    if (old.carrier !== p.carrier) out.push(`包裹（${boxText(p)}）的承运商：${was(old.carrier, p.carrier)}`);
    if (old.stage !== p.stage) out.push(`包裹（${boxText(p)}）的物流：${was(STAGE[old.stage] ?? old.stage, STAGE[p.stage] ?? p.stage)}`);
  }
  for (const [id, p] of a.boxes) if (!b.boxes.has(id)) out.push(`少了一个包裹：${boxText(p)}`);
  return out;
}

/** `run` 里改到的单，都记下改之前的样子 */
export const watchOrders = <T>(run: () => Promise<T>): Promise<T> => watching.run(new Map(), run);

/** 要改这一单了：没在记的时候什么都不做 */
export async function noteBefore(db: AppDb, orderId: string): Promise<void> {
  const seen = watching.getStore();
  if (seen && !seen.has(orderId)) seen.set(orderId, await snap(db, orderId));
}

/** 改完了：和改之前比，记到这封信上。没改到东西的也记（空的），才分得清「没改」和「以前没记」。 */
export async function saveChanges(db: AppDb, sourceId: string): Promise<void> {
  const seen = watching.getStore();
  if (!seen?.size) return;
  const changed: OrderChange[] = [];
  for (const [orderId, before] of seen) {
    const now = before && (await snap(db, orderId));
    if (before && now) changed.push({ orderId, lines: compare(before, now).slice(0, 40).map((l) => l.slice(0, 300)) });
  }
  if (changed.length) await db.update(sourceRecords).set({ processResult: sql`coalesce(${sourceRecords.processResult}, '{}'::jsonb) || jsonb_build_object('changed', ${JSON.stringify(changed)}::jsonb)` }).where(inArray(sourceRecords.id, [sourceId]));
}

/** 这封信改过这一单什么；没记过的是 null */
export function changesOf(result: unknown, orderId: string): string[] | null {
  const list = (result as { changed?: unknown } | null)?.changed;
  const one = Array.isArray(list) ? (list as OrderChange[]).find((c) => c?.orderId === orderId) : undefined;
  return one && Array.isArray(one.lines) ? one.lines : null;
}
