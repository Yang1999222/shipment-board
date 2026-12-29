/** mailIngest · process (split from server/services/mailIngest.ts). */
import { isActionableMailClassification } from "../../../src/domain/classify.ts";
import { extractHasKeys, extractMail, preferFullerProductName, type MailExtract } from "../../../src/domain/extract.ts";
import { decideMatch } from "../../../src/domain/match.ts";
import type { MailClassification, MatchDecision } from "../../../src/domain/types.ts";
import { isOrderConfirmation, isReturnMail, orderLinesFromMails } from "../../../shared/domain/mailItems.ts";
import { carrierName } from "../../../shared/domain/names.ts";
import { readNeedsAction } from "../../../shared/domain/needsAction.ts";
import { RETURN_NO_ORDER } from "../../../shared/domain/returnMail.ts";
import { findSameOrders } from "../../../shared/domain/sameOrder.ts";
import type { AppDb } from "../../db/client.ts";
import { auditLogs, orders, sourceRecords } from "../../db/schema.ts";
import { applyMailExtractUpdate, createOrder, listMatchCandidates, trackingOwners, trackingText } from "../orders.ts";
import { createReviewItem } from "../reviewItems.ts";
import { ANOTHER_BOX, numberFromMail, packFromMails, tellsParcel } from "../orders/mailParcels.ts";
import { mergedInto } from "../orders/mergedInto.ts";
import { listedByHand, recounted } from "../orders/touched.ts";
import { splitOfMail, splitOrders, splitPieces, type SplitOrders } from "../orders/splitOrders.ts";
import { followMailQuantities, type MailExtractUpdateInput } from "../orders/writes.ts";
import { and, eq, inArray, isNotNull, or, sql } from "drizzle-orm";
import { fillFromMail, keptOrders, MAIL_KEEP, storedMails } from "./amounts.ts";
import { fillOrderDays } from "./orderDays.ts";
import { newerArrivalKnown } from "./arrivals.ts";
import { classifySourceMail } from "./config.ts";
import { applyKnownTracking } from "./knownTracking.ts";
import { listedIn, openReviewOf, pickSameOrder } from "./sameOrders.ts";
import { isDeadEnd, NO_KEYS } from "./deadEnd.ts";
import { NEEDS_ACTION } from "./needsRead.ts";
import { ruleOf, SENDER_USELESS } from "./senderRules.ts";
import { saveChanges, watchOrders } from "./changed.ts";
import { isTrustedSender } from "./senders.ts";
import { getSourceRecord, keepsMailBody } from "./sourceStore.ts";

function mapMatchReviewReason(
  reason: string,
): string {
  if (reason === "ambiguous_duplicates") return "ambiguous_merge_key";
  return reason;
}

/** 邮件里逐件列出的商品；没逐件列就用识别出来的那一个名字。 */
export function itemsOf(e: MailExtract): { name: string; quantity: number; unitPrice?: number }[] | undefined {
  if (!e.items?.length) return e.itemName ? [{ name: e.itemName, quantity: e.quantity || 1 }] : undefined;
  const one = e.items.length === 1;
  return e.items.map((l) => ({ name: (one && preferFullerProductName(l.name, e.itemName)) || l.name, quantity: l.quantity, unitPrice: l.unitPrice }));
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

/** 以前认出来的：这封信是哪一单的、说的是看板里哪个包裹（orders/mailParcels.ts 记的）。重新识别、中途出错都要留着，不然人删掉的包裹又会建回来。 */
function parcelBefore(result: unknown): { orderId?: string; packageId: string } | null {
  const { orderId, packageId } = (result ?? {}) as { orderId?: unknown; packageId?: unknown };
  return typeof packageId === "string" ? { packageId, ...(typeof orderId === "string" ? { orderId } : {}) } : null;
}

/** 人点过「这封有用」的：照买货的信读，读不出单号也进核实队列，不再当成没用的 */
const isWanted = (result: unknown): boolean => (result as { wanted?: unknown } | null)?.wanted === true;

/** 人在这封信上答过的：这封有用、转运费和退款「记了 / 不用记」。重读一遍也留着，不会又问。 */
export function answersBefore(result: unknown): Record<string, unknown> {
  const all = (result ?? {}) as Record<string, unknown>;
  return Object.fromEntries(["wanted", "forwarderFee", "refundMail"].flatMap((k) => (all[k] == null ? [] : [[k, all[k]]])));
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
  const was = parcelBefore(row.processResult);
  const answers = answersBefore(row.processResult);
  try {
    return await watchOrders(() => db.transaction(async (raw) => {
      const tx = raw as unknown as AppDb;
      const done = await applySourceRecord(tx, row);
      if (was && ("orderId" in done ? done.orderId : undefined) === was.orderId) await tx.update(sourceRecords).set({ processResult: sql`${sourceRecords.processResult} || jsonb_build_object('packageId', ${was.packageId}::text)` }).where(eq(sourceRecords.id, id));
      if (done.ok && done.action !== "ignored") {
        await fillFromMail(tx, id);
        await fillOrderDays(tx, id);
      }
      // 件数跟着信改好了，再分哪件在哪个包裹
      if (done.ok && (done.action === "order_updated" || done.action === "order_created") && done.orderId) await packFromMails(tx, done.orderId);
      if (Object.keys(answers).length) await tx.update(sourceRecords).set({ processResult: sql`${sourceRecords.processResult} || ${JSON.stringify(answers)}::jsonb` }).where(eq(sourceRecords.id, id));
      await saveChanges(tx, id);
      return done;
    }));
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    await db
      .update(sourceRecords)
      .set({
        processStatus: "failed",
        processResult: {
          action: "failed",
          error: message.slice(0, 500),
          failedAt: new Date().toISOString(),
          ...was,
          ...answers,
        },
      })
      .where(eq(sourceRecords.id, id));
    return { ok: false as const, message };
  }
}

/**
 * 件数能不能跟着信走：邮件自动建的单才行，手动录入的以人填的为准。
 * 改过商品、改过件数、点过「不用改」、还并着别的单的，件数是人定的，也不动。
 */
async function countsFollowMail(db: AppDb, orderId: string): Promise<boolean> {
  const logs = await db
    .select({ action: auditLogs.action, actor: auditLogs.actor, byHand: sql<boolean>`coalesce(${auditLogs.diff}->'patch'->'itemName' IS NOT NULL OR (${recounted}), false)` })
    .from(auditLogs)
    .where(and(eq(auditLogs.objectType, "order"), eq(auditLogs.objectId, orderId), inArray(auditLogs.action, ["order.create", "order.field_patch", "order.parcels", "order.merge", MAIL_KEEP])));
  const byMail = logs.some((l) => l.action === "order.create" && l.actor === "mail_job");
  if (!byMail || logs.some((l) => l.action === MAIL_KEEP || l.byHand)) return false;
  return !logs.some((l) => l.action === "order.merge") || !(await mergedInto(db, [orderId])).has(orderId);
}

const linkedTo = (orderId: string) => sql`${sourceRecords.processResult}->>'orderId' = ${orderId}`;
/** 来的时候同一个订单号有几张单、没算给哪张的确认信；别的都不在了，就是这一张的（「按邮件核对」也这样算）。 */
const leftTo = (orderId: string) => sql`(${sourceRecords.processResult}->>'action' = 'order_known' AND ${sourceRecords.processResult}->'orderIds' @> to_jsonb(${orderId}::text)
  AND NOT EXISTS (SELECT 1 FROM ${orders} WHERE ${orders.id}::text <> ${orderId} AND ${sourceRecords.processResult}->'orderIds' @> to_jsonb(${orders.id}::text)))`;

/**
 * 信里的商品和这一单的对不上名字时怎么办（见 MailExtractUpdateInput.unmatched）。
 * 一单几样分开发、又没有确认信的，每封发货信只写自己那样：对不上就是另一样。
 * 有确认信的，整单有哪些已经知道了；手动录的、人改过的，名字和件数以人的为准：都不多加。
 */
async function unmatchedItems(db: AppDb, orderId: string, split: SplitOrders, mail: { subject: string | null; trackingNo?: string }): Promise<MailExtractUpdateInput["unmatched"]> {
  const confirmed = isOrderConfirmation(mail.subject);
  if (isReturnMail(mail.subject) || (split.has(orderId) && (confirmed || split.holds(orderId, mail.trackingNo)))) return "skip";
  if (await listedByHand(db, orderId)) return "skip";
  if (confirmed || !(await countsFollowMail(db, orderId))) return "same";
  const earlier = await db.select({ subject: sourceRecords.subject }).from(sourceRecords).where(or(linkedTo(orderId), leftTo(orderId)));
  return earlier.some((m) => isOrderConfirmation(m.subject)) ? "same" : "other";
}

/** 同一件货分几个包裹发，每封发货信只写自己那几件：把这一单收到过的信合起来数。 */
async function countFromMails(db: AppDb, orderId: string, mailId: string, split: SplitOrders): Promise<void> {
  if (!(await countsFollowMail(db, orderId))) return;
  const mine = await db.select({ id: sourceRecords.id, linked: sql<boolean>`coalesce(${linkedTo(orderId)}, false)` }).from(sourceRecords).where(and(or(linkedTo(orderId), leftTo(orderId)), isNotNull(sourceRecords.rawText))).orderBy(sourceRecords.receivedAt, sourceRecords.id);
  const mails = await storedMails(db, mine.map((m) => m.id));
  const reads = split.countable(orderId, [...mails].map(([id, m]) => ({ id, ...m })));
  // 登记的件数是照算给它的那些信来的
  const counted = new Set(mine.flatMap((m) => (m.linked && m.id !== mailId ? [m.id] : [])));
  const [before, now] = [reads.filter((r) => counted.has(r.id)), reads].map((list) => orderLinesFromMails(list, preferFullerProductName));
  await followMailQuantities(db, orderId, before!, now!);
}

export type SourceRow = NonNullable<Awaited<ReturnType<typeof getSourceRecord>>>;

/** 从一封存下的信里读出单号、商品、要不要人去办，和准备写进看板的内容 */
export function readSource(row: SourceRow) {
  const extracted = extractMail({
    subject: row.subject,
    from: row.sender,
    linkHosts: row.linkHosts,
    bodyText: row.rawText,
    receivedAt: row.receivedAt,
    pasted: row.source === "manual",
  });
  // 付款通知只能看、不记账：人说它有用、归到单上了，里面的钱也不当成实付
  if ((row.classification ?? classifySourceMail({ subject: row.subject, bodyText: row.rawText, sender: row.sender })) === "payment") extracted.amount = extracted.currency = undefined;
  // 要人去办事的信（传资料、补凭证、补税）：归到单上也照样提醒
  const asks = readNeedsAction({ subject: row.subject, body: row.rawText, sender: row.sender }) !== null;
  // 「不交就取消」「交了才能送达」说的是后果，不是真的取消、送到了
  if (asks && (extracted.statusHint === "已取消" || extracted.statusHint === "已签收")) extracted.statusHint = undefined;
  // 退货、退款、换货的信：看板里没有这一单也不新建，有的只挂上去。真的取消了的照旧，建一张已取消的，晚到的确认信才不会当成新单
  const returned = isReturnMail(row.subject) && extracted.statusHint !== "已取消";
  // 读出来的到货日记在这封信上：后来的信改了日期要比先后，补读旧信也靠它认哪些读过
  const arrivalDay = extracted.eta ?? "";
  // 是亚马逊邮件但判断不了哪个站：可以更新已有订单，不能新建。
  const unknownSite = extracted.merchant === "amazon_unknown";

  const proposed = {
    platform: unknownSite ? "" : extracted.platform || "邮件导入",
    siteSource: extracted.siteSource,
    orderNo: extracted.orderNo,
    orderedAt: extracted.orderedAt,
    currency: extracted.currency,
    amount: extracted.amount,
    notes: extracted.itemName || row.subject || undefined,
    status: extracted.statusHint,
    expectedDeliveryDate: extracted.eta,
    items: itemsOf(extracted),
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

  return { extracted, asks, returned, arrivalDay, unknownSite, proposed };
}

async function applySourceRecord(db: AppDb, row: SourceRow) {
  const id = row.id;
  const classified =
    (row.classification as MailClassification | null) ||
    classifySourceMail({
      subject: row.subject,
      bodyText: row.rawText,
      sender: row.sender,
    });
  const rule = await ruleOf(db, row.sender);
  const wanted = isWanted(row.processResult) || rule === "useful";
  const actionable = isActionableMailClassification(classified) || wanted;

  // Payment / marketing / unknown → ignore before running extraction (do not pollute 核实队列 or retain body)
  if (!actionable) {
    await db
      .update(sourceRecords)
      .set({
        processStatus: "ignored",
        ...(keepsMailBody(classified, row.subject, row.rawText) ? {} : { rawText: null }),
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

  const { extracted, asks, returned, arrivalDay, unknownSite, proposed } = readSource(row);
  const hasKeys = extractHasKeys(extracted);

  // 说过这个发件人的信没用：信里写着看板里已有的单的照样认，别的收起来
  const useless = rule === "useless" && !isWanted(row.processResult);
  const drop = async () => {
    await db.update(sourceRecords).set({ processStatus: "ignored", ...(keepsMailBody("non_logistics", row.subject, row.rawText) ? {} : { rawText: null }), processResult: { arrivalDay, reason: SENDER_USELESS, classification: classified, warnings: [], extractEngine: extracted.engine, merchant: extracted.merchant }, classification: classified }).where(eq(sourceRecords.id, id));
    return { ok: true as const, action: "ignored" as const };
  };
  if (useless && !hasKeys) return drop();

  // 没单号、没订单号，也没说要人去办什么：进了核实队列也建不了单、对不上单，另外列着给人翻
  if (!hasKeys && !asks && !wanted && isDeadEnd({ merchant: extracted.merchant, subject: row.subject })) {
    await db
      .update(sourceRecords)
      .set({
        processStatus: "ignored",
        processResult: { arrivalDay, reason: NO_KEYS, classification: classified, warnings: [], extractEngine: extracted.engine, merchant: extracted.merchant },
        classification: classified,
      })
      .where(eq(sourceRecords.id, id));
    return { ok: true as const, action: "ignored" as const };
  }

  // Actionable logistics mail without extractable keys → human review
  if (!hasKeys) {
    const reason = asks ? NEEDS_ACTION : "extract_fail";
    const review = await createReviewItem(db, {
      reason,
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
          arrivalDay,
          action: "review_enqueued",
          reviewItemId: review.id,
          reason,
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

  // 只有单号的信（快递公司发的）：单号在看板里就并进去，一箱挂着几单的也认
  const known = extracted.orderNo ? [] : ((await trackingOwners(db, extracted.trackingNo ?? null)).get(trackingText(extracted.trackingNo)) ?? []);
  // P2-4: match against existing orders (merge / review / create)
  const ref = { platform: extracted.platform, orderNo: extracted.orderNo, carrier: carrierName(extracted.carrier) || undefined, trackingNo: extracted.trackingNo };
  const matchExisting = known.length ? [] : await listMatchCandidates(db, ref);
  let decision: MatchDecision = known.length ? { result: "update", reason: "tracking_fallback", targetId: known[0]!.orderId, candidateIds: [...new Set(known.map((k) => k.orderId))] } : decideMatch({ ...ref, existing: matchExisting });
  // 同一个订单号有几张单（分开留着的，或还没合并的）：合并键对得上也不能直接写，先认是哪张
  const several = known.length ? [] : [...new Set(findSameOrders(ref, matchExisting).map((o) => o.id))];
  if (several.length > 1) decision = { ...decision, candidateIds: several };
  // 拆开记的（「号-2」、拆分新建的）：信里的包裹已经记在那几张上，就更新那一张，不往整号那张再挂一个
  const confirmed = isOrderConfirmation(row.subject);
  const apart = await splitOfMail(db, ref, matchExisting.filter((o) => !several.includes(o.id)));
  const partIds = apart?.parts.map((p) => p.id) ?? [];
  if (useless && !known.length && !several.length && !partIds.length && !decision.targetId && !decision.candidateIds?.length) return drop();
  const held = !confirmed && apart?.holds(extracted.trackingNo) ? await pickSameOrder(db, [...partIds, ...several], { trackingNo: extracted.trackingNo, names: [] }) : null;

  if (
    (decision.result === "update" || decision.result === "create" || several.length > 1 || held) &&
    !isTrustedSender(row.sender)
  ) {
    const review = await createReviewItem(db, {
      reason: "untrusted_sender",
      candidates: (decision.candidateIds ?? (decision.targetId ? [decision.targetId] : [])).map((oid) => ({ id: oid })),
      proposed,
      sourceRecordId: row.id,
      actor: "mail_job",
    });
    await db
      .update(sourceRecords)
      .set({
        processStatus: "processed",
        processResult: {
          arrivalDay,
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

  const finish = async (result: Record<string, unknown>) => {
    await db.update(sourceRecords).set({ processStatus: "processed", processResult: { arrivalDay, ...result, extractEngine: extracted.engine, merchant: extracted.merchant }, classification: classified }).where(eq(sourceRecords.id, id));
  };
  // 归到单上了，要办的事还没办：另放一条，首页才看得到
  const remind = async (orderId: string) => {
    if (asks) await createReviewItem(db, { reason: NEEDS_ACTION, candidates: [{ id: orderId }], proposed, sourceRecordId: row.id, actor: "mail_job" });
  };
  // 确认信写的是整单，几张单都已经在看板里，没有要办的
  const knownAll = (orderIds: string[]) => finish({ action: "order_known", orderIds }).then(() => ({ ok: true as const, action: "order_known" as const }));
  const askWhich = async (reason: "same_order_unclear" | "split_parts_only", orderIds: string[]) => {
    const reviewItemId = (await openReviewOf(db, row.id)) ?? (await createReviewItem(db, { reason, candidates: orderIds.map((oid) => ({ id: oid })), proposed, sourceRecordId: row.id, actor: "mail_job" })).id;
    await finish({ action: "review_enqueued", reviewItemId, reason });
    return { ok: true as const, action: "review_enqueued" as const, reviewItemId, matchReason: reason };
  };

  // 看板里有「待填单号」的包裹：商家发货信里的单号填进去
  const fillEmpty = tellsParcel(row) ? (proposed.items ?? []) : undefined;
  // 信里的单号是哪个包裹的：说不准的不记，是另一个包裹的不填进等着的那几个
  const numbered = async (orderId: string) => {
    const seat = await numberFromMail(db, orderId, { id: row.id, ...proposed.package, items: proposed.items });
    if (seat.to === "leave" && seat.why) await db.insert(auditLogs).values({ actor: "mail_job", action: "order.mail_update", objectType: "order", objectId: orderId, summary: `信里写着单号 ${proposed.package!.trackingNo}，没有填：${seat.why}`, diff: { sourceRecordId: row.id, trackingNo: proposed.package!.trackingNo } });
    const another = seat.to === "another";
    if (another) await db.insert(auditLogs).values({ actor: "mail_job", action: "order.mail_update", objectType: "order", objectId: orderId, summary: ANOTHER_BOX, diff: { sourceRecordId: row.id } });
    return { package: seat.to === "leave" ? undefined : proposed.package, fillEmpty: seat.to === "new" ? undefined : fillEmpty, another };
  };
  /** 照这封信另建的那一箱，记在信上：再读一遍不多建，人删掉了也不建回来 */
  const madeBy = (seat: { another: boolean }, done: object) => (seat.another && "packageId" in done && done.packageId ? { packageId: done.packageId } : {});

  // 取消信要先认准是哪张：「号」和「号-2」都在的，不能默认是整号那张
  const cancelling = extracted.statusHint === "已取消";
  const pieces = cancelling && several.length ? [...new Set([...several, ...splitPieces(ref, matchExisting).map((o) => o.id)])] : several;
  if (pieces.length > 1 || held) {
    if (confirmed) return knownAll(several);
    const picked = held ?? await pickSameOrder(db, pieces, { trackingNo: extracted.trackingNo, names: (proposed.items ?? []).map((i) => i.name), cancelling });
    if (!picked) return askWhich("same_order_unclear", pieces);
    // 只更新物流、状态和到货日。金额、商品、件数是整单的还是这一张的，信里看不出来
    const orderId = picked.orderId;
    const matchReason = picked.owners ? "tracking_fallback" : "same_order_no";
    const seat = picked.owners ? { another: false } : await numbered(orderId);
    const updated = picked.owners
      ? await applyKnownTracking(db, picked.owners, { extracted: { eta: extracted.eta, statusHint: extracted.statusHint }, receivedAt: row.receivedAt })
      : await applyMailExtractUpdate(db, orderId, {
          status: extracted.statusHint,
          // 取消信要看是哪一样
          items: cancelling ? proposed.items : undefined,
          latestSummary: extracted.statusHint || undefined,
          expectedDeliveryDate: extracted.eta && !(await newerArrivalKnown(db, orderId, row.receivedAt)) ? extracted.eta : undefined,
          ...seat,
          actor: "mail_job",
          matchReason,
        });
    if (!updated.ok) return { ok: false as const, message: updated.message };
    await finish({ action: "order_updated", orderId, matchReason, ...madeBy(seat, updated) });
    await remind(orderId);
    return { ok: true as const, action: "order_updated" as const, orderId, matchReason };
  }

  // 整号那张不在、只有拆开记的几张：再新建，件数和金额就重复了。发货信写着新的快递单号、那几张又都有自己的包裹，才是还没记的那一箱
  if (apart && decision.result === "create") {
    if (confirmed && (await listedIn(db, partIds, proposed.items ?? []))) return knownAll(partIds);
    if (confirmed || !extracted.trackingNo || apart.parts.some((p) => !p.boxes.size)) return askWhich("split_parts_only", partIds);
  }

  if (decision.result === "update" && decision.targetId) {
    // 发货信的合计可能只是一个包裹的；空着的金额由 fillFromMail 看过这单所有的信再补
    const split = (proposed.items?.length || confirmed) && !known.length ? await splitOrders(db, [decision.targetId]) : null;
    // 同一个订单的另一张已经记了金额的，整单的数哪张都不写，不然加起来比实付多
    const wholeOrder = confirmed && !split?.paid(decision.targetId) && !(await keptOrders(db, [decision.targetId])).has(decision.targetId);
    const unmatched = split && proposed.items?.length ? await unmatchedItems(db, decision.targetId, split, { subject: row.subject, trackingNo: extracted.trackingNo }) : undefined;
    const seat = known.length ? { another: false } : await numbered(decision.targetId);
    const updated = known.length ? await applyKnownTracking(db, known, { extracted, receivedAt: row.receivedAt, items: returned ? undefined : proposed.items }) : await applyMailExtractUpdate(db, decision.targetId, {
      status: extracted.statusHint,
      // Only pass itemName as notes — never overwrite with raw subject
      notes: (unmatched !== "skip" && extracted.itemName) || undefined,
      unmatched,
      currency: wholeOrder || extracted.amount == null ? extracted.currency : undefined,
      amount: wholeOrder ? extracted.amount : undefined,
      orderedAt: extracted.orderedAt,
      // 旧信后进来（补拉更早的邮件）不能把新信改过的日期盖回去
      expectedDeliveryDate: extracted.eta && !(await newerArrivalKnown(db, decision.targetId, row.receivedAt)) ? extracted.eta : undefined,
      latestSummary:
        extracted.statusHint ||
        extracted.itemName ||
        row.subject ||
        undefined,
      items: returned ? undefined : proposed.items,
      amountIfEmpty: !wholeOrder,
      ...seat,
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
          arrivalDay,
          action: "order_updated",
          orderId: decision.targetId,
          matchReason: decision.reason,
          ...madeBy(seat, updated),
          extractEngine: extracted.engine,
          merchant: extracted.merchant,
        },
        classification: classified,
      })
      .where(eq(sourceRecords.id, id));
    await remind(decision.targetId);
    // 一箱挂着几单的，信里的件数分不清是哪单的
    if (proposed.items?.length && (decision.candidateIds?.length ?? 1) === 1) await countFromMails(db, decision.targetId, id, split ?? (await splitOrders(db, [decision.targetId])));
    return {
      ok: true as const,
      action: "order_updated" as const,
      orderId: decision.targetId,
      matchReason: decision.reason,
    };
  }

  // 要办的事里写的编号多半是转运商自己的，不是买东西的订单；退货、退款的信说的不是新买的：不新建，留着让人看
  if (decision.result === "create" && (asks || returned)) {
    const reason = asks ? NEEDS_ACTION : RETURN_NO_ORDER;
    const review = await createReviewItem(db, { reason, candidates: [], proposed, sourceRecordId: row.id, actor: "mail_job" });
    await finish({ action: "review_enqueued", reviewItemId: review.id, reason });
    return { ok: true as const, action: "review_enqueued" as const, reviewItemId: review.id, matchReason: reason };
  }

  if (decision.result === "create" && !unknownSite) {
    const created = await createOrder(db, {
      siteSource: extracted.siteSource,
      platform: extracted.platform || proposed.platform,
      orderNo: extracted.orderNo,
      orderedAt: extracted.orderedAt,
      currency: extracted.currency,
      amount: extracted.amount,
      notes: proposed.notes as string | undefined,
      status: extracted.statusHint,
      expectedDeliveryDate: extracted.eta,
      items: proposed.items,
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
            arrivalDay,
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
          arrivalDay,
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

  // decision.result === "review" (missing_keys / ambiguous_*)，或站点待定
  const reviewReason =
    unknownSite && !decision.reason.startsWith("ambiguous") ? "unknown_site" : decision.reason === "missing_keys" && (asks || returned) ? (asks ? NEEDS_ACTION : RETURN_NO_ORDER) : mapMatchReviewReason(decision.reason);
  const review = await createReviewItem(db, {
    reason: reviewReason,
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
        arrivalDay,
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
