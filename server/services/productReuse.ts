/**
 * v2.28.0 添加包裹 · 复用商品信息（Stitch「添加包裹 · 复用商品信息」）。
 *
 * - 历史商品：台账里的商品行，同名（小写、空白合一）合成一条，记最近一次的采购来源、
 *   转运商、仓库、商品主图、日期，和一共用过几次。最近的排前面。
 * - 常用商品：添加包裹时勾「保存为常用商品」存下的（product_presets），按最近使用排，
 *   最多 8 个；图片和次数从历史里同名的那条取。
 * - 只复用商品图、商品名称、采购来源、仓库；物流单号和转运商不复用。
 */
import { desc, eq, inArray } from "drizzle-orm";
import { isPlaceholderPlatform, platformName } from "../../shared/domain/names.ts";
import type { AppDb } from "../db/client.ts";
import { mediaImages, orderItems, orderPackages, orders, packageForwarding, productPresets } from "../db/schema.ts";

export const MAX_PRESETS = 8;
/** 往回看多少个商品行（够覆盖常用的，又不至于每次读太多） */
const HISTORY_SCAN = 3000;
const MAX_HISTORY = 300;

export type ReuseProduct = {
  key: string;
  name: string;
  platform: string | null;
  forwarder: string | null;
  warehouse: string | null;
  imageId: string | null;
  lastUsedAt: string;
  uses: number;
};

export type ReusePreset = ReuseProduct & { id: string };

export function productNameKey(name: string): string {
  return name.normalize("NFKC").trim().replace(/\s+/g, " ").toLowerCase();
}

/** 占位写法不算平台 */
const realPlatform = (p: string | null) => (!p || isPlaceholderPlatform(p) ? null : platformName(p));

/** 台账里的历史商品（同名合并，最近的在前）。 */
export async function productHistory(db: AppDb): Promise<ReuseProduct[]> {
  const rows = await db
    .select({
      itemId: orderItems.id,
      name: orderItems.name,
      cancelled: orderItems.cancelled,
      orderId: orders.id,
      platform: orders.platform,
      at: orders.createdAt,
    })
    .from(orderItems)
    .innerJoin(orders, eq(orderItems.orderId, orders.id))
    .orderBy(desc(orders.createdAt))
    .limit(HISTORY_SCAN);
  const live = rows.filter((r) => !r.cancelled && r.name.trim());
  if (!live.length) return [];
  const orderIds = [...new Set(live.map((r) => r.orderId))];

  // 每单的转运商 / 仓库（取最近改的那个包裹）
  const fwdRows = await db
    .select({ orderId: orderPackages.orderId, forwarder: packageForwarding.forwarder, warehouse: packageForwarding.warehouse, at: packageForwarding.updatedAt })
    .from(orderPackages)
    .innerJoin(packageForwarding, eq(packageForwarding.packageId, orderPackages.packageId))
    .where(inArray(orderPackages.orderId, orderIds));
  const fwd = new Map<string, { forwarder: string; warehouse: string | null; at: number }>();
  for (const f of fwdRows) {
    const t = new Date(f.at).getTime();
    const prev = fwd.get(f.orderId);
    if (!prev || t > prev.at) fwd.set(f.orderId, { forwarder: f.forwarder, warehouse: f.warehouse, at: t });
  }

  // 商品图：这个商品行自己的，没有就用这一单的主图（只读编号，不读图片内容）
  const imgRows = await db
    .select({ id: mediaImages.id, orderId: mediaImages.orderId, itemId: mediaImages.orderItemId, isMain: mediaImages.isMain, kind: mediaImages.kind, at: mediaImages.createdAt })
    .from(mediaImages)
    .where(inArray(mediaImages.orderId, orderIds));
  const byItem = new Map<string, { id: string; score: number }>();
  const byOrder = new Map<string, { id: string; score: number }>();
  for (const im of imgRows) {
    if (im.kind !== "product") continue;
    const score = (im.isMain ? 1e15 : 0) + new Date(im.at).getTime();
    if (im.itemId) {
      const p = byItem.get(im.itemId);
      if (!p || score > p.score) byItem.set(im.itemId, { id: im.id, score });
    }
    const p = byOrder.get(im.orderId);
    if (!p || score > p.score) byOrder.set(im.orderId, { id: im.id, score });
  }

  const out = new Map<string, ReuseProduct>();
  for (const r of live) {
    const key = productNameKey(r.name);
    const image = byItem.get(r.itemId)?.id ?? byOrder.get(r.orderId)?.id ?? null;
    const f = fwd.get(r.orderId);
    const hit = out.get(key);
    if (hit) {
      hit.uses += 1;
      // 最近那次没有的信息，用更早的补上
      hit.imageId ??= image;
      hit.platform ??= realPlatform(r.platform);
      if (!hit.forwarder && f) {
        hit.forwarder = f.forwarder;
        hit.warehouse = f.warehouse;
      }
      continue;
    }
    if (out.size >= MAX_HISTORY) continue;
    out.set(key, {
      key,
      name: r.name.trim(),
      platform: realPlatform(r.platform),
      forwarder: f?.forwarder ?? null,
      warehouse: f?.warehouse ?? null,
      imageId: image,
      lastUsedAt: new Date(r.at).toISOString(),
      uses: 1,
    });
  }
  return [...out.values()];
}

/** 常用商品 + 历史商品，给添加包裹抽屉用。 */
export async function productReuseView(db: AppDb) {
  const history = await productHistory(db);
  const byKey = new Map(history.map((h) => [h.key, h]));
  const rows = await db.select().from(productPresets).orderBy(desc(productPresets.lastUsedAt)).limit(MAX_PRESETS);
  const presets: ReusePreset[] = rows.map((p) => {
    const h = byKey.get(p.nameKey);
    const at = new Date(p.lastUsedAt).toISOString();
    return {
      id: p.id,
      key: p.nameKey,
      name: p.name,
      platform: realPlatform(p.platform) ?? h?.platform ?? null,
      forwarder: p.forwarder ?? h?.forwarder ?? null,
      warehouse: p.warehouse ?? h?.warehouse ?? null,
      imageId: h?.imageId ?? null,
      lastUsedAt: h && h.lastUsedAt > at ? h.lastUsedAt : at,
      uses: h?.uses ?? 0,
    };
  });
  return { ok: true as const, presets, history, max: MAX_PRESETS };
}

const clip = (v: unknown, n: number) => (typeof v === "string" && v.trim() ? v.trim().slice(0, n) : null);

/** 存为常用商品：同名更新，并排到最前；超过 8 个时删掉最久没用的。 */
export async function savePreset(
  db: AppDb,
  input: { name: unknown; platform?: unknown; forwarder?: unknown; warehouse?: unknown },
): Promise<{ ok: true; id: string } | { ok: false; message: string }> {
  const name = clip(input.name, 300);
  if (!name) return { ok: false, message: "商品名称是空的" };
  const platform = clip(input.platform, 80);
  const values = {
    nameKey: productNameKey(name),
    name,
    platform: realPlatform(platform),
    forwarder: clip(input.forwarder, 20),
    warehouse: clip(input.warehouse, 80),
    lastUsedAt: new Date(),
  };
  const [row] = await db
    .insert(productPresets)
    .values(values)
    .onConflictDoUpdate({ target: productPresets.nameKey, set: { ...values, nameKey: undefined } })
    .returning({ id: productPresets.id });
  const all = await db.select({ id: productPresets.id }).from(productPresets).orderBy(desc(productPresets.lastUsedAt));
  const extra = all.slice(MAX_PRESETS).map((r) => r.id);
  if (extra.length) await db.delete(productPresets).where(inArray(productPresets.id, extra));
  return { ok: true, id: row!.id };
}

export async function deletePreset(db: AppDb, id: string): Promise<boolean> {
  const r = await db.delete(productPresets).where(eq(productPresets.id, id)).returning({ id: productPresets.id });
  return r.length > 0;
}

/** 把一张已有的商品图复制给新商品行（设为主图）。找不到或不是商品图返回 null。 */
export async function copyProductImage(db: AppDb, imageId: string, target: { orderId: string; orderItemId: string | null }) {
  const [src] = await db.select().from(mediaImages).where(eq(mediaImages.id, imageId)).limit(1);
  if (!src || src.kind !== "product") return null;
  const [row] = await db
    .insert(mediaImages)
    .values({
      orderId: target.orderId,
      orderItemId: target.orderItemId,
      packageId: null,
      kind: "product",
      isMain: true,
      fileName: src.fileName,
      mimeType: src.mimeType,
      width: src.width,
      height: src.height,
      byteSize: src.byteSize,
      data: src.data,
      thumb: src.thumb,
      source: "reuse",
    })
    .returning({ id: mediaImages.id });
  return row?.id ?? null;
}
