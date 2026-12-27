/** packages routes (moved verbatim from the old server/index.ts if-chain). */
import { realCarrier } from "../../shared/domain/names.ts";
import { currentActor } from "../identity.ts";
import type { Route } from "../http/router.ts";
import { readBody, send } from "../http/respond.ts";
import {
  checkRateLimit,
} from "../rateLimit.ts";
import {
  appendPackageEvent,
  completePackage,
  correctPackageStage,
  undoCompletePackage,
} from "../services/orders.ts";
import {
  listPackageLegs,
  openPackageLeg,
  setPackageTracking,
  addFollowupLeg,
  removeLastPackageLeg,
  sameNumberInOrder,
} from "../services/packageLegs.ts";
import {
  getPackageTrackMeta,
  refreshPackageTrack,
} from "../services/trackRefresh.ts";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const packagesRoutes: Route[] = [
  {
    method: "POST",
    pattern: /^\/api\/packages\/([^/]+)\/events$/,
    handle: async ({ req, res, db, match }) => {
      const eventMatch = match;
      const body = (await readBody(req)) as Record<string, unknown>;
      if (!body.summary || !body.occurredAt) {
        send(res, 400, { ok: false, message: "summary 与 occurredAt 必填" });
        return;
      }
      const result = await appendPackageEvent(db, eventMatch[1]!, {
        occurredAt: String(body.occurredAt),
        summary: String(body.summary),
        eventType: body.eventType as string | undefined,
        rawText: body.rawText as string | undefined,
        isUserConfirmed: Boolean(body.isUserConfirmed),
      });
      if (!result.inserted && result.reason === "bad_time") {
        send(res, 400, { ok: false, code: "bad_time", message: "时间读不出来，换成 2026-12-11 19:20 这样的写法" });
        return;
      }
      if (!result.inserted) {
        send(res, 200, {
          ok: true,
          inserted: false,
          message: "重复事件，已跳过",
          reason: result.reason,
        });
        return;
      }
      send(res, 201, { ok: true, inserted: true, event: result.event });
      return;
    },
  },
  {
    method: "GET",
    pattern: /^\/api\/packages\/([^/]+)\/track-meta$/,
    handle: async ({ res, db, match }) => {
      const trackMetaMatch = match;
      const meta = await getPackageTrackMeta(db, trackMetaMatch[1]!);
      if (!meta) {
        send(res, 404, { ok: false, message: "包裹不存在" });
        return;
      }
      send(res, 200, { ok: true, ...meta });
      return;
    },
  },
  {
    method: "POST",
    pattern: /^\/api\/packages\/([^/]+)\/refresh$/,
    handle: async ({ req, res, url, db, match }) => {
      const refreshMatch = match;
      const limited = checkRateLimit("track_refresh");
      if (!limited.ok) {
        send(res, 429, { ok: false, message: limited.message });
        return;
      }
      const body = (await readBody(req)) as Record<string, unknown>;
      const force =
        body.force === true ||
        body.force === 1 ||
        body.force === "1" ||
        url.searchParams.get("force") === "1";
      const result = await refreshPackageTrack(db, refreshMatch[1]!, {
        actor: currentActor(),
        force,
      });
      if (!result.ok && result.message === "包裹不存在") {
        send(res, 404, result);
        return;
      }
      // Cached / skipped-provider responses are still HTTP 200
      send(res, result.ok ? 200 : 502, result);
      return;
    },
  },
  {
    method: "POST",
    pattern: /^\/api\/packages\/([^/]+)\/complete$/,
    handle: async ({ res, db, match }) => {
      const completeMatch = match;
      const result = await completePackage(db, completeMatch[1]!, {
        actor: currentActor(),
      });
      if (!result.ok) {
        send(res, result.message === "包裹不存在" ? 404 : 400, result);
        return;
      }
      send(res, 200, result);
      return;
    },
  },
  {
    method: "POST",
    pattern: /^\/api\/packages\/([^/]+)\/complete\/undo$/,
    handle: async ({ req, res, db, match }) => {
      const undoCompleteMatch = match;
      const body = (await readBody(req)) as Record<string, unknown>;
      const result = await undoCompletePackage(db, undoCompleteMatch[1]!, {
        actor: currentActor(),
        note: body.note as string | undefined,
      });
      if (!result.ok) {
        send(
          res,
          result.message === "包裹不存在" ? 404 : 400,
          result,
        );
        return;
      }
      send(res, 200, result);
      return;
    },
  },
  {
    method: "GET",
    pattern: /^\/api\/packages\/([^/]+)\/legs$/,
    handle: async ({ res, db, match }) => {
      const legsListMatch = match;
      const rows = await listPackageLegs(db, legsListMatch[1]!);
      send(res, 200, { ok: true, legs: rows.map((l) => ({ ...l, carrier: realCarrier(l.carrier, l.trackingNo) || null })) });
      return;
    },
  },
  {
    method: "POST",
    pattern: /^\/api\/packages\/([^/]+)\/legs$/,
    handle: async ({ req, res, db, match }) => {
      const legsListMatch = match;
      const body = (await readBody(req)) as Record<string, unknown>;
      const result = await openPackageLeg(db, legsListMatch[1]!, {
        carrier: body.carrier as string | undefined,
        trackingNo: body.trackingNo as string | undefined,
        stage: body.stage as string | undefined,
        origin: body.origin as string | undefined,
        destination: body.destination as string | undefined,
        latestSummary: body.latestSummary as string | undefined,
        actor: currentActor(),
      });
      send(res, result.ok ? 200 : 400, result);
      return;
    },
  },
  {
    // v2.58.0 运单详情「＋ 添加后续单号」：{ carrier?, trackingNo }
    method: "POST",
    pattern: /^\/api\/packages\/([^/]+)\/legs\/followup$/,
    handle: async ({ req, res, db, match }) => {
      const id = match[1]!;
      if (!UUID_RE.test(id)) return send(res, 404, { ok: false, message: "包裹不存在" });
      const body = (await readBody(req)) as Record<string, unknown>;
      const r = await addFollowupLeg(db, id, { carrier: body.carrier, trackingNo: body.trackingNo, actor: currentActor() });
      send(res, r.ok ? 200 : r.status, r);
    },
  },
  {
    // v2.58.0 删掉最后一段（填错了），恢复上一段的单号
    method: "DELETE",
    pattern: /^\/api\/packages\/([^/]+)\/legs\/([^/]+)$/,
    handle: async ({ res, db, match }) => {
      const id = match[1]!;
      const legId = match[2]!;
      if (!UUID_RE.test(id) || !UUID_RE.test(legId)) return send(res, 404, { ok: false, message: "运输段不存在" });
      const r = await removeLastPackageLeg(db, id, legId, currentActor());
      send(res, r.ok ? 200 : r.status, r);
    },
  },
  {
    method: "POST",
    pattern: /^\/api\/packages\/([^/]+)\/tracking$/,
    handle: async ({ req, res, db, match }) => {
      const trackingMatch = match;
      const body = (await readBody(req)) as Record<string, unknown>;
      const taken = UUID_RE.test(trackingMatch[1]!) ? await sameNumberInOrder(db, trackingMatch[1]!, String(body.trackingNo || "")) : null;
      if (taken) return send(res, 400, { ok: false, message: taken });
      const result = await setPackageTracking(db, trackingMatch[1]!, {
        trackingNo: String(body.trackingNo || ""),
        carrier:
          body.carrier === undefined
            ? undefined
            : String(body.carrier || ""),
        stage: body.stage as string | undefined,
        actor: currentActor(),
      });
      if (!result.ok) {
        send(
          res,
          result.message === "包裹不存在" ? 404 : 400,
          result,
        );
        return;
      }
      send(res, 200, result);
      return;
    },
  },
  {
    method: "POST",
    pattern: /^\/api\/packages\/([^/]+)\/correct-stage$/,
    handle: async ({ req, res, db, match }) => {
      const correctStageMatch = match;
      const body = (await readBody(req)) as Record<string, unknown>;
      const toStage = String(body.toStage || "").trim() as
        | "pending_ship"
        | "in_transit"
        | "awaiting_pickup"
        | "at_warehouse"
        | "delivered"
        | "cancelled"
        | "unknown";
      const result = await correctPackageStage(db, correctStageMatch[1]!, {
        toStage,
        reason: String(body.reason || ""),
        actor: currentActor(),
      });
      if (!result.ok) {
        send(
          res,
          result.message === "包裹不存在" ? 404 : 400,
          result,
        );
        return;
      }
      send(res, 200, result);
      return;
    },
  },
];
