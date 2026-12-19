/** track routes (moved verbatim from the old server/index.ts if-chain). */
import { createHmac, timingSafeEqual } from "node:crypto";
import type { IncomingMessage } from "node:http";
import { currentActor } from "../identity.ts";
import type { Route } from "../http/router.ts";
// Plain ESM provider adapters / helpers (no TypeScript declarations).
import { publicProviderStatus, queryWithActiveProvider } from "../../scripts/providers/index.mjs";
// @ts-expect-error local .mjs without declarations
import { carrierOfficialUrl, guessCarrier, seventeenTrackUrl } from "../../scripts/track-helpers.mjs";
import { readBody, send } from "../http/respond.ts";
import { remoteKey, tokensMatch } from "../auth.ts";
import { checkRateLimit, peekRateLimit, recordRateLimitHit } from "../rateLimit.ts";
import { HttpError, maxBodyBytes } from "../requestGuard.ts";
import {
  enqueueDeferredInbound,
} from "../services/deferredInbounds.ts";
import {
  ingestTrackWebhook,
  pollActivePackages,
} from "../services/trackRefresh.ts";
import {
  extractWebhookToken,
  normalizeTrackWebhookBody,
} from "../services/trackWebhookNormalize.ts";
import {
  isWriteFrozen,
} from "../services/writeFreeze.ts";

type TrackLink = { label: string; href: string };

function buildLinks(no: string, carrierHint: string) {
  const links: TrackLink[] = [
    { label: "17TRACK 查询", href: seventeenTrackUrl(no) },
  ];
  const official = carrierOfficialUrl(no, carrierHint) as string | null;
  const guess = guessCarrier(no) as { name?: string } | null;
  if (official) {
    links.unshift({
      label: `${guess?.name || carrierHint || "承运商"}官网`,
      href: official,
    });
  }
  return { links, guess };
}

/** Strip provider raw payloads (may echo credentials) before responding. */
function sanitizeResult(result: Record<string, unknown> | null | undefined) {
  const { raw, ...rest } = result || {};
  const r = raw as { simulated?: unknown; eventCount?: unknown } | undefined;
  return {
    ...rest,
    rawMeta: r
      ? { simulated: Boolean(r.simulated), eventCount: r.eventCount, hasData: true }
      : undefined,
  };
}

async function readRawBody(req: IncomingMessage, limit = maxBodyBytes()): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const c of req) {
    const buf = Buffer.isBuffer(c) ? c : Buffer.from(c);
    size += buf.length;
    if (size > limit) {
      throw new HttpError(413, "body_too_large", `请求体超过 ${limit} 字节上限`);
    }
    chunks.push(buf);
  }
  return Buffer.concat(chunks);
}

function extractSignatureHeader(headers: Record<string, unknown>): string {
  const v = headers["x-track-signature"] || headers["x-webhook-signature"] || "";
  if (typeof v === "string") return v.trim();
  if (Array.isArray(v) && typeof v[0] === "string") return v[0].trim();
  return "";
}

export function verifyWebhookSignature(
  raw: Buffer,
  headers: Record<string, unknown>,
  secret: string,
): boolean {
  const sigHeader = extractSignatureHeader(headers);
  if (!sigHeader || !secret) return false;
  const hex = sigHeader.toLowerCase().startsWith("sha256=")
    ? sigHeader.slice(7).trim()
    : sigHeader;
  if (!/^[0-9a-f]{64}$/i.test(hex)) return false;
  const expected = createHmac("sha256", secret).update(raw).digest();
  const got = Buffer.from(hex, "hex");
  return got.length === expected.length && timingSafeEqual(got, expected);
}

/**
 * Ad-hoc waybill lookup for the detail panel (GET ?no=&carrier= or POST body).
 * Formerly a Vite-only plugin (scripts/track-api-plugin.mjs), so it did not
 * exist in the production single-process server.
 */
const handleTrackQuery: Route["handle"] = async ({ req, res, url }) => {
  const limited = checkRateLimit("track_query", currentActor());
  if (!limited.ok) {
    res.setHeader("Retry-After", String(limited.retryAfterSec));
    send(res, 429, { ok: false, code: "rate_limited", message: limited.message, events: [], links: [] });
    return;
  }
  if (req.method === "POST") {
    const body = (await readBody(req)) as Record<string, unknown>;
    if (body?.no && !url.searchParams.get("no")) {
      url.searchParams.set("no", String(body.no));
    }
    if (body?.carrier && !url.searchParams.get("carrier")) {
      url.searchParams.set("carrier", String(body.carrier));
    }
  }
  const no = (url.searchParams.get("no") || "").trim().replace(/\s+/g, "");
  const carrierHint = (url.searchParams.get("carrier") || "").trim();
  if (!no) {
    send(res, 400, { ok: false, message: "缺少运单号 no", events: [], links: [] });
    return;
  }
  if (no.length > 64) {
    send(res, 400, { ok: false, message: "运单号过长（最多 64 个字符）", events: [], links: [] });
    return;
  }
  if (carrierHint.length > 40) {
    send(res, 400, { ok: false, message: "承运商名称过长（最多 40 个字符）", events: [], links: [] });
    return;
  }
  const { links, guess } = buildLinks(no, carrierHint);
  const result = (await queryWithActiveProvider(
    no,
    carrierHint || guess?.name,
  )) as Record<string, unknown> & { carrier?: string; provider?: string };
  send(res, 200, {
    ...sanitizeResult(result),
    trackingNo: no,
    carrier: result.carrier || guess?.name || carrierHint || undefined,
    source: result.provider || "unknown",
    links,
    queriedAt: new Date().toISOString(),
  });
};

export const trackRoutes: Route[] = [
  { method: "GET", pattern: "/api/track", handle: handleTrackQuery },
  { method: "POST", pattern: "/api/track", handle: handleTrackQuery },
  {
    method: "GET",
    pattern: "/api/track/providers",
    handle: async ({ res }) => {
      send(res, 200, { ok: true, ...publicProviderStatus() });
    },
  },
  {
    // Paste parsing runs in the browser (src/lib/pasteParse); the AI path is
    // reserved and reports clearly that it is unavailable.
    method: "POST",
    pattern: "/api/parse-paste",
    handle: async ({ req, res }) => {
      const body = (await readBody(req)) as Record<string, unknown>;
      const text = String(body.text || "").trim();
      if (!text) {
        send(res, 400, { ok: false, engine: "none", candidates: [], message: "粘贴内容为空" });
        return;
      }
      if (body.preferAi) {
        if (!process.env.PARSE_AI_API_KEY) {
          send(res, 503, {
            ok: false,
            engine: "ai_unavailable",
            candidates: [],
            message:
              "未配置 PARSE_AI_API_KEY，AI 识别不可用。请使用本地启发式识别或手动填写。",
            fallback: "heuristic",
          });
          return;
        }
        send(res, 501, {
          ok: false,
          engine: "ai_not_implemented",
          candidates: [],
          message: "AI 解析适配尚未接入具体模型供应商。请改用启发式识别或手动填写。",
          fallback: "heuristic",
        });
        return;
      }
      send(res, 200, {
        ok: true,
        engine: "heuristic_client",
        candidates: [],
        message:
          "请在浏览器端使用启发式解析（src/lib/pasteParse）。服务端不回传粘贴原文以外的编造字段。",
      });
    },
  },
  {
    method: "POST",
    pattern: "/api/track/poll",
    handle: async ({ req, res, db }) => {
      const limited = checkRateLimit("track_poll");
      if (!limited.ok) {
        send(res, 429, { ok: false, message: limited.message });
        return;
      }
      const body = (await readBody(req)) as Record<string, unknown>;
      const mode = String(body.mode || "manual");
      const summary = await pollActivePackages(db, {
        mode,
        actor: currentActor(),
      });
      send(res, summary.ok ? 200 : 207, { ...summary });
      return;
    },
  },
  {
    method: "POST",
    pattern: "/api/track/webhook",
    handle: async ({ req, res, db }) => {
      const token = String(process.env.TRACK_WEBHOOK_TOKEN || "").trim();
      const presented = extractWebhookToken(
        req.headers as Record<string, unknown>,
      );
      if (!token) {
        send(res, 503, {
          ok: false,
          message: "未配置 TRACK_WEBHOOK_TOKEN，推送接口未启用",
        });
        return;
      }
      // v2.36.1 猜推送令牌限流：每分钟每地址错 10 次后先不答（对的也一样），只有错的算一次。
      const key = remoteKey(req);
      const locked = peekRateLimit("webhook_token", key);
      if (!locked.ok) {
        res.setHeader("Retry-After", String(locked.retryAfterSec));
        send(res, 429, { ok: false, code: "rate_limited", message: `推送令牌试错太多次，请 ${locked.retryAfterSec} 秒后再试` });
        return;
      }
      const ingestLimited = checkRateLimit("webhook_ingest", key);
      if (!ingestLimited.ok) {
        res.setHeader("Retry-After", String(ingestLimited.retryAfterSec));
        send(res, 429, { ok: false, code: "rate_limited", message: ingestLimited.message });
        return;
      }
      if (!tokensMatch(presented, token)) {
        recordRateLimitHit("webhook_token", key);
        send(res, 401, { ok: false, message: "推送来源校验失败" });
        return;
      }
      const raw = await readRawBody(req);
      const secret = String(process.env.TRACK_WEBHOOK_SECRET || "").trim();
      if (secret && !verifyWebhookSignature(raw, req.headers as Record<string, unknown>, secret)) {
        recordRateLimitHit("webhook_token", key);
        send(res, 401, { ok: false, message: "推送签名校验失败" });
        return;
      }
      let body: unknown = {};
      const text = raw.toString("utf8");
      if (text.trim()) {
        try {
          body = JSON.parse(text);
        } catch {
          throw new HttpError(400, "invalid_json", "请求体不是合法的 JSON");
        }
      }
      const payloads = normalizeTrackWebhookBody(body);
      if (!payloads.length) {
        send(res, 400, {
          ok: false,
          message: "缺少 trackingNo（或 Ship24 trackings[]）",
        });
        return;
      }
      if (isWriteFrozen()) {
        const queued = [];
        for (const payload of payloads) {
          const row = await enqueueDeferredInbound(
            db,
            "track_webhook",
            payload,
          );
          queued.push(row.id);
        }
        send(res, 202, {
          ok: true,
          deferred: true,
          message: "停写中：轨迹推送已入队，解冻后补偿写入",
          source: payloads[0]?.source || "generic",
          count: queued.length,
          deferredIds: queued,
        });
        return;
      }
      const results = [];
      for (const payload of payloads) {
        results.push(await ingestTrackWebhook(db, payload));
      }
      const matched = results.reduce((n, r) => n + (r.matched || 0), 0);
      const ok = results.some((r) => r.ok);
      send(res, ok ? 200 : 404, {
        ok,
        source: payloads[0]?.source || "generic",
        count: results.length,
        matched,
        results,
      });
      return;
    },
  },
];
