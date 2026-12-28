/**
 * 商品 / 运单图片（v2.13.0）。
 *
 *   GET    /api/images?orderId=…          → {images}（不带字节）
 *   GET    /api/images/main-thumbs?orderIds=a,b → {thumbs: {orderId: imageId}, items: {orderItemId: imageId}}（v2.16.0，列表缩略图；items 是 v3.11.0）
 *   GET    /api/images/:id/full | /thumb  → 图片或 PDF 本身（PDF 没有缩略图，/thumb 回 404）
 *   POST   /api/images                    {orderId, orderItemId?, packageId?, kind, fileName?, data, thumb?, width?, height?, isMain?, source?}
 *   POST   /api/images/fetch-url          {url} → {image: {mimeType, data(base64), fileName, url}}（v2.14.0，不存，只取回来给浏览器缩图）
 *   POST   /api/images/:id/main           设为主图
 *   POST   /api/images/:id/kind           {kind} 改类别：商品图、面单、订单截图、其他、发票之间（v3.11.0）
 *   DELETE /api/images/:id
 */
import type { Route } from "../http/router.ts";
import { send } from "../http/respond.ts";
import { checkRateLimit } from "../rateLimit.ts";
import { fetchRemoteImage } from "../services/remoteImage.ts";
import { readJsonBody } from "../requestGuard.ts";
import {
  mainThumbsFor,
  addImage,
  listOrderImages,
  MAX_IMAGE_BYTES,
  MAX_THUMB_BYTES,
  PDF_TYPE,
  readImageBytes,
  removeImage,
  setImageKind,
  setMainImage,
} from "../services/mediaImages.ts";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** base64 比原文件大 1/3，再留点 JSON 外壳的余量。 */
const UPLOAD_BODY_LIMIT = Math.ceil(((MAX_IMAGE_BYTES + MAX_THUMB_BYTES) * 4) / 3) + 64 * 1024;

const notFound = { ok: false, code: "not_found", message: "图片不存在" };

/**
 * PDF 在新标签里打开，用浏览器自带的阅读器。sandbox 下能看也能下载（Chromium 156、Firefox 153 实测），所以没有比图片放宽。
 */
const PDF_CSP = "default-src 'none'; sandbox; frame-ancestors 'none'";

/** 只在新标签里显示，不强制下载；存下来用原来的文件名，一定带 .pdf。名字里什么字都可能有，全部转码。 */
export function pdfDisposition(fileName: string | null): string {
  const clean = (fileName ?? "").replace(/\p{C}/gu, "").replace(/[\\/]/g, "_").trim() || "附件";
  const name = /\.pdf$/i.test(clean) ? clean : `${clean}.pdf`;
  return `inline; filename*=UTF-8''${encodeURIComponent(name).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)}`;
}

/** 图片本身（原图 / 缩略图）。 */
function serveImage(variant: "full" | "thumb", pattern: RegExp): Route {
  return {
    method: "GET",
    pattern,
    handle: async ({ res, db, match }) => {
      const id = match[1]!;
      const img = UUID.test(id) ? await readImageBytes(db, id, variant) : null;
      if (!img) {
        send(res, 404, notFound);
        return;
      }
      res.statusCode = 200;
      res.setHeader("Content-Type", img.mimeType);
      res.setHeader("Content-Length", String(img.bytes.length));
      // 图片 id 不会换内容：浏览器可以一直缓存（private：要登录才看得到）。
      res.setHeader("Cache-Control", "private, max-age=31536000, immutable");
      const pdf = img.mimeType === PDF_TYPE;
      res.setHeader("Content-Security-Policy", pdf ? PDF_CSP : "default-src 'none'; sandbox");
      if (pdf) res.setHeader("Content-Disposition", pdfDisposition(img.fileName));
      res.end(img.bytes);
    },
  };
}

export const imageRoutes: Route[] = [
  {
    // v2.16.0 列表缩略图：一次拿一页订单的商品主图 id（最多 100 个订单）。
    method: "GET",
    pattern: "/api/images/main-thumbs",
    handle: async ({ res, db, url }) => {
      const ids = [...new Set((url.searchParams.get("orderIds") || "").split(",").filter((id) => UUID.test(id)))].slice(0, 100);
      send(res, 200, { ok: true, ...(await mainThumbsFor(db, ids)) });
    },
  },
  {
    method: "GET",
    pattern: "/api/images",
    handle: async ({ res, url, db }) => {
      const orderId = url.searchParams.get("orderId") || "";
      if (!UUID.test(orderId)) {
        send(res, 400, { ok: false, code: "invalid_field", message: "缺少 orderId" });
        return;
      }
      send(res, 200, { ok: true, images: await listOrderImages(db, orderId) });
    },
  },
  serveImage("full", /^\/api\/images\/([^/]+)\/full$/),
  serveImage("thumb", /^\/api\/images\/([^/]+)\/thumb$/),
  {
    method: "POST",
    pattern: "/api/images",
    handle: async ({ req, res, db }) => {
      const limited = checkRateLimit("image_upload");
      if (!limited.ok) {
        send(res, 429, { ok: false, code: "rate_limited", message: limited.message });
        return;
      }
      const body = (await readJsonBody(req, UPLOAD_BODY_LIMIT)) as Record<string, unknown>;
      const orderId = String(body.orderId || "");
      if (!UUID.test(orderId)) {
        send(res, 404, { ok: false, code: "not_found", message: "订单不存在" });
        return;
      }
      const opt = (v: unknown) => (typeof v === "string" && UUID.test(v) ? v : null);
      if ((body.orderItemId && !opt(body.orderItemId)) || (body.packageId && !opt(body.packageId))) {
        send(res, 400, { ok: false, code: "invalid_field", message: "商品行或包裹 id 不对" });
        return;
      }
      const r = await addImage(db, {
        orderId,
        orderItemId: opt(body.orderItemId),
        packageId: opt(body.packageId),
        kind: String(body.kind || ""),
        fileName: typeof body.fileName === "string" ? body.fileName : null,
        data: body.data,
        thumb: body.thumb,
        width: body.width,
        height: body.height,
        isMain: body.isMain === true,
        source: typeof body.source === "string" ? body.source : undefined,
      });
      if (!r.ok) {
        send(res, r.status, r);
        return;
      }
      send(res, 200, r);
    },
  },
  {
    method: "POST",
    pattern: "/api/images/fetch-url",
    handle: async ({ req, res }) => {
      const limited = checkRateLimit("image_fetch");
      if (!limited.ok) {
        send(res, 429, { ok: false, code: "rate_limited", message: limited.message });
        return;
      }
      const body = (await readJsonBody(req)) as Record<string, unknown>;
      const url = typeof body.url === "string" ? body.url.trim() : "";
      if (!url || url.length > 2000) {
        send(res, 400, { ok: false, code: "bad_url", message: "请贴一个链接" });
        return;
      }
      const r = await fetchRemoteImage(url);
      if (!r.ok) {
        send(res, r.code === "bad_url" || r.code === "blocked" ? 400 : 422, r);
        return;
      }
      send(res, 200, {
        ok: true,
        image: { mimeType: r.mimeType, data: r.bytes.toString("base64"), fileName: r.fileName, url: r.url, byteSize: r.bytes.length },
      });
    },
  },
  {
    method: "POST",
    pattern: /^\/api\/images\/([^/]+)\/main$/,
    handle: async ({ res, db, match }) => {
      const id = match[1]!;
      if (!UUID.test(id)) {
        send(res, 404, notFound);
        return;
      }
      const r = await setMainImage(db, id);
      send(res, r.ok ? 200 : r.status, r);
    },
  },
  {
    method: "POST",
    pattern: /^\/api\/images\/([^/]+)\/kind$/,
    handle: async ({ req, res, db, match }) => {
      const id = match[1]!;
      if (!UUID.test(id)) {
        send(res, 404, notFound);
        return;
      }
      const body = (await readJsonBody(req)) as { kind?: unknown } | null;
      const r = await setImageKind(db, id, body?.kind);
      send(res, r.ok ? 200 : r.status, r);
    },
  },
  {
    method: "DELETE",
    pattern: /^\/api\/images\/([^/]+)$/,
    handle: async ({ res, db, match }) => {
      const id = match[1]!;
      const ok = UUID.test(id) && (await removeImage(db, id));
      send(res, ok ? 200 : 404, ok ? { ok: true } : notFound);
    },
  },
];
