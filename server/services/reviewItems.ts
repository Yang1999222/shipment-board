import { currentActor } from "../identity.ts";
import { and, desc, eq, inArray } from "drizzle-orm";
import { isNonLogisticsImportPlatform } from "../../src/domain/notionMirror.ts";
import { buildReviewTaskTitle } from "../../src/lib/reviewCard.ts";
import {
  normalizeReviewProposed,
  reviewProposedHasTracking,
} from "../../src/lib/reviewProposed.ts";
import type { AppDb } from "../db/client.ts";
import {
  auditLogs,
  events,
  reviewItems,
  sourceRecords,
  tasks,
} from "../db/schema.ts";
import {
  appendPackageEvent,
  createOrder,
  linkPackage,
  resolveOrderRef,
} from "./orders.ts";
import { createTask } from "./tasks.ts";

function asProposedRecord(value: unknown): Record<string, unknown> {
  if (value && typeof value === "object" && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
  return {};
}

/** Seed a first timeline node so 运单详情 is not empty after link. */
async function seedLinkedPackageFromReview(
  db: AppDb,
  packageId: string,
  proposed: unknown,
) {
  const existing = await db
    .select({ id: events.id })
    .from(events)
    .where(
      and(eq(events.objectType, "package"), eq(events.objectId, packageId)),
    )
    .limit(1);
  if (existing.length) return;

  const p = asProposedRecord(proposed);
  const mail = asProposedRecord(p.mail);
  const notes = String(p.notes || "").trim();
  const subject = String(mail.subject || "").trim();
  const summary =
    notes ||
    subject ||
    (() => {
      const pkg = asProposedRecord(p.package);
      const trackingNo = String(pkg.trackingNo || "").trim();
      const carrier = String(pkg.carrier || "").trim();
      if (trackingNo && carrier) return `已关联运单 ${carrier} · ${trackingNo}`;
      if (trackingNo) return `已关联运单 ${trackingNo}`;
      return "核实队列已关联到订单";
    })();
  const occurredRaw = mail.receivedAt || p.orderedAt;
  let occurredAt = new Date().toISOString();
  if (occurredRaw) {
    const ms = Date.parse(String(occurredRaw));
    if (Number.isFinite(ms)) occurredAt = new Date(ms).toISOString();
  }
  await appendPackageEvent(db, packageId, {
    occurredAt,
    summary: summary.slice(0, 500),
    eventType: "review_link",
    rawText: notes || subject || undefined,
    isUserConfirmed: true,
  });
}

/**
 * Accept internal order UUID or external 订单号 for review link_existing.
 */
export async function resolveTargetOrderId(db: AppDb, raw: string) {
  const resolved = await resolveOrderRef(db, raw);
  if (!resolved.ok && !String(raw || "").trim()) {
    return { ok: false as const, message: "link_existing 需要 targetOrderId" };
  }
  return resolved;
}

export type ReviewReason =
  | "duplicate_merge_key"
  | "ambiguous_merge_key"
  | "ambiguous_tracking"
  | "missing_keys"
  | "extract_fail"
  | "unknown_site"
  | "manual";

export type CreateReviewInput = {
  reason: ReviewReason | string;
  candidates?: unknown;
  proposed?: unknown;
  sourceRecordId?: string;
  actor?: string;
};

export type ResolveAction =
  | "ignore"
  | "link_existing"
  | "confirm_create"
  | "split";

export type ResolveInput = {
  action: ResolveAction;
  /** Required for link_existing */
  targetOrderId?: string;
  note?: string;
  actor?: string;
  resolvedBy?: string;
  /** Optimistic concurrency (T11); omit to skip check. */
  expectedVersion?: number;
  /** 用户在待核实里选的购物平台（亚马逊站点判断不了时必填） */
  platform?: string;
};

async function withSourceMail<T extends { sourceRecordId: string | null }>(
  db: AppDb,
  rows: T[],
) {
  const ids = [
    ...new Set(
      rows
        .map((r) => r.sourceRecordId)
        .filter((id): id is string => Boolean(id)),
    ),
  ];
  if (!ids.length) {
    return rows.map((r) => ({ ...r, sourceMail: null }));
  }
  const sources = await db
    .select({
      id: sourceRecords.id,
      subject: sourceRecords.subject,
      source: sourceRecords.source,
      receivedAt: sourceRecords.receivedAt,
      externalId: sourceRecords.externalId,
    })
    .from(sourceRecords)
    .where(inArray(sourceRecords.id, ids));
  const byId = new Map(sources.map((s) => [s.id, s]));
  return rows.map((r) => {
    const src = r.sourceRecordId ? byId.get(r.sourceRecordId) : undefined;
    return {
      ...r,
      sourceMail: src
        ? {
            subject: src.subject,
            source: src.source,
            receivedAt: src.receivedAt,
            externalId: src.externalId,
          }
        : null,
    };
  });
}

export async function listReviewItems(
  db: AppDb,
  filters?: { status?: string; includeClosed?: boolean },
) {
  let rows;
  if (filters?.status) {
    rows = await db
      .select()
      .from(reviewItems)
      .where(eq(reviewItems.status, filters.status))
      .orderBy(desc(reviewItems.createdAt));
  } else if (filters?.includeClosed) {
    rows = await db
      .select()
      .from(reviewItems)
      .orderBy(desc(reviewItems.createdAt));
  } else {
    rows = await db
      .select()
      .from(reviewItems)
      .where(eq(reviewItems.status, "open"))
      .orderBy(desc(reviewItems.createdAt));
  }
  return withSourceMail(db, rows);
}

export async function createReviewItem(db: AppDb, input: CreateReviewInput) {
  const [row] = await db
    .insert(reviewItems)
    .values({
      reason: input.reason,
      candidates: input.candidates ?? null,
      proposed: input.proposed ?? null,
      sourceRecordId: input.sourceRecordId,
      status: "open",
    })
    .returning();

  await db.insert(auditLogs).values({
    actor: input.actor || "system",
    action: "review.create",
    objectType: "review_item",
    objectId: row!.id,
    summary: `核实入队：${input.reason}`,
    diff: {
      reason: input.reason,
      candidates: input.candidates,
      proposed: input.proposed,
    },
  });

  // Surface in 今日待办 so homepage always shows action items.
  await createTask(db, {
    type: "review",
    title: buildReviewTaskTitle({
      reason: String(input.reason),
      proposed: input.proposed,
    }),
    objectType: "review_item",
    objectId: row!.id,
    source: "review",
    actor: input.actor || "system",
  });

  return row!;
}

export async function getReviewItem(db: AppDb, id: string) {
  const [row] = await db
    .select()
    .from(reviewItems)
    .where(eq(reviewItems.id, id));
  return row || null;
}

function asProposed(value: unknown): Record<string, unknown> {
  if (value && typeof value === "object" && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
  return {};
}

/** Detect payment / bank / marketing noise that should not clog 核实. */
export function reviewLooksNonLogistics(proposed: unknown): boolean {
  const p = asProposed(proposed);
  const flat = p.flat as Record<string, unknown> | undefined;
  const platform = String(flat?.["购物平台"] || p.platform || "").trim();
  if (isNonLogisticsImportPlatform(platform)) return true;
  const name = String(
    flat?.["商品名称"] || p.notes || p.itemName || "",
  );
  if (/信用卡|账单|还款|积分兑换|消费通知/.test(name)) return true;
  // Promo / lucky-bag / sale mails that slipped past classify into extract_fail
  if (
    /福袋|代購開搶|代购开抢|開搶|开抢|優惠碼|优惠码|Biggest Sale|Deals Are About To Disappear|FINAL REMINDER|% Off|限时优惠/i.test(
      name,
    )
  ) {
    return true;
  }
  const extract =
    p.extract && typeof p.extract === "object" && !Array.isArray(p.extract)
      ? (p.extract as Record<string, unknown>)
      : {};
  const pkg =
    p.package && typeof p.package === "object" && !Array.isArray(p.package)
      ? (p.package as Record<string, unknown>)
      : {};
  const flatKeys = asProposed(p.flat);
  const hasKey = Boolean(
    p.orderNo ||
      p.trackingNo ||
      extract.orderNo ||
      extract.trackingNo ||
      pkg.trackingNo ||
      flatKeys["运单号"] ||
      flatKeys["订单号"],
  );
  // Customer-service threads with no order/tracking keys cannot be actioned
  if (
    !hasKey &&
    /Shipping Order Inquiry|集運訂單查詢|集运订单查询/i.test(name)
  ) {
    return true;
  }
  return false;
}

/**
 * Bulk-ignore open review items that are clearly non-logistics (e.g. 招商银行).
 * Also closes linked 今日待办 tasks via resolveReviewItem(ignore).
 */
export async function ignoreNonLogisticsReviews(
  db: AppDb,
  options?: { actor?: string },
) {
  const actor = options?.actor || currentActor();
  const open = await listReviewItems(db, { status: "open" });
  let ignored = 0;
  const ids: string[] = [];
  for (const item of open) {
    if (!reviewLooksNonLogistics(item.proposed)) continue;
    const result = await resolveReviewItem(db, item.id, {
      action: "ignore",
      note: "批量清理：非物流/支付类",
      actor,
    });
    if (result.ok) {
      ignored += 1;
      ids.push(item.id);
    }
  }
  await db.insert(auditLogs).values({
    actor,
    action: "review.cleanup_non_logistics",
    objectType: "review_item",
    summary: `批量忽略非物流核实 ${ignored} 项`,
    diff: { ignored, ids },
  });
  return { ok: true as const, ignored, ids, scanned: open.length };
}

/**
 * Bulk confirm-create open reviews that already have a tracking number
 * (typical Buy&Ship 集运 / Notion missing_keys backlog).
 */
export async function confirmTrackingMissingKeyReviews(
  db: AppDb,
  options?: { actor?: string; reasons?: string[] },
) {
  const actor = options?.actor || currentActor();
  const reasons = new Set(
    options?.reasons?.length
      ? options.reasons
      : ["missing_keys", "extract_fail"],
  );
  const open = await listReviewItems(db, { status: "open" });
  let created = 0;
  let failed = 0;
  const ids: string[] = [];
  const errors: { id: string; message: string }[] = [];

  for (const item of open) {
    if (!reasons.has(item.reason)) continue;
    if (!reviewProposedHasTracking(item.proposed)) continue;
    if (reviewLooksNonLogistics(item.proposed)) continue;
    const result = await resolveReviewItem(db, item.id, {
      action: "confirm_create",
      note: "批量确认：有运单缺订单键",
      actor,
    });
    if (result.ok && !("already" in result && result.already)) {
      created += 1;
      ids.push(item.id);
    } else if (!result.ok) {
      failed += 1;
      errors.push({
        id: item.id,
        message: result.message || "创建失败",
      });
    }
  }

  await db.insert(auditLogs).values({
    actor,
    action: "review.confirm_tracking_bulk",
    objectType: "review_item",
    summary: `批量确认有运单核实 ${created} 项（失败 ${failed}）`,
    diff: { created, failed, ids, errors: errors.slice(0, 20) },
  });

  return {
    ok: true as const,
    created,
    failed,
    ids,
    errors,
    scanned: open.length,
  };
}

export async function resolveReviewItem(
  db: AppDb,
  id: string,
  input: ResolveInput,
) {
  const item = await getReviewItem(db, id);
  if (!item) return { ok: false as const, message: "核实项不存在" };
  if (item.status !== "open") {
    return { ok: true as const, item, already: true as const };
  }
  if (
    input.expectedVersion != null &&
    item.rowVersion !== input.expectedVersion
  ) {
    return {
      ok: false as const,
      conflict: "version_mismatch" as const,
      message: `核实版本冲突：当前 ${item.rowVersion}，提交 ${input.expectedVersion}`,
      currentVersion: item.rowVersion,
    };
  }

  const actor = input.actor || currentActor();
  const resolvedBy = input.resolvedBy || actor;
  const proposed = asProposed(item.proposed);
  let sideEffect: Record<string, unknown> | undefined;

  if (input.action === "ignore") {
    // no side effect
  } else if (input.action === "link_existing") {
    if (!input.targetOrderId) {
      return { ok: false as const, message: "link_existing 需要 targetOrderId" };
    }
    const resolved = await resolveTargetOrderId(db, input.targetOrderId);
    if (!resolved.ok) {
      return { ok: false as const, message: resolved.message };
    }
    const targetOrderId = resolved.orderId;
    const pkg = proposed.package as
      | { carrier?: string; trackingNo?: string; stage?: string }
      | undefined;
    if (pkg?.trackingNo || pkg?.carrier) {
      const linked = await linkPackage(db, targetOrderId, {
        carrier: pkg.carrier,
        trackingNo: pkg.trackingNo,
        stage: (pkg.stage as
          | "pending_ship"
          | "in_transit"
          | "awaiting_pickup"
          | "delivered"
          | "cancelled"
          | "unknown"
          | undefined) || "in_transit",
        linkSource: "review",
        fillEmpty: true,
      });
      if (linked?.id) {
        await seedLinkedPackageFromReview(db, linked.id, proposed);
      }
      sideEffect = {
        // packageId matches confirm_create so the UI can open 运单详情.
        packageId: linked?.id,
        linkedPackageId: linked?.id,
        orderId: targetOrderId,
        orderNo: resolved.orderNo,
      };
    } else {
      sideEffect = {
        orderId: targetOrderId,
        orderNo: resolved.orderNo,
        note: "已关联已有订单（无新运单可挂）",
      };
    }
  } else if (input.action === "confirm_create" || input.action === "split") {
    const norm = normalizeReviewProposed(proposed);
    const extract = asProposedRecord(asProposedRecord(proposed).extract);
    const picked = input.platform?.trim();
    if (!picked && extract.merchant === "amazon_unknown") {
      return {
        ok: false as const,
        message: "请先选是哪个亚马逊站",
      };
    }
    const platform = picked || norm.platform;
    if (!platform) {
      return {
        ok: false as const,
        message: "proposed.platform 缺失，无法强制创建",
      };
    }
    // Tracking-only reviews: use运单号 as order identity so merge key exists.
    const orderNo = norm.orderNo || norm.trackingNo || undefined;
    if (!orderNo && !norm.trackingNo) {
      return {
        ok: false as const,
        message: "缺少订单号与运单号，无法强制创建",
      };
    }
    // Avoid merge-key collision: tag accountKey so create is intentional split.
    const accountKey =
      norm.accountKey ||
      (norm.orderNo
        ? `review|${input.action}|${id.slice(0, 8)}`
        : `trk|${input.action}|${id.slice(0, 8)}`);
    const created = await createOrder(db, {
      siteSource: picked ? "manual" : (asProposedRecord(proposed).siteSource as string | undefined),
      platform,
      accountKey,
      orderNo,
      orderedAt: norm.orderedAt,
      currency: norm.currency,
      amount: norm.amount,
      status: norm.status || "运输中",
      notes:
        [
          norm.notes,
          input.note,
          !norm.orderNo && norm.trackingNo
            ? `以运单 ${norm.trackingNo} 作为订单键`
            : undefined,
          `核实${input.action === "split" ? "拆分" : "确认"}创建 #${id.slice(0, 8)}`,
        ]
          .filter(Boolean)
          .join("；") || undefined,
      expectedDeliveryDate: norm.expectedDeliveryDate,
      items: norm.items,
      package: norm.package,
      actor,
    });
    if (created.conflict) {
      return {
        ok: false as const,
        message: `强制创建仍冲突：${created.conflict}`,
        conflict: created.conflict,
      };
    }
    sideEffect = {
      orderId: created.order?.id,
      packageId: created.package?.id,
    };
  } else {
    return { ok: false as const, message: `未知 action：${input.action}` };
  }

  const resolution = {
    action: input.action,
    targetOrderId: input.targetOrderId || null,
    note: input.note || null,
    sideEffect: sideEffect || null,
    at: new Date().toISOString(),
  };

  const status = input.action === "ignore" ? "ignored" : "resolved";
  const [updated] = await db
    .update(reviewItems)
    .set({
      status,
      resolution,
      resolvedBy,
      resolvedAt: new Date(),
      rowVersion: item.rowVersion + 1,
    })
    .where(eq(reviewItems.id, id))
    .returning();

  await db.insert(auditLogs).values({
    actor,
    action: "review.resolve",
    objectType: "review_item",
    objectId: id,
    summary: `核实${status}：${input.action}`,
    diff: resolution,
  });

  // Close linked 今日待办 entries for this review item.
  await db
    .update(tasks)
    .set({
      status: input.action === "ignore" ? "ignored" : "done",
      completedAt: new Date(),
    })
    .where(
      and(
        eq(tasks.objectType, "review_item"),
        eq(tasks.objectId, id),
        eq(tasks.status, "open"),
      ),
    );

  return { ok: true as const, item: updated, sideEffect };
}
