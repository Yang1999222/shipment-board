/**
 * 商品 / 运单图片（v2.13.0）的前端：接口、在浏览器里缩图、文件检查。
 */
import type { Shipment } from "../types.ts";
import { boardFetch, LOGIN_REQUIRED_EVENT } from "./boardFetch.ts";

export type ImageKind = "product" | "inbound" | "delivery" | DocKind | "invoice";
/** v2.32.0 新增订单的单据图：面单 / 订单截图 / 其他（挂在订单上）。 */
export type DocKind = "label" | "order_shot" | "other";

/** 运单详情的三个标签（入库实拍、签收照片挂在包裹上）。 */
export const IMAGE_KINDS: { id: "product" | "inbound" | "delivery"; label: string; short: string }[] = [
  { id: "product", label: "商品图", short: "商品图" },
  { id: "inbound", label: "入库实拍", short: "实拍" },
  { id: "delivery", label: "签收照片", short: "签收" },
];

export const DOC_KINDS: { id: DocKind; label: string; short: string }[] = [
  { id: "label", label: "面单", short: "面单" },
  { id: "order_shot", label: "订单截图", short: "截图" },
  { id: "other", label: "其他", short: "其他" },
];

/** 发票附件（v3.10.0）：整单的，不挂包裹（删包裹会连它的图片一起删）。收图片，也收 PDF。 */
export const INVOICE_KIND: { id: "invoice"; label: string; short: string } = { id: "invoice", label: "发票", short: "发票" };

/** 新增订单里给每张图选的类别（Stitch「新增订单 · 插入图片」）。 */
export const ORDER_IMAGE_KINDS: { id: "product" | DocKind; label: string }[] = [
  { id: "product", label: "商品图" },
  { id: "label", label: "面单" },
  { id: "order_shot", label: "订单截图" },
  { id: "other", label: "其他" },
];

export const isDocKind = (k: string): k is DocKind => DOC_KINDS.some((d) => d.id === k);

/** 能放 PDF 的类别：单据三种和发票。商品图、入库实拍、签收照片只收图片。 */
export const takesPdf = (k: ImageKind) => k === "invoice" || isDocKind(k);

export const ALL_KINDS: { id: ImageKind; label: string; short: string }[] = [...IMAGE_KINDS, ...DOC_KINDS, INVOICE_KIND];

export const kindLabel = (k: ImageKind) => ALL_KINDS.find((x) => x.id === k)?.label || k;

export type OrderImage = {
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

/** 选的文件最大 10 MB（设计稿：「单张不超过 10 MB」）。 */
export const MAX_FILE_BYTES = 10 * 1024 * 1024;
export const ACCEPT_TYPES = ["image/jpeg", "image/png", "image/webp"];
export const PDF_TYPE = "application/pdf";
/** v2.32.0 新增订单还收 HEIC（iPhone 照片）：浏览器能打开就转成 WEBP / JPEG 再传，打不开时说明。 */
export const HEIC_TYPES = ["image/heic", "image/heif"];
/** 新增订单里最多 9 张，长边压到 1600 px（设计稿）。 */
export const ORDER_MAX_IMAGES = 9;
export const ORDER_EDGE = 1600;
export const ACCEPT_ATTR = ACCEPT_TYPES.join(",");
/** 添加窗口还收 PDF；带上扩展名，系统不认得 PDF 类型时也选得到。 */
export const ACCEPT_ATTR_PDF = `${ACCEPT_ATTR},${PDF_TYPE},.pdf`;
/** 上传前缩到长边 2560 px；缩略图 320 px。 */
export const FULL_EDGE = 2560;
export const THUMB_EDGE = 320;
/** 尺寸和大小都在这以内的就传原文件，不重新压。 */
const KEEP_ORIGINAL_BYTES = 2 * 1024 * 1024;

export const imagesKey = (orderId: string) => ["order-images", orderId] as const;

export function imageUrl(id: string, variant: "full" | "thumb" = "thumb") {
  return `/api/images/${encodeURIComponent(id)}/${variant}`;
}

export async function fetchOrderImages(orderId: string): Promise<OrderImage[]> {
  const res = await boardFetch(`/api/images?orderId=${encodeURIComponent(orderId)}`, { cache: "no-store" });
  if (!res.ok) throw new Error(`读取图片失败（HTTP ${res.status}）`);
  const data = (await res.json()) as { images?: OrderImage[] };
  return data.images || [];
}

async function jsonOrThrow(res: Response, fallback: string) {
  const data = (await res.json().catch(() => ({}))) as { ok?: boolean; message?: string };
  if (!res.ok || data.ok === false) throw new Error(data.message || `${fallback}（HTTP ${res.status}）`);
  return data;
}

/** v2.16.0：一批订单的商品主图 id（列表缩略图）；items 按商品行给。 */
export const MAIN_THUMBS_KEY = ["main-thumbs"] as const;
export type MainThumbs = { thumbs?: Record<string, string>; items?: Record<string, string> };
export async function fetchMainThumbs(orderIds: string[]): Promise<MainThumbs> {
  if (!orderIds.length) return {};
  const res = await boardFetch(`/api/images/main-thumbs?orderIds=${orderIds.map(encodeURIComponent).join(",")}`, { cache: "no-store" });
  if (!res.ok) return {};
  return (await res.json()) as MainThumbs;
}

/** 这一行的缩略图：分过的包裹先用它自己装的那几样的图，没有再用整单的主图；那张是别的商品的，就不显示图，免得认错货。 */
export function thumbOf(s: Pick<Shipment, "serverOrderId" | "packed">, t: MainThumbs | undefined): string | undefined {
  const own = s.packed?.itemIds.find((id) => t?.items?.[id]);
  if (own) return t!.items![own];
  const main = s.serverOrderId ? t?.thumbs?.[s.serverOrderId] : undefined;
  return main && s.packed && Object.values(t?.items ?? {}).includes(main) ? undefined : main;
}

export async function setMainImage(id: string) {
  await jsonOrThrow(await boardFetch(`/api/images/${encodeURIComponent(id)}/main`, { method: "POST" }), "设为主图失败");
}

/** 看大图时能改成的类别（v3.11.0）；入库实拍、签收照片是某个包裹的，不能改。 */
export const switchKinds = (img: { kind: ImageKind; mimeType: string }): { id: ImageKind; label: string }[] =>
  img.kind === "inbound" || img.kind === "delivery" ? [] : [...ORDER_IMAGE_KINDS, INVOICE_KIND].filter((k) => k.id !== "product" || !isPdf(img));

export async function setImageKind(id: string, kind: ImageKind) {
  await jsonOrThrow(
    await boardFetch(`/api/images/${encodeURIComponent(id)}/kind`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ kind }) }),
    "改类别失败",
  );
}

export async function deleteImage(id: string) {
  await jsonOrThrow(await boardFetch(`/api/images/${encodeURIComponent(id)}`, { method: "DELETE" }), "删除失败");
}

/** 文件能不能传；能传返回 null，不能返回原因。 */
export function checkFile(f: { type: string; size: number }): string | null {
  if (!ACCEPT_TYPES.includes(f.type)) return "只支持 JPG、PNG、WEBP";
  if (f.size > MAX_FILE_BYTES) return "文件超过 10 MB";
  if (f.size === 0) return "文件是空的";
  return null;
}

/** 存着的这一个是不是 PDF：没有缩略图，不能用 <img> 显示。 */
export const isPdf = (img: { mimeType: string }) => img.mimeType === PDF_TYPE;

/** PDF 的名字；没有文件名的，按类别起一个（下载时也用它）。 */
export const pdfName = (img: OrderImage) => img.fileName || `${kindLabel(img.kind)}.pdf`;

/** 选的文件是不是 PDF（系统没给类型时看扩展名）。 */
export const isPdfFile = (f: { type: string; name?: string }) => fileType(f) === PDF_TYPE;

/** PDF 放在了只收图片的类别里：返回说明；换了类别就没事了。 */
export function pdfMisplaced(f: { type: string; name?: string }, kind: ImageKind): string | null {
  return isPdfFile(f) && !takesPdf(kind) ? "PDF 只能放在单据或发票里" : null;
}

/** 从图片卡片打开添加窗口时选好哪一类：带着 PDF 就是发票；不然跟着标签（没有包裹时，实拍、签收没处挂，退回商品图）。 */
export function kindToAdd(tab: "product" | "inbound" | "delivery" | "docs" | "invoice", files: { type: string; name?: string }[], hasPackage: boolean): ImageKind {
  if (files.some(isPdfFile)) return "invoice";
  if (tab === "docs") return "label";
  return (tab === "inbound" || tab === "delivery") && !hasPackage ? "product" : tab;
}

/** 添加窗口的文件检查：图片和 PDF 都收。 */
export function checkAttachment(f: { type: string; size: number; name?: string }): string | null {
  if (isPdfFile(f)) return checkFile({ type: ACCEPT_TYPES[0]!, size: f.size });
  return ACCEPT_TYPES.includes(f.type) ? checkFile(f) : "只支持 JPG、PNG、WEBP、PDF";
}

/** 文件类型：有的系统给 HEIC 的 type 是空的，按扩展名补。 */
export function fileType(f: { type: string; name?: string }): string {
  if (f.type) return f.type.toLowerCase();
  const ext = (f.name || "").toLowerCase().split(".").pop() || "";
  return ext === "heic" ? "image/heic" : ext === "heif" ? "image/heif" : ext === "jpg" || ext === "jpeg" ? "image/jpeg" : ext === "png" ? "image/png" : ext === "webp" ? "image/webp" : ext === "pdf" ? PDF_TYPE : "";
}

/**
 * 新增订单的文件检查（v2.32.0）：能加返回 null，不能返回原因（设计稿「图片超限」的说法）。
 */
export function checkOrderFile(f: { type: string; size: number; name?: string }): string | null {
  const t = fileType(f);
  if (!ACCEPT_TYPES.includes(t) && !HEIC_TYPES.includes(t)) return "不支持的格式，仅支持 JPG / PNG / WEBP / HEIC";
  if (f.size > MAX_FILE_BYTES) return "超过 10 MB 上限";
  if (f.size === 0) return "文件是空的";
  return null;
}

/** 等比缩到长边不超过 max（不放大）。 */
export function fitWithin(w: number, h: number, max: number): { width: number; height: number } {
  const long = Math.max(w, h);
  if (long <= max) return { width: w, height: h };
  const k = max / long;
  return { width: Math.max(1, Math.round(w * k)), height: Math.max(1, Math.round(h * k)) };
}

/** 12.6 MB / 820 KB */
export function formatBytes(n: number): string {
  if (n >= 1024 * 1024) return `${(n / 1024 / 1024).toFixed(1)} MB`;
  return `${Math.max(1, Math.round(n / 1024))} KB`;
}

function blobToBase64(b: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result).replace(/^data:[^,]*,/, ""));
    r.onerror = () => reject(r.error || new Error("读取文件失败"));
    r.readAsDataURL(b);
  });
}

function encode(bitmap: ImageBitmap, size: { width: number; height: number }, quality: number): Promise<Blob> {
  const canvas = document.createElement("canvas");
  canvas.width = size.width;
  canvas.height = size.height;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("浏览器不支持画布，没法缩图");
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(bitmap, 0, 0, size.width, size.height);
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (b) => {
        // 不支持 WEBP 的浏览器会给 PNG：太大的话改用 JPEG。
        if (b && (b.type === "image/webp" || b.size < 600 * 1024)) resolve(b);
        else canvas.toBlob((j) => (j ? resolve(j) : reject(new Error("缩图失败"))), "image/jpeg", quality);
      },
      "image/webp",
      quality,
    );
  });
}

export type PreparedImage = { data: string; thumb: string; width: number; height: number; bytes: number };

/** 缩图 + 缩略图（都转成 base64）。图片打不开时抛错。 */
export async function prepareImage(file: Blob, maxEdge = FULL_EDGE): Promise<PreparedImage> {
  let bitmap: ImageBitmap;
  const heic = HEIC_TYPES.includes(fileType(file as File));
  try {
    bitmap = await createImageBitmap(file);
  } catch {
    throw new Error(heic ? "这个浏览器打不开 HEIC，请在手机上导出为 JPG 再加" : "图片打不开，可能已经损坏");
  }
  try {
    const full = fitWithin(bitmap.width, bitmap.height, maxEdge);
    // HEIC 一定重新编码（服务端只收 JPG / PNG / WEBP）。
    const keep = !heic && ACCEPT_TYPES.includes(fileType(file as File)) && full.width === bitmap.width && file.size <= KEEP_ORIGINAL_BYTES;
    const fullBlob = keep ? file : await encode(bitmap, full, 0.86);
    const thumbBlob = await encode(bitmap, fitWithin(bitmap.width, bitmap.height, THUMB_EDGE), 0.8);
    return {
      data: await blobToBase64(fullBlob),
      thumb: await blobToBase64(thumbBlob),
      width: full.width,
      height: full.height,
      bytes: fullBlob.size,
    };
  } finally {
    bitmap.close();
  }
}

/** PDF 原样传：不缩图，也没有缩略图和宽高。 */
export async function preparePdf(file: Blob): Promise<Pick<PreparedImage, "data" | "bytes">> {
  return { data: await blobToBase64(file), bytes: file.size };
}

export type UploadInput = {
  orderId: string;
  orderItemId?: string | null;
  packageId?: string | null;
  kind: ImageKind;
  fileName: string;
  isMain?: boolean;
  source: "upload" | "paste" | "url" | "import";
} & Pick<PreparedImage, "data" | "bytes"> &
  Partial<PreparedImage>;

/** 上传一张（XHR，为了有进度）。 */
export function uploadImage(input: UploadInput, onProgress?: (fraction: number) => void): Promise<OrderImage> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("POST", "/api/images");
    xhr.withCredentials = true;
    xhr.setRequestHeader("Content-Type", "application/json");
    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable) onProgress?.(e.loaded / e.total);
    };
    xhr.onerror = () => reject(new Error("网络出错，没传上去"));
    xhr.onload = () => {
      let data: { ok?: boolean; message?: string; image?: OrderImage } = {};
      try {
        data = JSON.parse(xhr.responseText);
      } catch {
        /* keep empty */
      }
      if (xhr.status === 401) window.dispatchEvent(new Event(LOGIN_REQUIRED_EVENT));
      if (xhr.status >= 200 && xhr.status < 300 && data.image) resolve(data.image);
      else reject(new Error(data.message || `上传失败（HTTP ${xhr.status}）`));
    };
    const { bytes: _bytes, ...body } = input;
    void _bytes;
    xhr.send(JSON.stringify(body));
  });
}

/** 从链接取图（v2.14.0）：服务端下载（商品页取主图），回来是个 File，接着走同样的缩图上传。 */
export async function fetchImageFromUrl(url: string): Promise<File> {
  const res = await boardFetch("/api/images/fetch-url", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ url }),
  });
  const data = (await res.json().catch(() => ({}))) as {
    ok?: boolean;
    message?: string;
    image?: { mimeType: string; data: string; fileName: string };
  };
  if (!res.ok || !data.image) throw new Error(data.message || `图片链接无法访问（HTTP ${res.status}）`);
  const bin = atob(data.image.data);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new File([bytes], data.image.fileName, { type: data.image.mimeType });
}

/** 这一行（商品行，或包裹 + 类别）的图片：主图在前。 */
export function imagesFor(
  all: OrderImage[],
  where: { kind: ImageKind; orderItemId?: string | null; packageId?: string | null },
): OrderImage[] {
  return all
    .filter(
      (i) =>
        i.kind === where.kind &&
        (where.orderItemId === undefined || i.orderItemId === where.orderItemId) &&
        (where.packageId === undefined || i.packageId === where.packageId),
    )
    .sort((a, b) => Number(b.isMain) - Number(a.isMain) || a.createdAt.localeCompare(b.createdAt));
}
