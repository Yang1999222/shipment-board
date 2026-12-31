/**
 * 我的转运 · 添加包裹（v2.16.0，Stitch「我的转运 · 添加包裹」）。
 *
 * 只要物流单号就能开始追踪：
 * - 单号已经在台账里（包裹或任一段的单号）→ 不新建，返回那个包裹，让页面提示「这票包裹已在追踪中」。
 * - 选了已有订单 → 把包裹挂到那一单（商品图沿用那一单的）。那一单有一个在等单号的包裹，就填进它（addByHand.ts）。
 * - 没选订单 → 新建一单：平台 = 采购来源（没填写「本地录入」），填了几样商品就建几行（v3.13.0）。
 * - 选了转运商 → 记成手动指定，同时记仓库；「暂不确定」就交给自动识别。
 * - v2.28.0 复用商品信息：每样的 reuseImageId = 复制那张商品图给它；savePreset = 存为常用商品。
 */
import { asc, eq } from "drizzle-orm";
import { guessCarrier, normalizeTrackingNo } from "../../shared/domain/tracking.ts";
import type { AppDb } from "../db/client.ts";
import { orderItems, orderPackages, orders, packageLegs, packages } from "../db/schema.ts";
import { groupMap } from "../../shared/domain/groupMap.ts";
import { MAX_PACKAGE_GOODS } from "../../shared/domain/parcels.ts";
import { nameKey } from "../../shared/domain/stock.ts";
import { currentActor } from "../identity.ts";
import { isForwarderId, setPackageForwarding, type ForwarderId } from "./forwarding.ts";
import { addNumbered } from "./orders/addByHand.ts";
import { createOrder } from "./orders/writes.ts";
import { copyProductImage, MAX_PRESETS, savePreset } from "./productReuse.ts";

export type AddPackageInput = {
  trackingNo?: unknown;
  /** null / "" = 暂不确定（自动识别） */
  forwarder?: unknown;
  warehouse?: unknown;
  /** 几样商品（v3.13.0）：[{ name, quantity, reuseImageId }]，返回的 orderItemIds 和它一一对应 */
  items?: unknown;
  /** 只有一样时的老写法，有 items 就不看 */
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
  | { ok: true; orderId: string; packageId: string; orderItemId: string | null; /** 和 items 一一对应 */ orderItemIds: string[]; linked: boolean; /** 填进了那一单原来等单号的包裹 */ filled?: boolean; imageId?: string | null; presetSaved?: boolean }
  | { ok: false; code: "invalid_field"; field: string; message: string; /** 那一单有几个在等单号的，要打开它自己填 */ orderId?: string; packageId?: string }
  | { ok: false; code: "exists"; message: string; packageId: string; orderId: string | null }
  | { ok: false; code: "order_not_found"; message: string };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function text(v: unknown, max: number): string {
  return typeof v === "string" ? v.trim().slice(0, max) : "";
}

/** line：建在第几行。同名的写了两遍合成一行：分成两行，库存会当成记重复了，少算几件（新增订单也是这样合） */
type Goods = { name: string; quantity: number; reuseImageId: string; line: number };

/** 要建哪几样商品；说不清的返回哪里不对。 */
function goodsOf(input: AddPackageInput): Goods[] | string {
  if (input.items == null) {
    const name = text(input.productName, 300);
    return name ? [{ name, quantity: 1, reuseImageId: text(input.reuseImageId, 40), line: 0 }] : [];
  }
  if (!Array.isArray(input.items)) return "items 要是一组商品";
  if (input.items.length > MAX_PACKAGE_GOODS) return `一次最多填 ${MAX_PACKAGE_GOODS} 样商品`;
  const out: Goods[] = [];
  const keys: string[] = [];
  for (const [i, raw] of (input.items as unknown[]).entries()) {
    const g = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
    const name = text(g.name, 300);
    if (!name) return `第 ${i + 1} 样还没写名称`;
    const quantity = g.quantity == null ? 1 : Number(g.quantity);
    if (!Number.isInteger(quantity) || quantity < 1 || quantity > 9999) return `第 ${i + 1} 样的数量要是 1 到 9999 的整数`;
    const key = nameKey(name);
    if (!keys.includes(key)) keys.push(key);
    out.push({ name, quantity, reuseImageId: text(g.reuseImageId, 40), line: keys.indexOf(key) });
  }
  return out;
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
  const goods = goodsOf(input);
  if (typeof goods === "string") return { ok: false, code: "invalid_field", field: "items", message: goods };
  const orderIdIn = text(input.orderId, 40);
  if (orderIdIn && !UUID.test(orderIdIn)) return { ok: false, code: "order_not_found", message: "找不到要关联的订单" };

  const existing = await findPackageByTracking(db, trackingNo);
  if (existing) {
    return { ok: false, code: "exists", message: "这票包裹已在追踪中", packageId: existing.packageId, orderId: existing.orderId };
  }

  const carrier = guessCarrier(trackingNo)?.name;
  const lines = [...groupMap(goods, (g) => g.line).values()].map((same) => ({ name: same[0]!.name, quantity: same.reduce((n, g) => n + g.quantity, 0) }));
  let orderId: string;
  let packageId: string;
  let linked = false;
  let filled = false;

  if (orderIdIn) {
    const [order] = await db.select({ id: orders.id }).from(orders).where(eq(orders.id, orderIdIn));
    if (!order) return { ok: false, code: "order_not_found", message: "找不到要关联的订单" };
    const added = await addNumbered(db, order.id, { trackingNo, carrier });
    if (!added.ok) return { ok: false, code: "invalid_field", field: "trackingNo", message: added.message, ...added.open };
    orderId = order.id;
    packageId = added.pkg.id;
    linked = true;
    filled = added.filled;
  } else {
    const created = await createOrder(db, {
      platform: text(input.platform, 80) || "本地录入",
      items: lines.length ? lines : undefined,
      notes: lines.map((l) => l.name).join("；").slice(0, 300) || undefined,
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

  // 新建的单：图各挂到自己那一样；关联已有订单：不挂（沿用那一单的图）。编号从小到大就是填的先后（orders/itemIds.ts）
  const rows = linked || !goods.length ? [] : await db.select({ id: orderItems.id }).from(orderItems).where(eq(orderItems.orderId, orderId)).orderBy(asc(orderItems.id));
  const orderItemIds = linked ? [] : goods.map((g) => rows[g.line]!.id);
  let imageId: string | null = null;
  let presetSaved = false;
  if (!linked) {
    for (const [i, g] of goods.entries()) {
      // 同名的几样用了同一张图的，只放一张
      if (goods.findIndex((x) => x.line === g.line && x.reuseImageId === g.reuseImageId) < i) continue;
      if (UUID.test(g.reuseImageId)) imageId = (await copyProductImage(db, g.reuseImageId, { orderId, orderItemId: orderItemIds[i]! })) ?? imageId;
    }
    // 倒着存：填在前面的算最近用的，超过上限先挤掉后面的
    for (const g of input.savePreset === true ? goods.slice(0, MAX_PRESETS).reverse() : []) {
      if ((await savePreset(db, { name: g.name, platform: input.platform, forwarder, warehouse: forwarder ? input.warehouse : null })).ok) presetSaved = true;
    }
  }
  return { ok: true, orderId, packageId, orderItemId: orderItemIds[0] ?? null, orderItemIds, linked, ...(filled ? { filled } : {}), imageId, presetSaved };
}
