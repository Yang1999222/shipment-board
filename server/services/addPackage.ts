/**
 * 我的转运 · 添加包裹（v2.16.0，Stitch「我的转运 · 添加包裹」）。
 *
 * 只要物流单号就能开始追踪：
 * - 单号已经在台账里（包裹或任一段的单号）→ 不新建，返回那个包裹，让页面提示「这票包裹已在追踪中」。
 * - 选了已有订单 → 把包裹挂到那一单（商品图沿用那一单的）。那一单有一个在等单号的包裹，就填进它（addByHand.ts）。
 * - 没选订单 → 新建一单：平台 = 采购来源（没填写「本地录入」），商品名填了就建一个商品行。
 * - 选了转运商 → 记成手动指定，同时记仓库；「暂不确定」就交给自动识别。
 * - v2.28.0 复用商品信息：reuseImageId = 复制那张商品图给新商品行；savePreset = 存为常用商品。
 */
import { and, eq } from "drizzle-orm";
import { guessCarrier, normalizeTrackingNo } from "../../shared/domain/tracking.ts";
import type { AppDb } from "../db/client.ts";
import { orderItems, orderPackages, orders, packageLegs, packages } from "../db/schema.ts";
import { currentActor } from "../identity.ts";
import { isForwarderId, setPackageForwarding, type ForwarderId } from "./forwarding.ts";
import { addNumbered } from "./orders/addByHand.ts";
import { createOrder } from "./orders/writes.ts";
import { copyProductImage, savePreset } from "./productReuse.ts";

export type AddPackageInput = {
  trackingNo?: unknown;
  /** null / "" = 暂不确定（自动识别） */
  forwarder?: unknown;
  warehouse?: unknown;
  productName?: unknown;
  platform?: unknown;
  /** 挂到这一单（订单 id） */
  orderId?: unknown;
  /** v2.28.0 复用历史商品的图（media_images.id） */
  reuseImageId?: unknown;
  /** v2.28.0 存为常用商品 */
  savePreset?: unknown;
};

export type AddPackageResult =
  | { ok: true; orderId: string; packageId: string; orderItemId: string | null; linked: boolean; /** 填进了那一单原来等单号的包裹 */ filled?: boolean; imageId?: string | null; presetSaved?: boolean }
  | { ok: false; code: "invalid_field"; field: string; message: string }
  | { ok: false; code: "exists"; message: string; packageId: string; orderId: string | null }
  | { ok: false; code: "order_not_found"; message: string };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function text(v: unknown, max: number): string {
  return typeof v === "string" ? v.trim().slice(0, max) : "";
}

/** 这个单号已经在哪个包裹上（包裹本身的单号，或任一段的单号）。 */
export async function findPackageByTracking(db: AppDb, trackingNo: string): Promise<{ packageId: string; orderId: string | null } | null> {
  const [hit] = await db
    .select({ id: packages.id })
    .from(packages)
    .where(eq(packages.trackingNo, trackingNo))
    .limit(1);
  let packageId = hit?.id;
  if (!packageId) {
    const [leg] = await db
      .select({ id: packageLegs.packageId })
      .from(packageLegs)
      .where(eq(packageLegs.trackingNo, trackingNo))
      .limit(1);
    packageId = leg?.id;
  }
  if (!packageId) return null;
  const [link] = await db
    .select({ orderId: orderPackages.orderId })
    .from(orderPackages)
    .where(eq(orderPackages.packageId, packageId))
    .limit(1);
  return { packageId, orderId: link?.orderId ?? null };
}

export async function addTrackedPackage(db: AppDb, input: AddPackageInput): Promise<AddPackageResult> {
  const raw = text(input.trackingNo, 80);
  const trackingNo = normalizeTrackingNo(raw);
  if (!trackingNo) return { ok: false, code: "invalid_field", field: "trackingNo", message: "请填写物流单号" };
  if (!/^[A-Z0-9][A-Z0-9-]{3,}$/.test(trackingNo)) {
    return { ok: false, code: "invalid_field", field: "trackingNo", message: "物流单号只能是字母、数字和横线，至少 4 位" };
  }
  const fw = input.forwarder === null || input.forwarder === undefined || input.forwarder === "" ? null : input.forwarder;
  if (fw !== null && !isForwarderId(fw)) return { ok: false, code: "invalid_field", field: "forwarder", message: "不认识这个转运商" };
  const forwarder = fw as ForwarderId | null;
  for (const f of ["warehouse", "productName", "platform", "orderId", "reuseImageId"] as const) {
    if (input[f] != null && typeof input[f] !== "string") return { ok: false, code: "invalid_field", field: f, message: `${f} 要是文字` };
  }
  const orderIdIn = text(input.orderId, 40);
  if (orderIdIn && !UUID.test(orderIdIn)) return { ok: false, code: "order_not_found", message: "找不到要关联的订单" };

  const existing = await findPackageByTracking(db, trackingNo);
  if (existing) {
    return { ok: false, code: "exists", message: "这票包裹已在追踪中", packageId: existing.packageId, orderId: existing.orderId };
  }

  const carrier = guessCarrier(trackingNo)?.name;
  const productName = text(input.productName, 300);
  let orderId: string;
  let packageId: string;
  let linked = false;
  let filled = false;

  if (orderIdIn) {
    const [order] = await db.select({ id: orders.id }).from(orders).where(eq(orders.id, orderIdIn));
    if (!order) return { ok: false, code: "order_not_found", message: "找不到要关联的订单" };
    const added = await addNumbered(db, order.id, { trackingNo, carrier });
    if (!added.ok) return { ok: false, code: "invalid_field", field: "trackingNo", message: added.message };
    orderId = order.id;
    packageId = added.pkg.id;
    linked = true;
    filled = added.filled;
  } else {
    const created = await createOrder(db, {
      platform: text(input.platform, 80) || "本地录入",
      items: productName ? [{ name: productName, quantity: 1 }] : undefined,
      notes: productName || undefined,
      package: { trackingNo, carrier },
      actor: currentActor(),
    });
    if (created.conflict || !created.order || !created.package) {
      // 没有订单号就没有合并键，正常不会走到这里。
      return { ok: false, code: "invalid_field", field: "trackingNo", message: "没能建单，请到录入与运维里手动录入" };
    }
    orderId = created.order.id;
    packageId = created.package.id;
  }

  if (forwarder) await setPackageForwarding(db, packageId, { forwarder, warehouse: text(input.warehouse, 80) || null });

  // 新建的单：商品图挂到它唯一的商品行；关联已有订单：不挂（沿用那一单的图）。
  let orderItemId: string | null = null;
  if (!linked && productName) {
    const [item] = await db
      .select({ id: orderItems.id })
      .from(orderItems)
      .where(and(eq(orderItems.orderId, orderId), eq(orderItems.name, productName)))
      .limit(1);
    orderItemId = item?.id ?? null;
  }
  let imageId: string | null = null;
  const reuse = text(input.reuseImageId, 40);
  if (!linked && orderItemId && reuse && UUID.test(reuse)) {
    imageId = await copyProductImage(db, reuse, { orderId, orderItemId });
  }
  let presetSaved = false;
  if (!linked && productName && input.savePreset === true) {
    const p = await savePreset(db, {
      name: productName,
      platform: input.platform,
      forwarder,
      warehouse: forwarder ? input.warehouse : null,
    });
    presetSaved = p.ok;
  }
  return { ok: true, orderId, packageId, orderItemId, linked, ...(filled ? { filled } : {}), imageId, presetSaved };
}
