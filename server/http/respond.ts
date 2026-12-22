import type { IncomingMessage, ServerResponse } from "node:http";
import { gzip, gzipSync } from "node:zlib";
import { readJsonBody } from "../requestGuard.ts";
import type { PreparedJson } from "./readCache.ts";
import { jsonForRole, jsonTextForRole } from "./roleView.ts";

export type Json =
  | Record<string, unknown>
  | unknown[]
  | string
  | number
  | boolean
  | null;

/** JSON body with size cap; bad JSON → HttpError 400 (see requestGuard). */
export async function readBody(req: IncomingMessage): Promise<Json> {
  return readJsonBody(req);
}

/** Bodies smaller than this are sent as-is; gzip would not pay off. */
const GZIP_MIN_BYTES = 1024;

function acceptsGzip(res: ServerResponse): boolean {
  const header = res.req?.headers["accept-encoding"];
  const value = Array.isArray(header) ? header.join(",") : header || "";
  return /\bgzip\b/i.test(value);
}

/**
 * 从这么大起 gzip 放到 zlib 线程池里做（v2.17.4）。以前一律 gzipSync：台账导出
 * 23.5 MB 要同步压 0.27 s，期间整个看板不响应；小的照旧同步压（不到 1 ms）。
 */
export const ASYNC_GZIP_MIN_BYTES = 64 * 1024;

/** 已经开始回应、正在后台压缩的响应：路由当它已回应，别的地方不再回第二次。 */
const responding = new WeakSet<ServerResponse>();

export function isResponding(res: ServerResponse): boolean {
  return responding.has(res);
}

export function send(res: ServerResponse, status: number, body: unknown) {
  // 已经回应过（或正在压缩）：不再回第二次（比如处理函数回应后又抛错）。
  if (responding.has(res) || res.writableEnded) return;
  sendText(res, status, jsonForRole(body));
}

/** 和 send 一样，只是 JSON 已经拼好了（比如 stringifyInSlices 分段拼的）。 */
export function sendJsonText(res: ServerResponse, status: number, json: string) {
  if (responding.has(res) || res.writableEnded) return;
  sendText(res, status, jsonTextForRole(json));
}

function sendText(res: ServerResponse, status: number, json: string) {
  // The full order list is ~1.3 KB per order (2.6 MB at 2000 orders);
  // gzip cuts that to roughly a tenth on the wire.
  if (json.length >= GZIP_MIN_BYTES && acceptsGzip(res)) {
    if (json.length >= ASYNC_GZIP_MIN_BYTES) {
      responding.add(res);
      gzip(json, { level: 6 }, (err, zipped) => {
        responding.delete(res);
        if (res.writableEnded || res.destroyed) return;
        if (err) {
          finish(res, status, json);
          return;
        }
        res.setHeader("Content-Encoding", "gzip");
        finish(res, status, zipped);
      });
      return;
    }
    res.setHeader("Content-Encoding", "gzip");
    finish(res, status, gzipSync(json, { level: 6 }));
    return;
  }
  finish(res, status, json);
}

/**
 * Send a body prepared by readCache: the JSON string and its gzip are reused
 * across requests, and gzip runs off the event loop (zlib thread pool).
 */
export async function sendPrepared(res: ServerResponse, status: number, body: PreparedJson) {
  let data: string | Buffer = body.json;
  if (body.json.length >= GZIP_MIN_BYTES && acceptsGzip(res)) {
    data = await body.gzipped();
    res.setHeader("Content-Encoding", "gzip");
  }
  finish(res, status, data);
}

function finish(res: ServerResponse, status: number, data: string | Buffer) {
  res.setHeader("Vary", "Accept-Encoding");
  res.statusCode = status;
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.setHeader("Cache-Control", "no-store");
  // Browser reaches API via Vite same-origin proxy — no wildcard CORS.
  res.setHeader("Access-Control-Allow-Methods", "GET,POST,PUT,PATCH,DELETE,OPTIONS");
  res.setHeader(
    "Access-Control-Allow-Headers",
    "Content-Type, Authorization, X-Board-Token, X-Track-Webhook-Token, X-Webhook-Token",
  );
  res.end(data);
}
