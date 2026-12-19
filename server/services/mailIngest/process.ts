/** mailIngest · process (split from server/services/mailIngest.ts). */
import { isActionableMailClassification } from "../../../src/domain/classify.ts";
import { extractHasKeys, extractMail } from "../../../src/domain/extract.ts";
import { decideMatch } from "../../../src/domain/match.ts";
import type { MailClassification } from "../../../src/domain/types.ts";
import type { AppDb } from "../../db/client.ts";
import { sourceRecords } from "../../db/schema.ts";
import { applyMailExtractUpdate, createOrder, listMatchCandidates } from "../orders.ts";
import { createReviewItem } from "../reviewItems.ts";
import { and, eq, inArray } from "drizzle-orm";
import { classifySourceMail } from "./config.ts";
import { getSourceRecord } from "./sourceStore.ts";

function mapMatchReviewReason(
  reason: string,
): string {
  if (reason === "ambiguous_duplicates") return "ambiguous_merge_key";
  return reason;
}

/**
 * Conservative auto-process: clear platform+orderNo → try create order;
 * otherwise enqueue review. Never invents missing fields.
 */
/** Fresh processing lease — concurrent callers yield; stale allows T02 crash recovery. */
export const SOURCE_PROCESSING_LEASE_MS = 60_000;

function processingStartedAtMs(
  processResult: unknown,
): number | null {
  if (!processResult || typeof processResult !== "object") return null;
  const raw = (processResult as Record<string, unknown>).processingStartedAt;
  if (typeof raw !== "string" || !raw.trim()) return null;
  const t = Date.parse(raw);
  return Number.isFinite(t) ? t : null;
}

function finishedProcessReply(row: NonNullable<Awaited<ReturnType<typeof getSourceRecord>>>) {
  const prior = (row.processResult || {}) as Record<string, unknown>;
  const action =
    row.processStatus === "ignored"
      ? ("ignored" as const)
      : ((prior.action as string) || "already_processed");
  return {
    ok: true as const,
    action,
    idempotent: true as const,
    processResult: row.processResult,
  };
}

export async function processSourceRecord(db: AppDb, id: string) {
  const row = await getSourceRecord(db, id);
  if (!row) return { ok: false as const, message: "来源记录不存在" };

  // Source recorded ≠ business done (T02): only skip when already finished.
  // pending / processing / failed stay re-runnable; finished must be idempotent.
  if (row.processStatus === "processed" || row.processStatus === "ignored") {
    return finishedProcessReply(row);
  }

  // T01: atomic claim from pending/failed so concurrent workers do not both apply.
  if (row.processStatus === "pending" || row.processStatus === "failed") {
    const startedAt = new Date().toISOString();
    const claimed = await db
      .update(sourceRecords)
      .set({
        processStatus: "processing",
        processResult: {
          ...(typeof row.processResult === "object" && row.processResult
            ? (row.processResult as Record<string, unknown>)
            : {}),
          processingStartedAt: startedAt,
        },
      })
      .where(
        and(
          eq(sourceRecords.id, id),
          inArray(sourceRecords.processStatus, ["pending", "failed"]),
        ),
      )
      .returning({ id: sourceRecords.id });

    if (!claimed.length) {
      const latest = await getSourceRecord(db, id);
      if (!latest) return { ok: false as const, message: "来源记录不存在" };
      if (
        latest.processStatus === "processed" ||
        latest.processStatus === "ignored"
      ) {
        return finishedProcessReply(latest);
      }
      return {
        ok: true as const,
        action: "in_progress" as const,
        concurrent: true as const,
      };
    }
  } else if (row.processStatus === "processing") {
    const started = processingStartedAtMs(row.processResult);
    if (
      started !== null &&
      Date.now() - started < SOURCE_PROCESSING_LEASE_MS
    ) {
      return {
        ok: true as const,
        action: "in_progress" as const,
        concurrent: true as const,
      };
    }
    // Stale / missing lease → crash recovery re-entry (T02).
    await db
      .update(sourceRecords)
      .set({
        processStatus: "processing",
        processResult: {
          ...(typeof row.processResult === "object" && row.processResult
            ? (row.processResult as Record<string, unknown>)
            : {}),
          processingStartedAt: new Date().toISOString(),
          processingRecoveredAt: new Date().toISOString(),
        },
      })
      .where(eq(sourceRecords.id, id));
  }

  // B1: business writes (order / package / events / review / audit) and the
  // source-record outcome commit together. A crash or error rolls all of it
  // back, so the lease-based retry never sees a half-applied mail.
  try {
    return await db.transaction(async (tx) =>
      applySourceRecord(tx as unknown as AppDb, row),
    );
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    const priorFrom =
      row.processResult && typeof row.processResult === "object"
        ? (row.processResult as Record<string, unknown>).from
        : undefined;
    await db
      .update(sourceRecords)
      .set({
        processStatus: "failed",
        processResult: {
          ...(typeof priorFrom === "string" ? { from: priorFrom } : {}),
          action: "failed",
          error: message.slice(0, 500),
          failedAt: new Date().toISOString(),
        },
      })
      .where(eq(sourceRecords.id, id));
    return { ok: false as const, message };
  }
}

type SourceRow = NonNullable<Awaited<ReturnType<typeof getSourceRecord>>>;

function trustedSenders(): string[] {
  return String(process.env.MAIL_TRUSTED_SENDERS || "")
    .split(",")
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
}

function extractSenderAddress(from?: string | null): string {
  if (!from) return "";
  const angle = /<([^>]+)>/.exec(from);
  return (angle ? angle[1]! : from).trim().toLowerCase();
}

function isTrustedSender(from?: string | null): boolean {
  const allow = trustedSenders();
  if (!allow.length) return true;
  const addr = extractSenderAddress(from);
  if (!addr) return false;
  const at = addr.lastIndexOf("@");
  const domain = at >= 0 ? addr.slice(at + 1) : "";
  return allow.some((entry) => {
    if (entry.includes("@")) return addr === entry;
    const clean = entry.replace(/^@/, "").replace(/^\./, "");
    return domain === clean || domain.endsWith(`.${clean}`);
  });
}

async function applySourceRecord(db: AppDb, row: SourceRow) {
  const id = row.id;
  const priorResult =
    row.processResult && typeof row.processResult === "object"
      ? (row.processResult as Record<string, unknown>)
      : null;
  const from = typeof priorResult?.from === "string" ? priorResult.from : undefined;
  const classified =
    (row.classification as MailClassification | null) ||
    classifySourceMail({
      subject: row.subject,
      from,
      bodyText: row.rawText,
    });
  const actionable = isActionableMailClassification(classified);

  // Payment / marketing / unknown → ignore before running extraction (do not pollute 核实队列 or retain body)
  if (!actionable) {
    await db
      .update(sourceRecords)
      .set({
        processStatus: "ignored",
        rawText: null,
        processResult: {
          reason:
            classified === "payment"
              ? "payment_not_logistics"
              : "non_actionable_classification",
          classification: classified,
          warnings: [],
          extractEngine: "skipped",
        },
        classification: classified,
      })
      .where(eq(sourceRecords.id, id));
    return { ok: true as const, action: "ignored" as const };
  }

  const extracted = extractMail({
    subject: row.subject,
    from,
    bodyText: row.rawText,
  });
  const hasKeys = extractHasKeys(extracted);

  const proposed = {
    platform: extracted.platform || "邮件导入",
    orderNo: extracted.orderNo,
    orderedAt: extracted.orderedAt,
    currency: extracted.currency,
    amount: extracted.amount,
    notes: extracted.itemName || row.subject || undefined,
    status: extracted.statusHint,
    expectedDeliveryDate: extracted.eta,
    items: extracted.itemName
      ? [{ name: extracted.itemName, quantity: extracted.quantity || 1 }]
      : undefined,
    package:
      extracted.trackingNo || extracted.carrier
        ? {
            carrier: extracted.carrier,
            trackingNo: extracted.trackingNo,
            stage: "in_transit" as const,
          }
        : undefined,
    sourceRecordId: row.id,
    source: row.source || "mail",
    mail: {
      subject: row.subject || undefined,
      receivedAt:
        row.receivedAt instanceof Date
          ? row.receivedAt.toISOString()
          : row.receivedAt || undefined,
      source: row.source,
      externalId: row.externalId,
    },
    extract: {
      engine: extracted.engine,
      merchant: extracted.merchant,
    },
  };

  // Actionable logistics mail without extractable keys → human review
  if (!hasKeys) {
    const review = await createReviewItem(db, {
      reason: "extract_fail",
      candidates: [],
      proposed: {
        platform: proposed.platform,
        notes: proposed.notes,
        status: proposed.status,
        items: proposed.items,
        sourceRecordId: row.id,
        source: proposed.source,
        mail: proposed.mail,
        extract: proposed.extract,
      },
      sourceRecordId: row.id,
      actor: "mail_job",
    });
    await db
      .update(sourceRecords)
      .set({
        processStatus: "processed",
        processResult: {
          action: "review_enqueued",
          reviewItemId: review.id,
          reason: "extract_fail",
          classification: classified,
          extractEngine: extracted.engine,
          merchant: extracted.merchant,
        },
        classification: classified,
      })
      .where(eq(sourceRecords.id, id));
    return {
      ok: true as const,
      action: "review_enqueued" as const,
      reviewItemId: review.id,
    };
  }

  // P2-4: match against existing orders (merge / review / create)
  const matchExisting = await listMatchCandidates(db);
  const decision = decideMatch({
    platform: extracted.platform,
    orderNo: extracted.orderNo,
    carrier: extracted.carrier,
    trackingNo: extracted.trackingNo,
    existing: matchExisting,
  });

  if (
    (decision.result === "update" || decision.result === "create") &&
    !isTrustedSender(from)
  ) {
    const review = await createReviewItem(db, {
      reason: "untrusted_sender",
      candidates: decision.targetId
        ? [{ id: decision.targetId }]
        : (decision.candidateIds || []).map((oid) => ({ id: oid })),
      proposed,
      sourceRecordId: row.id,
      actor: "mail_job",
    });
    await db
      .update(sourceRecords)
      .set({
        processStatus: "processed",
        processResult: {
          action: "review_enqueued",
          reviewItemId: review.id,
          reason: "untrusted_sender",
          classification: classified,
          extractEngine: extracted.engine,
          merchant: extracted.merchant,
        },
        classification: classified,
      })
      .where(eq(sourceRecords.id, id));
    return {
      ok: true as const,
      action: "review_enqueued" as const,
      reviewItemId: review.id,
      matchReason: "untrusted_sender",
    };
  }

  if (decision.result === "update" && decision.targetId) {
    const updated = await applyMailExtractUpdate(db, decision.targetId, {
      status: extracted.statusHint,
      // Only pass itemName as notes — never overwrite with raw subject
      notes: extracted.itemName || undefined,
      currency: extracted.currency,
      amount: extracted.amount,
      orderedAt: extracted.orderedAt,
      expectedDeliveryDate: extracted.eta,
      latestSummary:
        extracted.statusHint ||
        extracted.itemName ||
        row.subject ||
        undefined,
      items: proposed.items as { name: string; quantity?: number }[] | undefined,
      package: proposed.package as
        | {
            carrier?: string;
            trackingNo?: string;
            stage?: "in_transit";
          }
        | undefined,
      actor: "mail_job",
      matchReason: decision.reason,
    });
    if (!updated.ok) {
      return { ok: false as const, message: updated.message };
    }
    await db
      .update(sourceRecords)
      .set({
        processStatus: "processed",
        processResult: {
          action: "order_updated",
          orderId: decision.targetId,
          matchReason: decision.reason,
          extractEngine: extracted.engine,
          merchant: extracted.merchant,
        },
        classification: classified,
      })
      .where(eq(sourceRecords.id, id));
    return {
      ok: true as const,
      action: "order_updated" as const,
      orderId: decision.targetId,
      matchReason: decision.reason,
    };
  }

  if (decision.result === "create") {
    const created = await createOrder(db, {
      platform: extracted.platform || proposed.platform,
      orderNo: extracted.orderNo,
      orderedAt: extracted.orderedAt,
      currency: extracted.currency,
      amount: extracted.amount,
      notes: proposed.notes as string | undefined,
      status: extracted.statusHint,
      expectedDeliveryDate: extracted.eta,
      items: proposed.items as
        | { name: string; quantity?: number }[]
        | undefined,
      package: proposed.package as
        | {
            carrier?: string;
            trackingNo?: string;
            stage?: "in_transit";
          }
        | undefined,
      actor: "mail_job",
    });
    if (!created.conflict) {
      await db
        .update(sourceRecords)
        .set({
          processStatus: "processed",
          processResult: {
            action: "order_created",
            orderId: created.order?.id,
            matchReason: decision.reason,
            extractEngine: extracted.engine,
            merchant: extracted.merchant,
          },
          classification: classified === "order" ? "order" : classified,
        })
        .where(eq(sourceRecords.id, id));
      return {
        ok: true as const,
        action: "order_created" as const,
        orderId: created.order?.id,
        matchReason: decision.reason,
      };
    }
    // Race / unique index: fall through to review
    const review = await createReviewItem(db, {
      reason:
        created.conflict === "ambiguous_merge_key"
          ? "ambiguous_merge_key"
          : "duplicate_merge_key",
      candidates:
        created.conflict === "duplicate_merge_key" && created.existing
          ? [{ id: created.existing.id, mergeKey: created.existing.mergeKey }]
          : ((created as { existingIds?: string[] }).existingIds || []).map(
              (oid) => ({ id: oid }),
            ),
      proposed,
      sourceRecordId: row.id,
      actor: "mail_job",
    });
    await db
      .update(sourceRecords)
      .set({
        processStatus: "processed",
        processResult: {
          action: "review_enqueued",
          reviewItemId: review.id,
          conflict: created.conflict,
          extractEngine: extracted.engine,
        },
        classification: "order_conflict",
      })
      .where(eq(sourceRecords.id, id));
    return {
      ok: true as const,
      action: "review_enqueued" as const,
      reviewItemId: review.id,
    };
  }

  // decision.result === "review" (missing_keys / ambiguous_*)
  const review = await createReviewItem(db, {
    reason: mapMatchReviewReason(decision.reason),
    candidates: (decision.candidateIds || []).map((oid) => ({ id: oid })),
    proposed,
    sourceRecordId: row.id,
    actor: "mail_job",
  });
  await db
    .update(sourceRecords)
    .set({
      processStatus: "processed",
      processResult: {
        action: "review_enqueued",
        reviewItemId: review.id,
        reason: decision.reason,
        classification: classified,
        extractEngine: extracted.engine,
        merchant: extracted.merchant,
      },
      classification: classified,
    })
    .where(eq(sourceRecords.id, id));
  return {
    ok: true as const,
    action: "review_enqueued" as const,
    reviewItemId: review.id,
    matchReason: decision.reason,
  };
}
