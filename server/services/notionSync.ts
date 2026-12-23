import { currentActor } from "../identity.ts";
import { desc, eq, inArray, sql } from "drizzle-orm";
import { decideMatch } from "../../src/domain/match.ts";
import {
  flatToNotionProperties,
  notionPayloadHash,
  notionPropertiesToFlat,
  orderToNotionFlat,
  isNonLogisticsImportPlatform,
  snapshotShipmentToFlat,
  type NotionMirrorFlat,
  type SnapshotShipmentLike,
} from "../../src/domain/notionMirror.ts";
import { buildMergeKey } from "../../src/domain/mergeKey.ts";
import { carrierName, platformName } from "../../shared/domain/names.ts";
import type { AppDb } from "../db/client.ts";
import {
  auditLogs,
  notionImportRows,
  notionMirrors,
  orders,
  syncRuns,
} from "../db/schema.ts";
import {
  createNotionRestClient,
  notionDatabaseId,
  NotionHttpError,
  notionConfigured,
  type NotionClient,
} from "./notionClient.ts";
import {
  applyMailExtractUpdate,
  createOrder,
  getOrder,
  listMatchCandidates,
} from "./orders.ts";
import { createReviewItem, listReviewItems } from "./reviewItems.ts";
import {
  claimMirrorLease,
  enqueueNotionMirrorJob,
  listDueMirrorJobs,
  recoverExpiredMirrorLeases,
  releaseMirrorLease,
} from "./syncJobs.ts";
import { withSyncLock } from "./syncRuns.ts";

export type NotionSyncMode = "all" | "retry" | "due" | "order";

export type NotionSyncOptions = {
  mode?: NotionSyncMode;
  orderId?: string;
  client?: NotionClient;
  databaseId?: string;
  actor?: string;
  /** Cap due/retry batch size (poller). */
  limit?: number;
  /** When false and no token/client, return configured:false instead of throwing. */
  requireClient?: boolean;
};

async function loadOrderMirrorInput(db: AppDb, orderId: string) {
  const full = await getOrder(db, orderId);
  if (!full) return null;
  return {
    id: full.id,
    platform: full.platform,
    orderNo: full.orderNo,
    mergeKey: full.mergeKey,
    status: full.status,
    currency: full.currency,
    amount: full.amount,
    fxRate: full.fxRate,
    notes: full.notes,
    latestSummary: full.latestSummary,
    orderedAt: full.orderedAt,
    expectedDeliveryDate: full.expectedDeliveryDate,
    updatedAt: full.updatedAt,
    items: (full.items || []).map((i) => ({
      name: i.name,
      quantity: i.quantity,
    })),
    packages: (full.packages || []).map((p) => ({
      carrier: p.carrier,
      trackingNo: p.trackingNo,
      latestSummary: p.latestSummary,
    })),
  };
}

async function upsertMirrorRow(
  db: AppDb,
  orderId: string,
  patch: {
    notionPageId?: string | null;
    notionUrl?: string | null;
    mergeKey?: string | null;
    payloadHash?: string | null;
    status: string;
    attempts?: number;
    lastError?: string | null;
    lastSyncedAt?: Date | null;
  },
) {
  const [existing] = await db
    .select()
    .from(notionMirrors)
    .where(eq(notionMirrors.orderId, orderId));

  if (existing) {
    const [row] = await db
      .update(notionMirrors)
      .set({
        notionPageId:
          patch.notionPageId !== undefined
            ? patch.notionPageId
            : existing.notionPageId,
        notionUrl:
          patch.notionUrl !== undefined ? patch.notionUrl : existing.notionUrl,
        mergeKey:
          patch.mergeKey !== undefined ? patch.mergeKey : existing.mergeKey,
        payloadHash:
          patch.payloadHash !== undefined
            ? patch.payloadHash
            : existing.payloadHash,
        status: patch.status,
        attempts:
          patch.attempts !== undefined ? patch.attempts : existing.attempts,
        lastError:
          patch.lastError !== undefined ? patch.lastError : existing.lastError,
        lastSyncedAt:
          patch.lastSyncedAt !== undefined
            ? patch.lastSyncedAt
            : existing.lastSyncedAt,
        updatedAt: new Date(),
      })
      .where(eq(notionMirrors.id, existing.id))
      .returning();
    return row!;
  }

  const [row] = await db
    .insert(notionMirrors)
    .values({
      orderId,
      notionPageId: patch.notionPageId ?? undefined,
      notionUrl: patch.notionUrl ?? undefined,
      mergeKey: patch.mergeKey ?? undefined,
      payloadHash: patch.payloadHash ?? undefined,
      status: patch.status,
      attempts: patch.attempts ?? 0,
      lastError: patch.lastError ?? undefined,
      lastSyncedAt: patch.lastSyncedAt ?? undefined,
    })
    .returning();
  return row!;
}

async function syncOneOrder(
  db: AppDb,
  client: NotionClient,
  databaseId: string,
  orderId: string,
  leaseOwner: string,
): Promise<"synced" | "skipped" | "failed" | "uncertain"> {
  await enqueueNotionMirrorJob(db, orderId);

  const input = await loadOrderMirrorInput(db, orderId);
  if (!input) {
    await upsertMirrorRow(db, orderId, {
      status: "failed",
      lastError: "订单不存在",
      attempts: 1,
    });
    return "failed";
  }

  const flat = orderToNotionFlat(input);
  const hash = notionPayloadHash(flat);
  const properties = flatToNotionProperties(flat);
  const [orderRow] = await db
    .select({ rowVersion: orders.rowVersion })
    .from(orders)
    .where(eq(orders.id, orderId));
  const targetVersion = orderRow?.rowVersion || 1;

  const [existing] = await db
    .select()
    .from(notionMirrors)
    .where(eq(notionMirrors.orderId, orderId));

  if (
    existing?.status === "synced" &&
    existing.payloadHash === hash &&
    existing.notionPageId &&
    (existing.syncedVersion || 0) >= targetVersion
  ) {
    return "skipped";
  }

  const claimed = await claimMirrorLease(db, orderId, leaseOwner);
  if (!claimed.ok) {
    return "skipped";
  }

  const attempts = (existing?.attempts || 0) + 1;
  let pageId = existing?.notionPageId || null;
  let pageUrl = existing?.notionUrl || null;
  let createdRemotely = false;

  try {
    // T04: always reconcile before create when uncertain or missing page id.
    if ((!pageId || existing?.status === "uncertain") && input.orderNo) {
      const found = await client.findPageByOrderNo({
        databaseId,
        orderNo: input.orderNo,
        platform: input.platform,
      });
      if (found) {
        pageId = found.id;
        pageUrl = found.url || pageUrl;
      }
    }

    if (pageId) {
      const updated = await client.updatePage({ pageId, properties });
      pageUrl = updated.url || pageUrl;
    } else {
      const created = await client.createPage({ databaseId, properties });
      pageId = created.id;
      pageUrl = created.url || null;
      createdRemotely = true;
    }

    // Simulate / harden: receipt write after remote success (T03/T04).
    try {
      await releaseMirrorLease(db, orderId, {
        status: "synced",
        notionPageId: pageId,
        notionUrl: pageUrl,
        mergeKey: input.mergeKey,
        payloadHash: hash,
        attempts,
        lastError: null,
        lastSyncedAt: new Date(),
        syncedVersion: targetVersion,
        targetVersion,
        nextAttemptAt: null,
      });
      return "synced";
    } catch (receiptErr) {
      // Remote may already exist; mark uncertain so next run reconciles (T04).
      await releaseMirrorLease(db, orderId, {
        status: "uncertain",
        notionPageId: createdRemotely ? null : pageId,
        notionUrl: createdRemotely ? null : pageUrl,
        mergeKey: input.mergeKey,
        payloadHash: hash,
        attempts,
        lastError: `receipt_failed:${
          receiptErr instanceof Error ? receiptErr.message : String(receiptErr)
        }`.slice(0, 1000),
        nextAttemptAt: new Date(),
        targetVersion,
      });
      return "uncertain";
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    const httpErr = err instanceof NotionHttpError ? err : null;
    const authLike =
      (httpErr && (httpErr.status === 401 || httpErr.status === 403)) ||
      /401|403|unauthorized|forbidden|invalid.?token/i.test(message);
    const rateLimited =
      (httpErr && httpErr.status === 429) || /429|rate.?limit/i.test(message);
    const backoffMs =
      httpErr?.retryAfterMs ??
      Math.min(30, attempts) * 60_000;
    const nextAttemptAt = authLike
      ? null
      : new Date(Date.now() + Math.max(backoffMs, 5_000));
    await releaseMirrorLease(db, orderId, {
      // Auth: needs_attention (no auto retry). Transient/other: retry_wait + next_attempt_at.
      status: authLike ? "needs_attention" : "retry_wait",
      mergeKey: input.mergeKey,
      payloadHash: hash,
      attempts,
      lastError: (rateLimited ? `rate_limited:${message}` : message).slice(
        0,
        1000,
      ),
      notionPageId: pageId,
      notionUrl: pageUrl,
      targetVersion,
      nextAttemptAt,
    });
    return "failed";
  }
}

export async function runNotionMirrorSync(
  db: AppDb,
  options: NotionSyncOptions = {},
) {
  return withSyncLock("notion_mirror", () =>
    runNotionMirrorSyncUnlocked(db, options),
  );
}

async function runNotionMirrorSyncUnlocked(
  db: AppDb,
  options: NotionSyncOptions = {},
) {
  const mode: NotionSyncMode =
    options.mode ||
    (options.orderId ? "order" : "all");
  const actor = options.actor || "system";
  const databaseId = options.databaseId || notionDatabaseId();

  let client = options.client;
  if (!client) {
    if (!notionConfigured()) {
      if (options.requireClient === false) {
        return {
          ok: false as const,
          configured: false as const,
          message:
            "未配置 NOTION_TOKEN / NOTION_DATABASE_ID：本地 MVP 可继续使用；配置后即可推送镜像",
        };
      }
      return {
        ok: false as const,
        configured: false as const,
        message: "缺少 NOTION_TOKEN 或 NOTION_DATABASE_ID",
      };
    }
    client = createNotionRestClient();
  }

  const [run] = await db
    .insert(syncRuns)
    .values({
      kind: "notion_mirror",
      mode,
      status: "running",
    })
    .returning();

  const recovered = await recoverExpiredMirrorLeases(db);
  const leaseOwner = `notion-sync:${run!.id}`;

  let orderIds: string[] = [];
  if (mode === "order" && options.orderId) {
    orderIds = [options.orderId];
  } else if (mode === "due" || mode === "retry") {
    const due = await listDueMirrorJobs(db, {
      limit: options.limit ?? (mode === "due" ? 20 : 100),
    });
    orderIds = due.map((d) => d.orderId);
  } else {
    const all = await db.select({ id: orders.id }).from(orders);
    orderIds = all.map((o) => o.id);
  }

  let synced = 0;
  let failed = 0;
  let skipped = 0;
  let uncertain = 0;

  for (const orderId of orderIds) {
    const result = await syncOneOrder(
      db,
      client,
      databaseId,
      orderId,
      leaseOwner,
    );
    if (result === "synced") synced += 1;
    else if (result === "failed") failed += 1;
    else if (result === "uncertain") uncertain += 1;
    else skipped += 1;
  }

  const status =
    failed === 0 && uncertain === 0
      ? "ok"
      : synced + skipped > 0
        ? "partial"
        : "failed";

  await db
    .update(syncRuns)
    .set({
      status,
      total: orderIds.length,
      synced,
      failed: failed + uncertain,
      skipped,
      finishedAt: new Date(),
    })
    .where(eq(syncRuns.id, run!.id));

  await db.insert(auditLogs).values({
    actor,
    action: "notion.mirror_sync",
    objectType: "sync_run",
    objectId: run!.id,
    summary: `Notion 镜像 ${mode}: synced=${synced} failed=${failed} uncertain=${uncertain} skipped=${skipped} recovered=${recovered.length}`,
    diff: {
      mode,
      total: orderIds.length,
      synced,
      failed,
      uncertain,
      skipped,
      recoveredLeases: recovered.length,
    },
  });

  return {
    ok: true as const,
    configured: true as const,
    runId: run!.id,
    mode,
    total: orderIds.length,
    synced,
    failed,
    uncertain,
    skipped,
    recoveredLeases: recovered.length,
    status,
  };
}

/** Env-gated due-job drain (G4). Only runs when NOTION_MIRROR_MINUTES>0. */
export function startNotionMirrorPoller(db: AppDb) {
  const minutes = Number(process.env.NOTION_MIRROR_MINUTES || 0);
  if (!Number.isFinite(minutes) || minutes <= 0) {
    console.log(
      "Notion mirror poller disabled (set NOTION_MIRROR_MINUTES>0 to enable due-job drain).",
    );
    return null;
  }
  if (!notionConfigured()) {
    console.log(
      "Notion mirror poller skipped: NOTION_TOKEN / NOTION_DATABASE_ID not configured.",
    );
    return null;
  }
  const ms = Math.max(1, minutes) * 60_000;
  console.log(
    `Notion mirror poller enabled: every ${minutes} minute(s), mode=due.`,
  );
  let running = false;
  const tick = async () => {
    // B4: skip a tick while the previous one is still running.
    if (running) return;
    running = true;
    try {
      await runNotionMirrorSync(db, {
        mode: "due",
        actor: "notion-poller",
        requireClient: false,
        limit: 20,
      });
    } catch (err) {
      console.error("Notion mirror poller tick failed:", err);
    } finally {
      running = false;
    }
  };
  void tick();
  return setInterval(() => void tick(), ms);
}

export async function listNotionMirrors(db: AppDb) {
  return db
    .select()
    .from(notionMirrors)
    .orderBy(desc(notionMirrors.updatedAt));
}

/**
 * 看板同步条要的镜像状态（v2.2.1）：各状态的条数 + 需要处理的那几条
 * （failed / retry_wait / uncertain）。以前把所有镜像行（每单一行）都读出来再数，
 * 5000 单时每次 80–120 ms，而这个接口每次打开页面都要调。
 */
export async function notionMirrorAttention(db: AppDb) {
  const [counts, attention] = await Promise.all([
    db
      .select({ status: notionMirrors.status, n: sql<number>`count(*)::int` })
      .from(notionMirrors)
      .groupBy(notionMirrors.status),
    db
      .select()
      .from(notionMirrors)
      .where(inArray(notionMirrors.status, ["failed", "retry_wait", "uncertain"]))
      .orderBy(desc(notionMirrors.updatedAt)),
  ]);
  const byStatus = new Map(counts.map((c) => [c.status, Number(c.n)]));
  const total = [...byStatus.values()].reduce((a, b) => a + b, 0);
  return { byStatus, total, attention };
}

export async function listSyncRuns(db: AppDb, limit = 20) {
  return db
    .select()
    .from(syncRuns)
    .orderBy(desc(syncRuns.startedAt))
    .limit(limit);
}

/**
 * Stage Notion pages into notion_import_rows (P4-1). Does not create local orders.
 */
export async function stageNotionImportPages(
  db: AppDb,
  pages: { id: string; properties: Record<string, unknown> }[],
) {
  let staged = 0;
  let updated = 0;
  for (const page of pages) {
    const flat = notionPropertiesToFlat(page.properties);
    const mergeKey = buildMergeKey({
      platform: flat.购物平台,
      orderNo: flat.订单号,
    });
    const [existing] = await db
      .select()
      .from(notionImportRows)
      .where(eq(notionImportRows.notionPageId, page.id));
    if (existing) {
      await db
        .update(notionImportRows)
        .set({ flat, mergeKey: mergeKey ?? undefined, status: "staged" })
        .where(eq(notionImportRows.id, existing.id));
      updated += 1;
    } else {
      await db.insert(notionImportRows).values({
        notionPageId: page.id,
        mergeKey: mergeKey ?? undefined,
        flat,
        status: "staged",
      });
      staged += 1;
    }
  }
  return { staged, updated, total: pages.length };
}

export async function listNotionImportRows(db: AppDb) {
  return db
    .select()
    .from(notionImportRows)
    .orderBy(desc(notionImportRows.createdAt));
}

function statusToStage(status?: string | null) {
  if (status === "已签收") return "delivered" as const;
  if (status === "待集运") return "at_warehouse" as const;
  if (status === "待取件") return "awaiting_pickup" as const;
  if (status === "运输中") return "in_transit" as const;
  if (status === "待发货") return "pending_ship" as const;
  if (status === "已取消") return "cancelled" as const;
  return "in_transit" as const;
}

async function upsertImportRow(
  db: AppDb,
  notionPageId: string,
  flat: NotionMirrorFlat,
) {
  const mergeKey = buildMergeKey({
    platform: flat.购物平台,
    orderNo: flat.订单号,
  });
  const [existing] = await db
    .select()
    .from(notionImportRows)
    .where(eq(notionImportRows.notionPageId, notionPageId));
  if (existing) {
    const [row] = await db
      .update(notionImportRows)
      .set({
        flat,
        mergeKey: mergeKey ?? undefined,
        status: "staged",
      })
      .where(eq(notionImportRows.id, existing.id))
      .returning();
    return { row: row!, created: false };
  }
  const [row] = await db
    .insert(notionImportRows)
    .values({
      notionPageId,
      mergeKey: mergeKey ?? undefined,
      flat,
      status: "staged",
    })
    .returning();
  return { row: row!, created: true };
}

/** Stage rows from local Notion snapshot (`orders.json` shape). No token needed. */
export async function stageFromSnapshotOrders(
  db: AppDb,
  shipments: SnapshotShipmentLike[],
) {
  let staged = 0;
  let updated = 0;
  for (const shipment of shipments) {
    const pageId = shipment.pageId || shipment.id;
    if (!pageId) continue;
    const flat = snapshotShipmentToFlat(shipment);
    const { created } = await upsertImportRow(db, pageId, flat);
    if (created) staged += 1;
    else updated += 1;
  }
  await db.insert(auditLogs).values({
    actor: "system",
    action: "notion.import_stage_snapshot",
    objectType: "notion_import",
    summary: `快照暂存 ${shipments.length}：新增 ${staged}，更新 ${updated}`,
    diff: { total: shipments.length, staged, updated },
  });
  return { staged, updated, total: shipments.length };
}

export type ApplyImportOptions = {
  /** Apply only these import row ids; default = all staged */
  ids?: string[];
  actor?: string;
  /** Max rows to apply in one call (safety). */
  limit?: number;
};

/**
 * Apply staged Notion import rows into local orders (P4-1).
 * Uses decideMatch: create / update / review. Never invents merge keys.
 */
export async function applyNotionImportRows(
  db: AppDb,
  options: ApplyImportOptions = {},
) {
  const actor = options.actor || currentActor();
  const limit = options.limit ?? 500;
  let rows = await db.select().from(notionImportRows);
  if (options.ids?.length) {
    rows = rows.filter((r) => options.ids!.includes(r.id));
  } else {
    rows = rows.filter((r) => r.status === "staged");
  }
  rows = rows.slice(0, limit);

  let created = 0;
  let updated = 0;
  let reviewed = 0;
  let ignored = 0;
  let skipped = 0;
  const details: {
    id: string;
    action: string;
    orderId?: string;
    reason?: string;
  }[] = [];

  const openReviews = await listReviewItems(db, { status: "open" });
  const openImportPageIds = new Set(
    openReviews
      .map((r) => {
        const proposed = r.proposed as { pageId?: string; source?: string } | null;
        if (proposed?.source === "notion_import" && proposed.pageId) {
          return proposed.pageId;
        }
        return null;
      })
      .filter(Boolean) as string[],
  );

  for (const row of rows) {
    const flat = row.flat as NotionMirrorFlat;
    const platform = platformName(flat.购物平台);
    const orderNo = flat.订单号 || "";
    const carrier = carrierName(flat.物流公司) || undefined;
    const trackingNo = flat.运单号 || undefined;

    if (isNonLogisticsImportPlatform(platform)) {
      ignored += 1;
      details.push({
        id: row.id,
        action: "ignored",
        reason: "non_logistics_platform",
      });
      await db
        .update(notionImportRows)
        .set({ status: "ignored" })
        .where(eq(notionImportRows.id, row.id));
      continue;
    }

    const candidates = await listMatchCandidates(db);
    const decision = decideMatch({
      platform: platform || undefined,
      orderNo: orderNo || undefined,
      carrier,
      trackingNo,
      existing: candidates,
    });

    const pkg =
      trackingNo || carrier
        ? {
            carrier,
            trackingNo,
            stage: statusToStage(flat.订单状态),
          }
        : undefined;

    try {
      if (decision.result === "update" && decision.targetId) {
        const result = await applyMailExtractUpdate(db, decision.targetId, {
          status: flat.订单状态 || undefined,
          notes: flat.商品名称 || flat.备注 || undefined,
          currency: flat.币种 || undefined,
          amount: flat.金额 ?? undefined,
          orderedAt: flat.下单日期 || undefined,
          expectedDeliveryDate: flat.预计送达日期 || undefined,
          latestSummary: flat.最新进展 || undefined,
          items: flat.商品名称
            ? [{ name: flat.商品名称, quantity: 1 }]
            : undefined,
          package: pkg,
          actor,
          matchReason: decision.reason,
        });
        if (!result.ok) {
          ignored += 1;
          details.push({
            id: row.id,
            action: "ignored",
            reason: result.message,
          });
          await db
            .update(notionImportRows)
            .set({ status: "ignored" })
            .where(eq(notionImportRows.id, row.id));
          continue;
        }
        updated += 1;
        details.push({
          id: row.id,
          action: "updated",
          orderId: decision.targetId,
          reason: decision.reason,
        });
        await db
          .update(notionImportRows)
          .set({ status: "applied" })
          .where(eq(notionImportRows.id, row.id));
        continue;
      }

      if (decision.result === "create" && platform && orderNo) {
        const createdOrder = await createOrder(db, {
          platform,
          orderNo,
          orderedAt: flat.下单日期 || undefined,
          currency: flat.币种 || undefined,
          amount: flat.金额 ?? undefined,
          status: flat.订单状态 || "待核实",
          notes: flat.备注 || flat.商品名称 || undefined,
          expectedDeliveryDate: flat.预计送达日期 || undefined,
          items: flat.商品名称
            ? [{ name: flat.商品名称, quantity: 1 }]
            : undefined,
          package: pkg,
          actor,
        });
        if (createdOrder.conflict) {
          if (openImportPageIds.has(row.notionPageId)) {
            skipped += 1;
            details.push({
              id: row.id,
              action: "skipped",
              reason: "review_exists",
            });
            await db
              .update(notionImportRows)
              .set({ status: "review" })
              .where(eq(notionImportRows.id, row.id));
            continue;
          }
          await createReviewItem(db, {
            reason:
              createdOrder.conflict === "ambiguous_merge_key"
                ? "ambiguous_merge_key"
                : "duplicate_merge_key",
            candidates: createdOrder.existing
              ? [
                  {
                    id: createdOrder.existing.id,
                    mergeKey: createdOrder.existing.mergeKey,
                  },
                ]
              : ((createdOrder as { existingIds?: string[] }).existingIds || []).map(
                  (id) => ({ id }),
                ),
            proposed: { flat, source: "notion_import", pageId: row.notionPageId },
            actor,
          });
          openImportPageIds.add(row.notionPageId);
          reviewed += 1;
          details.push({
            id: row.id,
            action: "review",
            reason: createdOrder.conflict,
          });
          await db
            .update(notionImportRows)
            .set({ status: "review" })
            .where(eq(notionImportRows.id, row.id));
          continue;
        }
        created += 1;
        details.push({
          id: row.id,
          action: "created",
          orderId: createdOrder.order?.id,
          reason: decision.reason,
        });
        await db
          .update(notionImportRows)
          .set({ status: "applied" })
          .where(eq(notionImportRows.id, row.id));
        continue;
      }

      // review / missing keys — enqueue review, do not invent
      if (openImportPageIds.has(row.notionPageId)) {
        skipped += 1;
        details.push({
          id: row.id,
          action: "skipped",
          reason: "review_exists",
        });
        await db
          .update(notionImportRows)
          .set({ status: "review" })
          .where(eq(notionImportRows.id, row.id));
        continue;
      }
      await createReviewItem(db, {
        reason:
          decision.reason === "ambiguous_duplicates"
            ? "ambiguous_merge_key"
            : decision.reason === "ambiguous_tracking"
              ? "ambiguous_tracking"
              : "missing_keys",
        candidates: (decision.candidateIds || []).map((id) => ({ id })),
        proposed: { flat, source: "notion_import", pageId: row.notionPageId },
        actor,
      });
      openImportPageIds.add(row.notionPageId);
      reviewed += 1;
      details.push({
        id: row.id,
        action: "review",
        reason: decision.reason,
      });
      await db
        .update(notionImportRows)
        .set({ status: "review" })
        .where(eq(notionImportRows.id, row.id));
    } catch (err) {
      ignored += 1;
      details.push({
        id: row.id,
        action: "ignored",
        reason: err instanceof Error ? err.message : String(err),
      });
      await db
        .update(notionImportRows)
        .set({ status: "ignored" })
        .where(eq(notionImportRows.id, row.id));
    }
  }

  await db.insert(auditLogs).values({
    actor,
    action: "notion.import_apply",
    objectType: "notion_import",
    summary: `应用暂存：新建 ${created}，更新 ${updated}，核实 ${reviewed}，跳过 ${skipped}，忽略 ${ignored}`,
    diff: { created, updated, reviewed, skipped, ignored, total: rows.length },
  });

  return {
    ok: true as const,
    total: rows.length,
    created,
    updated,
    reviewed,
    skipped,
    ignored,
    details,
  };
}

export async function countNotionImportByStatus(db: AppDb) {
  const rows = await db.select().from(notionImportRows);
  const counts = {
    staged: 0,
    applied: 0,
    ignored: 0,
    review: 0,
    total: rows.length,
  };
  for (const r of rows) {
    if (r.status === "staged") counts.staged += 1;
    else if (r.status === "applied") counts.applied += 1;
    else if (r.status === "ignored") counts.ignored += 1;
    else if (r.status === "review") counts.review += 1;
  }
  return counts;
}

