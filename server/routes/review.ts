/** review routes (moved verbatim from the old server/index.ts if-chain). */
import { currentActor } from "../identity.ts";
import type { Route } from "../http/router.ts";
import { readBody, send } from "../http/respond.ts";
import {
  confirmTrackingMissingKeyReviews,
  createReviewItem,
  ignoreNonLogisticsReviews,
  listReviewItems,
  resolveReviewItem,
} from "../services/reviewItems.ts";
import { finishNeeds, reopenNeeds } from "../services/mailIngest/needsAction.ts";
import { reviewAuto } from "../services/mailIngest/reviewSweep.ts";
import { refreshPackageTrackAfterLink } from "../services/trackRefresh.ts";

export const reviewRoutes: Route[] = [
  {
    method: "GET",
    pattern: "/api/review-items",
    handle: async ({ res, url, db }) => {
      const status = url.searchParams.get("status") || undefined;
      const includeClosed = url.searchParams.get("includeClosed") === "1";
      const rows = await listReviewItems(db, { status, includeClosed });
      send(res, 200, { ok: true, reviewItems: rows });
      return;
    },
  },
  {
    method: "GET",
    pattern: "/api/review-items/auto",
    handle: async ({ res, db }) => send(res, 200, { ok: true, ...(await reviewAuto(db)) }),
  },
  {
    method: "POST",
    pattern: "/api/review-items",
    handle: async ({ req, res, db }) => {
      const body = (await readBody(req)) as Record<string, unknown>;
      if (!body.reason || typeof body.reason !== "string") {
        send(res, 400, { ok: false, message: "reason 必填" });
        return;
      }
      const row = await createReviewItem(db, {
        reason: body.reason,
        candidates: body.candidates,
        proposed: body.proposed,
        sourceRecordId: body.sourceRecordId as string | undefined,
        actor: currentActor(),
      });
      send(res, 201, { ok: true, reviewItem: row });
      return;
    },
  },
  {
    // 首页「要你办的」：办好了，把这一行的几封一起收掉
    method: "POST",
    pattern: "/api/review-items/needs-done",
    handle: async ({ req, res, db }) => {
      const body = (await readBody(req)) as { ids?: unknown };
      const result = await finishNeeds(db, body?.ids, currentActor());
      send(res, result.ok ? 200 : 400, result);
    },
  },
  {
    method: "POST",
    pattern: "/api/review-items/needs-undo",
    handle: async ({ req, res, db }) => {
      const body = (await readBody(req)) as { ids?: unknown };
      const result = await reopenNeeds(db, body?.ids, currentActor());
      send(res, result.ok ? 200 : 400, result);
    },
  },
  {
    method: "POST",
    pattern: "/api/review-items/cleanup-non-logistics",
    handle: async ({ res, db }) => {
      const result = await ignoreNonLogisticsReviews(db, { actor: currentActor() });
      send(res, 200, result);
      return;
    },
  },
  {
    method: "POST",
    pattern: "/api/review-items/confirm-tracking",
    handle: async ({ res, db }) => {
      const result = await confirmTrackingMissingKeyReviews(db, {
        actor: currentActor(),
      });
      send(res, 200, result);
      return;
    },
  },
  {
    method: "POST",
    pattern: /^\/api\/review-items\/([^/]+)\/resolve$/,
    handle: async ({ req, res, db, match }) => {
      const reviewResolve = match;
      const body = (await readBody(req)) as Record<string, unknown>;
      const action = String(body.action || "");
      if (
        action !== "ignore" &&
        action !== "link_existing" &&
        action !== "confirm_create" &&
        action !== "split"
      ) {
        send(res, 400, {
          ok: false,
          message:
            "action 须为 ignore | link_existing | confirm_create | split",
        });
        return;
      }
      const result = await resolveReviewItem(db, reviewResolve[1]!, {
        action,
        targetOrderId: body.targetOrderId as string | undefined,
        note: body.note as string | undefined,
        platform: typeof body.platform === "string" ? body.platform : undefined,
        actor: currentActor(),
        expectedVersion:
          typeof body.expectedVersion === "number"
            ? body.expectedVersion
            : undefined,
      });
      // A tracking number just landed on an order: query it now so it shows
      // in 物流动态 without waiting for the next poll / daily sync.
      let track: Awaited<ReturnType<typeof refreshPackageTrackAfterLink>> | undefined;
      const side = (result.ok && !("already" in result && result.already)
        ? (result as { sideEffect?: { packageId?: string } }).sideEffect
        : undefined);
      if (action !== "ignore" && side?.packageId) {
        track = await refreshPackageTrackAfterLink(db, side.packageId, { actor: currentActor() });
      }
      const code = result.ok
        ? 200
        : "conflict" in result && result.conflict === "version_mismatch"
          ? 409
          : 400;
      send(res, code, track ? { ...result, track } : result);
      return;
    },
  },
];
