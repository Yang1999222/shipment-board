/**
 * 批量表格导入（v2.14.0，录入与运维「批量表格导入」）。
 *
 * 浏览器把 CSV / XLSX 读成一行一个商品，这里按「平台 + 订单号」把行合成订单：
 * 每单建订单 + 商品行 + 包裹（不同的国际段单号各一个包裹）+ 转运商 / 仓库；
 * 有多个包裹时按行写商品分配。订单已在台账里（合并键重复）的不改，进核实队列。
 * 图片不在这里：浏览器拿到返回的商品行 / 包裹 id 后再逐张上传。
 */
import { and, eq } from "drizzle-orm";
import { sameOrderKey } from "../../shared/domain/sameOrder.ts";
import { checkOrderFields } from "../../src/domain/orderInput.ts";
import { platformKey } from "../../shared/domain/names.ts";
import type { AppDb } from "../db/client.ts";
import { orderItems } from "../db/schema.ts";
import { currentActor } from "../identity.ts";
import { replaceOrderAllocations } from "./allocations.ts";
import { detectForwarder, setPackageForwarding } from "./forwarding.ts";
import { linkPackage } from "./orders/packageOps.ts";
import { createOrder } from "./orders/writes.ts";
import { createReviewItem } from "./reviewItems.ts";

export const MAX_IMPORT_ROWS = 1000;

export type TableImportRow = {
  /** 表格里的行号（给人看的，从 2 开始） */
  row: number;
  orderNo?: string | null;
  platform?: string | null;
  orderedAt?: string | null;
  name: string;
  quantity?: number | null;
  /** 纯数字字符串；币种在 currency */
  unitPrice?: string | null;
  /** 这一行的金额（实付） */
  amount?: string | null;
  currency?: string | null;
  trackingNo?: string | null;
  carrier?: string | null;
  forwarder?: string | null;
  warehouse?: string | null;
};

export type TableImportResult = {
  row: number;
  status: "created" | "duplicate" | "error";
  orderId?: string;
  orderItemId?: string;
  packageId?: string;
  message?: string;
};

const DECIMAL = /^\d+(\.\d+)?$/;
const text = (v: unknown, max: number) => (typeof v === "string" ? v.replace(/[\p{Cc}]/gu, " ").trim().slice(0, max) : "");

/** 一行的问题；没问题返回 null。 */
export function checkRow(r: TableImportRow): string | null {
  if (!text(r.name, 300)) return "缺商品名";
  if (r.quantity != null && !(Number.isInteger(r.quantity) && r.quantity >= 1 && r.quantity <= 9999)) return "数量要是 1–9999 的整数";
  if (r.unitPrice && !DECIMAL.test(r.unitPrice)) return "单价不是数字";
  if (r.amount && !DECIMAL.test(r.amount)) return "金额不是数字";
  if (r.currency && !/^[A-Z]{3}$/.test(r.currency)) return "币种要写三位代码，如 USD";
  return null;
}

const add = (a: string, b: string) => (Math.round((Number(a) + Number(b)) * 10000) / 10000).toString();

export async function importTable(db: AppDb, rows: TableImportRow[]): Promise<TableImportResult[]> {
  const results: TableImportResult[] = [];
  const groups = new Map<string, TableImportRow[]>();
  for (const r of rows) {
    const bad = checkRow(r);
    if (bad) {
      results.push({ row: r.row, status: "error", message: bad });
      continue;
    }
    const orderNo = text(r.orderNo, 120);
    const platform = text(r.platform, 80);
    const key = orderNo ? sameOrderKey({ platform, orderNo }) || `${platformKey(platform)}\u0000${orderNo}` : `row:${r.row}`;
    const list = groups.get(key) || [];
    list.push(r);
    groups.set(key, list);
  }

  for (const list of groups.values()) {
    const first = list[0]!;
    const fail = (message: string) => {
      for (const r of list) results.push({ row: r.row, status: "error", message });
    };
    const currency = list.map((r) => r.currency).find(Boolean) || null;
    if (list.some((r) => r.currency && r.currency !== currency)) {
      fail("同一单里的币种不一致");
      continue;
    }
    const lineTotal = (r: TableImportRow) =>
      r.amount || (r.unitPrice ? (Math.round(Number(r.unitPrice) * (r.quantity ?? 1) * 10000) / 10000).toString() : null);
    const totals = list.map(lineTotal);
    const amount = totals.every(Boolean) ? totals.reduce((a, b) => add(a!, b!), "0") : null;
    const orderedAt = list.map((r) => text(r.orderedAt, 40)).find(Boolean) || null;
    const fields = checkOrderFields({
      ...(orderedAt ? { orderedAt } : {}),
      ...(amount ? { amount } : {}),
      ...(currency ? { currency } : {}),
    });
    if (!fields.ok) {
      fail(fields.message);
      continue;
    }

    const tracks: string[] = [];
    for (const r of list) {
      const t = text(r.trackingNo, 80);
      if (t && !tracks.includes(t)) tracks.push(t);
    }
    const carrierOf = (t: string) => text(list.find((r) => text(r.trackingNo, 80) === t)?.carrier, 80) || undefined;
    const platform = list.map((r) => text(r.platform, 80)).find(Boolean) || "表格导入";
    const orderNo = text(first.orderNo, 120) || undefined;
    const items = list.map((r) => ({
      name: text(r.name, 300),
      quantity: r.quantity ?? 1,
      unitPrice:
        r.unitPrice ||
        (r.amount && (r.quantity ?? 1) > 0 ? (Math.round((Number(r.amount) / (r.quantity ?? 1)) * 10000) / 10000).toString() : undefined),
    }));

    let created;
    try {
      created = await createOrder(db, {
        platform,
        orderNo,
        orderedAt: fields.orderedAt ?? undefined,
        currency: fields.currency ?? undefined,
        amount: fields.amount ?? undefined,
        items,
        package: tracks[0] ? { trackingNo: tracks[0], carrier: carrierOf(tracks[0]) } : undefined,
        actor: currentActor(),
      });
    } catch (e) {
      fail(`建单失败：${(e as Error).message}`);
      continue;
    }
    if (created.conflict) {
      const existingId = created.conflict === "duplicate_merge_key" ? created.existing?.id : undefined;
      await createReviewItem(db, {
        reason: created.conflict,
        candidates:
          created.conflict === "duplicate_merge_key"
            ? created.existing
              ? [{ id: created.existing.id, mergeKey: created.existing.mergeKey }]
              : []
            : (created.existingIds || []).map((id) => ({ id })),
        proposed: { source: "table_import", platform, orderNo, items, trackingNos: tracks },
        actor: currentActor(),
      });
      for (const r of list) results.push({ row: r.row, status: "duplicate", orderId: existingId, message: "台账里已有这一单，已进核实队列" });
      continue;
    }

    const orderId = created.order!.id;
    const packageIds = new Map<string, string>();
    if (tracks[0] && created.package) packageIds.set(tracks[0], created.package.id);
    for (const t of tracks.slice(1)) {
      try {
        const pkg = (await linkPackage(db, orderId, { trackingNo: t, carrier: carrierOf(t), linkSource: "import" })) as { id: string };
        packageIds.set(t, pkg.id);
      } catch {
        /* 单号和别的单冲突之类：这一行就没有包裹，图片照样挂在订单上 */
      }
    }

    // 转运商 / 仓库：每个包裹用它第一行写的。
    for (const [t, pkgId] of packageIds) {
      const r = list.find((x) => text(x.trackingNo, 80) === t && (text(x.forwarder, 80) || text(x.warehouse, 80)));
      if (!r) continue;
      const fwText = text(r.forwarder, 80);
      const forwarder = detectForwarder(fwText) || (fwText ? "other" : null);
      const warehouse = text(r.warehouse, 80) || (forwarder === "other" ? fwText : "") || null;
      await setPackageForwarding(db, pkgId, { forwarder, warehouse });
    }

    // 商品行 id：按名字 + 数量依次对上。
    const rowsInDb = await db
      .select({ id: orderItems.id, name: orderItems.name, quantity: orderItems.quantity })
      .from(orderItems)
      .where(and(eq(orderItems.orderId, orderId)));
    const used = new Set<string>();
    const itemIdOf = list.map((_, i) => {
      const want = items[i]!;
      const hit = rowsInDb.find((x) => !used.has(x.id) && x.name === want.name && x.quantity === want.quantity);
      if (hit) used.add(hit.id);
      return hit?.id;
    });

    if (packageIds.size > 1) {
      const allocations = list
        .map((r, i) => ({ orderItemId: itemIdOf[i], packageId: packageIds.get(text(r.trackingNo, 80)), quantity: items[i]!.quantity }))
        .filter((a): a is { orderItemId: string; packageId: string; quantity: number } => Boolean(a.orderItemId && a.packageId));
      if (allocations.length) {
        try {
          await replaceOrderAllocations(db, orderId, { allocations, actor: currentActor() });
        } catch {
          /* 分配不合规（比如有一行没单号）：留给「商品分配」手动处理 */
        }
      }
    }

    list.forEach((r, i) =>
      results.push({
        row: r.row,
        status: "created",
        orderId,
        orderItemId: itemIdOf[i],
        packageId: packageIds.get(text(r.trackingNo, 80)) || (packageIds.size === 1 ? [...packageIds.values()][0] : undefined),
      }),
    );
  }
  return results.sort((a, b) => a.row - b.row);
}
