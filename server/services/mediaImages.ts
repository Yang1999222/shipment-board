/**
 * 商品 / 运单图片（v2.13.0）。
 *
 * 浏览器先把图缩好（长边 ≤ 2560 px）并做一张缩略图（≤ 320 px），用 base64 放在 JSON 里传上来；
 * 这里只认 JPEG / PNG / WEBP（看文件头，不信文件名），大小、张数有上限。单据和发票还收 PDF，原样存，没有缩略图。
 * 商品图挂在订单（和商品行）上，每个商品行（没有商品行时整单）只有一张主图；
 * 入库实拍 / 签收照片挂在包裹上。
 */
import { and, asc, eq, inArray, isNull, sql } from "drizzle-orm";
import type { AppDb } from "../db/client.ts";
import { lockOrder, orderGone } from "./orders/lock.ts";
import { mediaImages, orderItems, orderPackages, orders } from "../db/schema.ts";

/**
 * product 商品图 · inbound 入库实拍 · delivery 签收照片（这两种挂在包裹上）·
 * v2.32.0 新增订单的单据图：label 面单 · order_shot 订单截图 · other 其他（挂在订单上，包裹可选）· invoice 发票（同单据）。
 */
export const IMAGE_KINDS = ["product", "inbound", "delivery", "label", "order_shot", "other", "invoice"] as const;
/** 必须指定包裹的类别。 */
const PACKAGE_KINDS: readonly string[] = ["inbound", "delivery"];
/** 单据和发票：是订单的，包裹没了也要留着；只有它们能放 PDF。 */
export const DOC_KINDS: readonly string[] = ["label", "order_shot", "other", "invoice"];
export const PDF_TYPE = "application/pdf";
export type ImageKind = (typeof IMAGE_KINDS)[number];

/** 一张图（缩过之后）最大 10 MB；缩略图 512 KB；一单最多 100 张。 */
export const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
export const MAX_THUMB_BYTES = 512 * 1024;
export const MAX_IMAGES_PER_ORDER = 100;

export type ImageMeta = {
  id: string;
  orderId: string;
  orderItemId: string | null;
  packageId: string | null;
  kind: ImageKind;
  isMain: boolean;
  fileName: string | null;
  mimeType: string;
  width: number | null;
  height: number | null;
  byteSize: number;
  hasThumb: boolean;
  source: string;
  createdAt: string;
};

/** 看文件头认格式；认不出返回 null。 */
export function sniffImage(buf: Uint8Array): "image/jpeg" | "image/png" | "image/webp" | null {
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return "image/jpeg";
  if (buf.length >= 8 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return "image/png";
  if (
    buf.length >= 12 &&
    Buffer.from(buf.subarray(0, 4)).toString("latin1") === "RIFF" &&
    Buffer.from(buf.subarray(8, 12)).toString("latin1") === "WEBP"
  )
    return "image/webp";
  return null;
}

export const isPdf = (buf: Uint8Array) => Buffer.from(buf.subarray(0, 5)).toString("latin1") === "%PDF-";

/** 严格的 base64（允许 data: 前缀）；不合法返回 null。 */
export function decodeBase64(raw: unknown, maxBytes: number): Buffer | null | "too_large" {
  if (typeof raw !== "string" || !raw) return null;
  const body = raw.replace(/^data:[^,]*;base64,/, "");
  if (body.length > Math.ceil((maxBytes * 4) / 3) + 4) return "too_large";
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(body)) return null;
  const buf = Buffer.from(body, "base64");
  return buf.length ? buf : null;
}

type Row = typeof mediaImages.$inferSelect;

function meta(r: Omit<Row, "data" | "thumb"> & { hasThumb: boolean }): ImageMeta {
  return {
    id: r.id,
    orderId: r.orderId,
    orderItemId: r.orderItemId,
    packageId: r.packageId,
    kind: r.kind as ImageKind,
    isMain: r.isMain,
    fileName: r.fileName,
    mimeType: r.mimeType,
    width: r.width,
    height: r.height,
    byteSize: r.byteSize,
    hasThumb: r.hasThumb,
    source: r.source,
    createdAt: r.createdAt.toISOString(),
  };
}

const META_COLS = {
  id: mediaImages.id,
  orderId: mediaImages.orderId,
  orderItemId: mediaImages.orderItemId,
  packageId: mediaImages.packageId,
  kind: mediaImages.kind,
  isMain: mediaImages.isMain,
  fileName: mediaImages.fileName,
  mimeType: mediaImages.mimeType,
  width: mediaImages.width,
  height: mediaImages.height,
  byteSize: mediaImages.byteSize,
  source: mediaImages.source,
  createdAt: mediaImages.createdAt,
  hasThumb: sql<boolean>`${mediaImages.thumb} IS NOT NULL`,
};

/** 一单的全部图片（不带字节）：主图在前，其余按上传时间。 */
export async function listOrderImages(db: AppDb, orderId: string): Promise<ImageMeta[]> {
  const rows = await db
    .select(META_COLS)
    .from(mediaImages)
    .where(eq(mediaImages.orderId, orderId))
    .orderBy(sql`${mediaImages.isMain} DESC`, asc(mediaImages.createdAt));
  return rows.map(meta);
}

/** v2.16.0：一批订单各自的商品主图（没有主图用最早的一张）；没有商品图的订单不在结果里。items：指定给某样商品的，每样一张（v3.11.0，分成几个包裹的单用）。 */
export async function mainThumbsFor(db: AppDb, orderIds: string[]): Promise<{ thumbs: Record<string, string>; items: Record<string, string> }> {
  const thumbs: Record<string, string> = {};
  const items: Record<string, string> = {};
  if (!orderIds.length) return { thumbs, items };
  const rows = await db
    .select({ id: mediaImages.id, orderId: mediaImages.orderId, itemId: mediaImages.orderItemId })
    .from(mediaImages)
    .where(and(inArray(mediaImages.orderId, orderIds), eq(mediaImages.kind, "product")))
    .orderBy(sql`${mediaImages.isMain} DESC`, asc(mediaImages.createdAt));
  for (const r of rows) {
    thumbs[r.orderId] ??= r.id;
    if (r.itemId) items[r.itemId] ??= r.id;
  }
  return { thumbs, items };
}

export async function readImageBytes(
  db: AppDb,
  id: string,
  variant: "full" | "thumb",
): Promise<{ mimeType: string; bytes: Buffer; fileName: string | null } | null> {
  const [r] = await db
    .select({ mimeType: mediaImages.mimeType, data: mediaImages.data, thumb: mediaImages.thumb, fileName: mediaImages.fileName })
    .from(mediaImages)
    .where(eq(mediaImages.id, id));
  if (!r) return null;
  const pdf = r.mimeType === PDF_TYPE || isPdf(r.data);
  // PDF 没有缩略图：不能把整份 PDF 当缩略图给出去
  if (pdf && variant === "thumb") return null;
  const src = variant === "thumb" && r.thumb ? r.thumb : r.data;
  const bytes = Buffer.from(src);
  // 缩略图格式可能和原图不同（浏览器统一做成 JPEG / WEBP）：按文件头报类型。
  return { mimeType: pdf ? PDF_TYPE : sniffImage(bytes) || r.mimeType, bytes, fileName: r.fileName };
}

export type AddImageInput = {
  orderId: string;
  orderItemId?: string | null;
  packageId?: string | null;
  kind: string;
  fileName?: string | null;
  data: unknown;
  thumb?: unknown;
  width?: unknown;
  height?: unknown;
  isMain?: boolean;
  source?: string;
};

type Fail = { ok: false; status: number; code: string; message: string };
const fail = (status: number, code: string, message: string): Fail => ({ ok: false, status, code, message });

function dim(v: unknown): number | null {
  const n = Number(v);
  return Number.isInteger(n) && n > 0 && n <= 20000 ? n : null;
}

/** 主图的范围：同一商品行；没有商品行的商品图按整单算。 */
function mainScope(orderId: string, orderItemId: string | null) {
  return and(
    eq(mediaImages.orderId, orderId),
    eq(mediaImages.kind, "product"),
    orderItemId ? eq(mediaImages.orderItemId, orderItemId) : isNull(mediaImages.orderItemId),
  );
}

export async function addImage(db: AppDb, input: AddImageInput): Promise<{ ok: true; image: ImageMeta } | Fail> {
  if (!(IMAGE_KINDS as readonly string[]).includes(input.kind)) return fail(400, "invalid_field", "图片类别不对");
  const kind = input.kind as ImageKind;
  const [order] = await db.select({ id: orders.id }).from(orders).where(eq(orders.id, input.orderId));
  if (!order) return fail(404, "not_found", "订单不存在");

  let orderItemId: string | null = null;
  let packageId: string | null = null;
  if (kind === "product" && input.orderItemId) {
    const [it] = await db
      .select({ id: orderItems.id })
      .from(orderItems)
      .where(and(eq(orderItems.id, input.orderItemId), eq(orderItems.orderId, input.orderId)));
    if (!it) return fail(400, "invalid_field", "商品行不属于这一单");
    orderItemId = it.id;
  }
  if (input.packageId) {
    const [link] = await db
      .select({ id: orderPackages.packageId })
      .from(orderPackages)
      .where(and(eq(orderPackages.orderId, input.orderId), eq(orderPackages.packageId, input.packageId)));
    if (!link) return fail(400, "invalid_field", "包裹不属于这一单");
    packageId = link.id;
  }
  if (PACKAGE_KINDS.includes(kind) && !packageId) return fail(400, "invalid_field", "入库实拍 / 签收照片要指定是哪个包裹");

  const data = decodeBase64(input.data, MAX_IMAGE_BYTES);
  const takesPdf = DOC_KINDS.includes(kind);
  if (data === "too_large" || (data && data.length > MAX_IMAGE_BYTES)) return fail(413, "too_large", `${takesPdf ? "文件" : "图片"}超过 10 MB`);
  if (!data) return fail(400, "invalid_field", `没有收到${takesPdf ? "文件" : "图片"}内容`);
  const pdf = isPdf(data);
  if (pdf && !takesPdf) return fail(415, "unsupported_type", "PDF 只能放在单据或发票里");
  const mimeType = pdf ? PDF_TYPE : sniffImage(data);
  if (!mimeType) return fail(415, "unsupported_type", takesPdf ? "只支持 JPG、PNG、WEBP 图片和 PDF" : "只支持 JPG、PNG、WEBP 图片");

  let thumb: Buffer | null = null;
  if (!pdf && input.thumb != null && input.thumb !== "") {
    const t = decodeBase64(input.thumb, MAX_THUMB_BYTES);
    if (t === "too_large" || (t && t.length > MAX_THUMB_BYTES)) return fail(413, "too_large", "缩略图太大");
    if (!t || !sniffImage(t)) return fail(415, "unsupported_type", "缩略图格式不对");
    thumb = t;
  }

  const [{ n }] = (await db
    .select({ n: sql<number>`count(*)::int` })
    .from(mediaImages)
    .where(eq(mediaImages.orderId, order.id))) as [{ n: number }];
  if (n >= MAX_IMAGES_PER_ORDER) return fail(409, "too_many", `这一单已经有 ${MAX_IMAGES_PER_ORDER} 个图片和附件了`);

  const fileName = typeof input.fileName === "string" ? input.fileName.replace(/[\p{Cc}]/gu, "").trim().slice(0, 200) || null : null;
  // upload | paste | url（从链接获取）| import（表格导入）
  const source = ["paste", "url", "import"].includes(String(input.source)) ? String(input.source) : "upload";

  const row = await db.transaction(async (tx) => {
    if (!(await lockOrder(tx as unknown as AppDb, order.id))) return null;
    let isMain = false;
    if (kind === "product") {
      const [existing] = await tx
        .select({ id: mediaImages.id })
        .from(mediaImages)
        .where(and(mainScope(order.id, orderItemId), eq(mediaImages.isMain, true)));
      // 这一行还没有主图：第一张自动当主图。
      isMain = Boolean(input.isMain) || !existing;
      if (isMain && existing) await tx.update(mediaImages).set({ isMain: false }).where(mainScope(order.id, orderItemId));
    }
    const [r] = await tx
      .insert(mediaImages)
      .values({
        orderId: order.id,
        orderItemId,
        packageId,
        kind,
        isMain,
        fileName,
        mimeType,
        width: pdf ? null : dim(input.width),
        height: pdf ? null : dim(input.height),
        byteSize: data.length,
        data,
        thumb,
        source,
      })
      .returning();
    return r!;
  });
  if (!row) return fail(409, "not_found", (await orderGone(db, order.id)).message);
  return { ok: true, image: meta({ ...row, hasThumb: Boolean(row.thumb) }) };
}

/** 设为主图（只对商品图）。 */
export async function setMainImage(db: AppDb, id: string): Promise<{ ok: true } | Fail> {
  const [r] = await db
    .select({ orderId: mediaImages.orderId, orderItemId: mediaImages.orderItemId, kind: mediaImages.kind })
    .from(mediaImages)
    .where(eq(mediaImages.id, id));
  if (!r) return fail(404, "not_found", "图片不存在");
  if (r.kind !== "product") return fail(400, "invalid_field", "只有商品图能设为主图");
  await db.transaction(async (tx) => {
    await tx.update(mediaImages).set({ isMain: false }).where(mainScope(r.orderId, r.orderItemId));
    await tx.update(mediaImages).set({ isMain: true }).where(eq(mediaImages.id, id));
  });
  return { ok: true };
}

/** 主图拿走了：同一行最早的那张接着当主图。 */
async function nextMain(tx: AppDb, orderId: string, orderItemId: string | null) {
  const [next] = await tx.select({ id: mediaImages.id }).from(mediaImages).where(mainScope(orderId, orderItemId)).orderBy(asc(mediaImages.createdAt)).limit(1);
  if (next) await tx.update(mediaImages).set({ isMain: true }).where(eq(mediaImages.id, next.id));
}

/** 整单的几类之间能互相改（v3.11.0）；入库实拍、签收照片是某个包裹的，不在里面。 */
const ORDER_KINDS: readonly string[] = ["product", ...DOC_KINDS];

/**
 * 放错类别的改过来（v3.11.0），不用删了重传。改成商品图时，这一单只有一样商品就挂在它上面，
 * 不然算整单的；还没有主图的就当主图。
 */
export async function setImageKind(db: AppDb, id: string, kind: unknown): Promise<{ ok: true } | Fail> {
  if (typeof kind !== "string" || !ORDER_KINDS.includes(kind)) return fail(400, "invalid_field", "图片类别不对");
  return db.transaction(async (tx) => {
    const [r] = await tx
      .select({ orderId: mediaImages.orderId, orderItemId: mediaImages.orderItemId, kind: mediaImages.kind, isMain: mediaImages.isMain, mimeType: mediaImages.mimeType })
      .from(mediaImages)
      .where(eq(mediaImages.id, id))
      .for("update");
    if (!r) return fail(404, "not_found", "图片不存在");
    if (!ORDER_KINDS.includes(r.kind)) return fail(400, "invalid_field", "入库实拍、签收照片不能改类别");
    if (kind === "product" && r.mimeType === PDF_TYPE) return fail(415, "unsupported_type", "PDF 只能放在单据或发票里");
    if (kind === r.kind) return { ok: true };
    if (kind !== "product") {
      await tx.update(mediaImages).set({ kind, orderItemId: null, isMain: false }).where(eq(mediaImages.id, id));
      if (r.isMain) await nextMain(tx as unknown as AppDb, r.orderId, r.orderItemId);
      return { ok: true };
    }
    const lines = await tx.select({ id: orderItems.id }).from(orderItems).where(and(eq(orderItems.orderId, r.orderId), eq(orderItems.cancelled, false))).limit(2);
    const orderItemId = lines.length === 1 ? lines[0]!.id : null;
    const [main] = await tx.select({ id: mediaImages.id }).from(mediaImages).where(and(mainScope(r.orderId, orderItemId), eq(mediaImages.isMain, true)));
    await tx.update(mediaImages).set({ kind, orderItemId, packageId: null, isMain: !main }).where(eq(mediaImages.id, id));
    return { ok: true };
  });
}

/** 删掉一张；删的是主图时，同一行最早的那张接着当主图。 */
export async function removeImage(db: AppDb, id: string): Promise<boolean> {
  return db.transaction(async (tx) => {
    const [r] = await tx
      .delete(mediaImages)
      .where(eq(mediaImages.id, id))
      .returning({ orderId: mediaImages.orderId, orderItemId: mediaImages.orderItemId, isMain: mediaImages.isMain });
    if (!r) return false;
    if (r.isMain) await nextMain(tx as unknown as AppDb, r.orderId, r.orderItemId);
    return true;
  });
}
