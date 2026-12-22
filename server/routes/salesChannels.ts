/**
 * v3.1 销售渠道（R2.14）。没有删除：卖出记录引用着渠道，不用的停用。
 *
 *   GET   /api/sales-channels        → { ok, channels: SalesChannelView[] }（按顺序，含停用的）
 *   POST  /api/sales-channels        { name, feeRate?, hasSkuField?, importMapping? } → 201 { ok, channel }；重名 409
 *   PATCH /api/sales-channels/:id    { name?, feeRate?, hasSkuField?, importMapping?, disabled?, position? } → { ok, channel }
 */
import { readBody, send } from "../http/respond.ts";
import type { Route } from "../http/router.ts";
import { createChannel, listChannels, patchChannel } from "../services/sales/channels.ts";

export const salesChannelRoutes: Route[] = [
  { method: "GET", pattern: "/api/sales-channels", helper: true, handle: async ({ res, db }) => send(res, 200, { ok: true, channels: await listChannels(db) }) },
  {
    method: "POST",
    pattern: "/api/sales-channels",
    handle: async ({ req, res, db }) => {
      const r = await createChannel(db, ((await readBody(req)) || {}) as Record<string, unknown>);
      send(res, r.ok ? 201 : r.status, r);
    },
  },
  {
    method: "PATCH",
    pattern: /^\/api\/sales-channels\/([^/]+)$/,
    handle: async ({ req, res, db, match }) => {
      const r = await patchChannel(db, match[1]!, ((await readBody(req)) || {}) as Record<string, unknown>);
      send(res, r.ok ? 200 : r.status, r);
    },
  },
];
