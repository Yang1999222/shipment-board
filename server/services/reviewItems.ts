import { currentActor } from "../identity.ts";
import { and, desc, eq, inArray } from "drizzle-orm";
import { isNonLogisticsImportPlatform } from "../../src/domain/notionMirror.ts";
import { buildReviewTaskTitle } from "../../src/lib/reviewCard.ts";
import {
  normalizeReviewProposed,
  reviewProposedHasTracking,
  reviewSaysCancelled,
} from "../../src/lib/reviewProposed.ts";
import type { AppDb } from "../db/client.ts";
import { carrierKey } from "../../shared/domain/names.ts";
import { checkNewParcels } from "../../shared/domain/newParcels.ts";
import { needsText, senderWarning } from "../../shared/domain/needsAction.ts";
import { shownNote } from "../../shared/domain/orderNote.ts";
import { noteBefore, saveChanges, watchOrders } from "./mailIngest/changed.ts";
import { isDeadEnd } from "./mailIngest/deadEnd.ts";
import { needsOfSources } from "./mailIngest/needsRead.ts";
import {
  auditLogs,
  events,
  orderItems,
  orderPackages,
  orders,
  packages,
  reviewItems,
  sourceRecords,
  tasks,
} from "../db/schema.ts";
import {
  appendPackageEvent,
  createOrder,
  linkPackage,
  resolveOrderRef,
  applyMailExtractUpdate,
  sameNumberOrders,
  sameOrdersInLedger,
  trackingOwners,
  trackingText,
} from "./orders.ts";
import type { TrackingOwner } from "./orders.ts";
import { emptySeatFor, parcelOnceNumbered, waitingParcels } from "./orders/emptyParcel.ts";
import { askWhich } from "./orders/whichBox.ts";
import { ANOTHER_BOX, numberFromMail, packFromMails, tellsParcel } from "./orders/mailParcels.ts";
import { savedCarrier } from "./savedNames.ts";
import { cancelledText, choicesOf, describeChoices, orderLabel, statusOf, whichToCancel, type ReviewChoice } from "./reviewChoices.ts";
import { insertFreight, packageCosts } from "./costs.ts";
import { createTask } from "./tasks.ts";
import { isUuid } from "./trash.ts";

function asProposedRecord(value: unknown): Record<string, unknown> {
  if (value && typeof value === "object" && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
  return {};
}

/** 新增订单时一次填了几个包裹、撞上同一个订单号进来的；别的来路是空的。 */
function parcelsOf(proposed: Record<string, unknown>) {
  const r = proposed.parcels ? checkNewParcels(proposed.parcels) : null;
  return r?.ok && (r.parcels.length > 1 || r.parcels[0]!.fee) ? r.parcels : undefined;
}

/** 并进已有的单时，填的运费跟着单号走：那个包裹已经记过转运费的不再加；没单号的没处记，说一声。 */
async function carryFees(db: AppDb, proposed: Record<string, unknown>, at: Map<string, string>): Promise<string> {
  const left: string[] = [];
  for (const p of parcelsOf(proposed) ?? []) {
    if (!p.fee) continue;
    const packageId = at.get(p.trackingNo ?? "");
    const had = packageId ? (await packageCosts(db, packageId)).some((c) => c.kind === "forwarding_fee") : true;
    if (packageId && !had) await insertFreight(db, packageId, p.fee, orderedAtOf(proposed));
    else left.push(`${Number(p.fee.amount)} ${p.fee.currency}`);
  }
  return left.length ? `。填的运费 ${left.join("、")} 没有记，要记就打开这一单在「税费和转运费」里加` : "";
}

const orderedAtOf = (proposed: Record<string, unknown>): Date | undefined => {
  const d = new Date(String(proposed.orderedAt ?? ""));
  return Number.isFinite(d.getTime()) ? d : undefined;
};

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

type Numbered = { carrier?: string; /** 只写了承运商的是空的 */ trackingNo?: string; items: readonly { name: string; quantity?: number }[] };

/**
 * 人把信归到一单上，信里的单号记到哪个包裹，和自动收进来的信一样认：
 * - 信里有亚马逊的包裹编号，先听编号的（numberFromMail）：填进编号说的那个；那个已经删掉、签收、填着别的快递的，不填也不另建（left：为什么）。
 * - 单号已经在这一单上的，或者是哪个包裹前一段用过的（known），不另建。
 * - 不然照 seatFor 选：都还空着的填先建的，写了里面是哪几样的填装着它们的；都不是的，另建一个。
 * - 没写单号，看得出是又发了一箱的（another），另建一个等填单号。
 * - 几个都可能是、分不出来的（ask），请人自己填：填错了，以后的签收就记到别的商品上。
 */
async function boxOfNumber(db: AppDb, orderId: string, { trackingNo, carrier: by, items: list }: Numbered, mail?: { id: string; fromShop: boolean }): Promise<{ fillEmpty?: string | true; swap?: string; known?: string; ask?: Awaited<ReturnType<typeof askWhich>>; left?: string; another?: true }> {
  const items = list.map(({ name, quantity }) => ({ name, quantity: quantity ?? 1 }));
  const ask = async (ids: string[]) => {
    const { message, open } = await askWhich(db, orderId, ids, trackingNo);
    return { ask: { message: `${message}，再回来点一次`, open } };
  };
  const seat = mail ? await numberFromMail(db, orderId, { id: mail.id, trackingNo, carrier: by, items }) : null;
  if (seat?.to === "leave") return seat.unsure ? ask(seat.unsure) : { left: seat.why ?? "" };
  if (seat?.to === "another") return { another: true };
  if (!trackingNo || seat?.to === "new") return {};
  const no = trackingText(trackingNo);
  const now = await db.select({ no: packages.trackingNo }).from(orderPackages).innerJoin(packages, eq(packages.id, orderPackages.packageId)).where(eq(orderPackages.orderId, orderId));
  if (now.some((p) => trackingText(p.no) === no)) return {};
  const known = await parcelOnceNumbered(db, orderId, no);
  if (known) return { known };
  const into = await emptySeatFor(db, orderId, { trackingNo, carrier: by, items });
  if (into.id) return { fillEmpty: into.id, swap: into.swap };
  if (into.unsure) return ask(into.open);
  const carrier = carrierKey(await savedCarrier(db, by, trackingNo));
  const waiting = (await waitingParcels(db, orderId)).filter((p) => !carrier || !p.carrier?.trim() || carrierKey(p.carrier) === carrier);
  // 商家的单号不往转运那一段里填
  return waiting.length || mail?.fromShop ? {} : { fillEmpty: true };
}

/**
 * Accept internal order UUID or external 订单号 for review link_existing.
 */
export async function resolveTargetOrderId(db: AppDb, raw: string) {
  const resolved = await resolveOrderRef(db, raw);
  if (!resolved.ok && !String(raw || "").trim()) {
    return { ok: false as const, message: "还没选是哪一单" };
  }
  return resolved;
}

export type ReviewReason =
  | "duplicate_merge_key"
  | "ambiguous_merge_key"
  | "ambiguous_tracking"
  | "missing_keys"
  | "extract_fail"
  | "needs_action"
  | "return_no_order"
  | "unknown_site"
  | "manual";

export type CreateReviewInput = {
  reason: ReviewReason | string;
  candidates?: unknown;
  proposed?: unknown;
  sourceRecordId?: string;
  actor?: string;
  /** 马上就会收掉的，不建待办 */
  noTask?: boolean;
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
  return withHints(db, await withSourceMail(db, rows));
}

export type ReviewHints = {
  /** 看板里已经有的单：自己的单号对上的，或者信里提到的包裹；整单那张不在时，是拆开记的那几张（packageId 空着） */
  known: { orderId: string; packageId: string; name: string }[];
  /** 是它自己的单号对上了（不只是信里提到） */
  sameTracking: boolean;
  /** 没单号、没订单号，也没说要办什么：留着建不了单、对不上单 */
  deadEnd: boolean;
  /** 可能是看板里的哪几张，取消了的也在内。每张都要人自己点 */
  choices: ReviewChoice[];
  /** 转运商、快递来信要你办的事；不是就空着 */
  needs: { text: string; warning: string | null } | null;
};

/** 每条待核实的旁边写明看板里有没有：有就并进去，不用人自己去找。 */
async function withHints<T extends { status: string; reason: string; candidates: unknown; proposed: unknown; sourceRecordId: string | null; sourceMail: { subject: string | null } | null }>(db: AppDb, rows: T[]): Promise<(T & ReviewHints)[]> {
  const open = rows.filter((r) => r.status === "open");
  if (!open.length) return rows.map((r) => ({ ...r, known: [], sameTracking: false, deadEnd: false, choices: [], needs: null }));
  const owners = await trackingOwners(db);
  const ids = open.map((r) => r.sourceRecordId).filter((x): x is string => Boolean(x));
  const texts = new Map(ids.length ? (await db.select({ id: sourceRecords.id, text: sourceRecords.rawText }).from(sourceRecords).where(inArray(sourceRecords.id, ids))).map((r) => [r.id, r.text]) : []);
  const found = new Map<T, { own: TrackingOwner[]; all: TrackingOwner[] }>();
  for (const r of open) {
    const norm = normalizeReviewProposed(r.proposed);
    const own = norm.orderNo ? [] : (owners.get(trackingText(norm.trackingNo)) ?? []);
    const words = own.length ? [] : ((texts.get(r.sourceRecordId ?? "") ?? "").match(/[A-Za-z0-9-]{10,40}/g) ?? []);
    found.set(r, { own, all: own.length ? own : words.flatMap((w) => owners.get(trackingText(w)) ?? []) });
  }
  const orderIds = [...new Set([...found.values()].flatMap((f) => f.all.map((o) => o.orderId)))];
  const names = new Map<string, string>();
  if (orderIds.length) {
    for (const o of await db.select({ id: orders.id, notes: orders.notes, no: orders.orderNo }).from(orders).where(inArray(orders.id, orderIds))) names.set(o.id, shownNote(o.notes) || o.no || "没有名字的单");
    for (const i of await db.select({ id: orderItems.orderId, name: orderItems.name }).from(orderItems).where(inArray(orderItems.orderId, orderIds))) names.set(i.id, i.name);
  }
  // 只有拆开记的「号-2」：写出是哪几张，不然人点了新建，两边都算
  const partIds = (r: T) => (r.reason === "split_parts_only" && Array.isArray(r.candidates) ? (r.candidates as { id?: unknown }[]).map((c) => String(c?.id ?? "")).filter(isUuid) : []);
  const wanted = [...new Set(open.flatMap(partIds))];
  const partNo = new Map(wanted.length ? (await db.select({ id: orders.id, no: orders.orderNo }).from(orders).where(inArray(orders.id, wanted))).map((o) => [o.id, o.no ?? ""]) : []);
  const mayBe = await choicesOf(db, open, owners);
  const choice = await describeChoices(db, [...new Set([...mayBe.values()].flat())]);
  const asks = await needsOfSources(db, ids);
  return rows.map((r) => {
    const ask = r.status === "open" ? asks.get(r.sourceRecordId ?? "") : undefined;
    const needs = ask ? { text: needsText(ask.needs), warning: senderWarning([ask]) } : null;
    const choices = (mayBe.get(r) ?? []).flatMap((id) => choice.get(id) ?? []);
    const f = found.get(r);
    const parts = f ? partIds(r).filter((id) => partNo.has(id)) : [];
    if (parts.length) return { ...r, known: parts.map((id) => ({ orderId: id, packageId: "", name: partNo.get(id)! })), sameTracking: false, deadEnd: false, choices, needs };
    if (!f) return { ...r, known: [], sameTracking: false, deadEnd: false, choices, needs };
    const one = [...new Map(f.all.map((o) => [o.orderId, o])).values()];
    const norm = normalizeReviewProposed(r.proposed);
    const merchant = String(asProposedRecord(asProposedRecord(r.proposed).extract).merchant ?? "");
    return {
      ...r,
      known: one.map((o) => ({ orderId: o.orderId, packageId: o.packageId, name: names.get(o.orderId) ?? "" })),
      sameTracking: f.own.length > 0,
      choices,
      needs,
      deadEnd: !needs && r.sourceRecordId !== null && !norm.orderNo && !norm.trackingNo && !one.length && isDeadEnd({ merchant, subject: r.sourceMail?.subject }),
    };
  });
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
  if (!input.noTask) await createTask(db, {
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
    // 要你办的事不能跟着广告一起收掉
    if (item.needs || (!item.deadEnd && !reviewLooksNonLogistics(item.proposed))) continue;
    const result = await resolveReviewItem(db, item.id, {
      action: "ignore",
      note: item.deadEnd ? "批量收起：信里没有单号" : "批量清理：非物流/支付类",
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
    // 要人去办事的，建了单就不提醒了
    if (item.needs) continue;
    // 取消信不新建，留着让人看
    if (reviewSaysCancelled(item.proposed)) continue;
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

/** 收一条核实项。归到单上的，连带记下这封信把单子改成了什么样（「认错了」时要列给人看）。 */
export function resolveReviewItem(db: AppDb, id: string, input: ResolveInput) {
  return watchOrders(async () => {
    const done = await resolveItem(db, id, input);
    if (done.ok && !("already" in done) && done.item?.sourceRecordId) await saveChanges(db, done.item.sourceRecordId);
    return done;
  });
}

/** 点的是「新建」，单子却早就有了：处理记录里的说明 */
export const MERGED_NOTE = "已经在看板里，并进那一单";

async function resolveItem(db: AppDb, id: string, input: ResolveInput) {
  const item = await getReviewItem(db, id);
  if (!item) return { ok: false as const, message: "核实项不存在" };
  if (item.status !== "open") {
    return { ok: true as const, item, already: true as const, said: "这一条已经处理过了，没有再改" };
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
  /** 已经在看板里的（单号对上，或订单号对上），「新建」改成并进去：再建一单就重复了。真要另建走「拆分新建」。 */
  let merged = false;
  let linkTo = input.action === "link_existing" ? input.targetOrderId : undefined;
  /** 点完告诉人：做了什么、哪张单 */
  let said = "已收起";
  const cancelling = reviewSaysCancelled(proposed);
  if (cancelling && input.action !== "ignore") {
    // 取消信只能取消人点的那一张：新建没有意义，也不能替人选
    const ask = await whichToCancel(db, item, linkTo);
    if (ask) return { ok: false as const, message: ask };
  }

  if (input.action === "confirm_create") {
    const norm = normalizeReviewProposed(proposed);
    const owner = norm.orderNo ? undefined : (await trackingOwners(db, norm.trackingNo ?? null)).get(trackingText(norm.trackingNo))?.[0];
    if (owner) {
      merged = true;
      sideEffect = { orderId: owner.orderId, packageId: owner.packageId };
      said = `${norm.trackingNo} 已经在 ${await orderLabel(db, owner.orderId)} 上，没有新建`;
    } else {
      const ref = { platform: input.platform?.trim() || norm.platform, orderNo: norm.orderNo };
      const all = await sameNumberOrders(db, ref);
      // 单号太短、认不出同号的，合并键一样的那张还是要认
      const same = all.length ? all : await sameOrdersInLedger(db, ref);
      if (same.length > 1) return { ok: false as const, message: `看板里已经有 ${same.length} 张这个订单号的单，没有再新建。是同一单的，先在「重复的订单」里合并；本来就是分开的，选「关联已有」挑一张。` };
      linkTo = same[0]?.id;
    }
  }

  if (merged) {
    // 包裹已经在那一单上，不用再写
  } else if (input.action === "ignore") {
    // no side effect
  } else if (input.action === "link_existing" || linkTo) {
    if (!linkTo) {
      return { ok: false as const, message: "还没选是哪一单" };
    }
    merged = input.action !== "link_existing";
    const resolved = await resolveTargetOrderId(db, linkTo);
    if (!resolved.ok) {
      return { ok: false as const, message: resolved.message };
    }
    const targetOrderId = resolved.orderId;
    await noteBefore(db, targetOrderId);
    // 从「新建」转过来的，单号可能没写在 package 里（建单时也是这样认的）
    const pkg = (merged ? normalizeReviewProposed(proposed).package : proposed.package) as
      | { carrier?: string; trackingNo?: string; stage?: string }
      | undefined;
    const typed = parcelsOf(proposed) ?? [];
    const [mail] = item.sourceRecordId ? await db.select({ subject: sourceRecords.subject, sender: sourceRecords.sender }).from(sourceRecords).where(eq(sourceRecords.id, item.sourceRecordId)) : [];
    const into = (pkg?.trackingNo || pkg?.carrier) && !cancelling
      ? await boxOfNumber(db, targetOrderId, { carrier: pkg.carrier, trackingNo: pkg.trackingNo, items: (pkg.trackingNo && typed.find((p) => p.trackingNo === pkg.trackingNo)?.items) || (normalizeReviewProposed(proposed).items ?? []) }, mail && { id: item.sourceRecordId!, fromShop: tellsParcel(mail) })
      : {};
    if (into.ask) return { ok: false as const, ...into.ask };
    if (merged) {
      // 点的是「新建」：认出来的金额别丢，那一单没填才补
      const norm = normalizeReviewProposed(proposed);
      if (norm.amount != null) await applyMailExtractUpdate(db, targetOrderId, { amount: norm.amount, currency: norm.currency, amountIfEmpty: true, actor });
    }
    const name = await orderLabel(db, targetOrderId);
    if (cancelling) {
      // 取消信：人认了是这一单，就照信取消；信里的快递不往单上挂
      const was = await statusOf(db, targetOrderId);
      const done = await applyMailExtractUpdate(db, targetOrderId, { status: "已取消", items: proposed.items as { name: string; quantity?: number; unitPrice?: number }[] | undefined, actor });
      if (!done.ok) return { ok: false as const, message: done.message };
      const after = cancelledText(name, was === "已取消", "cancelNote" in done ? String(done.cancelNote) : "已取消");
      said = after.said;
      sideEffect = { orderId: targetOrderId, orderNo: resolved.orderNo, note: said, untouched: after.untouched };
    } else if (into.left === undefined && (pkg?.trackingNo || pkg?.carrier)) {
      const linked = into.known ? { id: into.known } : await linkPackage(db, targetOrderId, {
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
        fillEmpty: into.fillEmpty,
        swap: into.swap,
        // 新增订单时一次填了几个包裹的，单号是人填的
        letter: Boolean(mail) && !typed.length,
        items: (normalizeReviewProposed(proposed).items ?? []).map(({ name, quantity }) => ({ name, quantity: quantity ?? 1 })),
        arrived: normalizeReviewProposed(proposed).status === "已签收",
        another: into.another,
      });
      if (linked?.id && !into.known) {
        await seedLinkedPackageFromReview(db, linked.id, proposed);
      }
      said = into.known ? `${pkg.trackingNo} 说的是 ${name} 已有的那个包裹，没有另加` : pkg.trackingNo ? `${pkg.trackingNo} 已记到 ${name}` : into.another ? `已并进 ${name}。${ANOTHER_BOX}` : `已并进 ${name}`;
      // 一次填了几个包裹的：有单号的都挂上，不能只剩第一个
      const at = new Map<string, string>();
      if (pkg.trackingNo && linked?.id) at.set(trackingText(pkg.trackingNo), linked.id);
      const more = typed.filter((p) => p.trackingNo && p.trackingNo !== pkg.trackingNo);
      for (const p of more) {
        const to = await boxOfNumber(db, targetOrderId, { carrier: p.carrier || undefined, trackingNo: p.trackingNo!, items: p.items });
        if (to.ask) return { ok: false as const, ...to.ask };
        const next = to.known ? { id: to.known } : await linkPackage(db, targetOrderId, { carrier: p.carrier || undefined, trackingNo: p.trackingNo!, stage: "in_transit", linkSource: "review", fillEmpty: to.fillEmpty, swap: to.swap });
        if (next?.id && !to.known) await seedLinkedPackageFromReview(db, next.id, { ...proposed, package: p });
        if (next?.id) at.set(p.trackingNo!, next.id);
      }
      if (more.length) said = `${[pkg.trackingNo, ...more.map((p) => p.trackingNo)].join("、")} 已记到 ${name}。哪件在哪个包裹，打开这一单再分一下`;
      said += await carryFees(db, proposed, at);
      sideEffect = {
        // packageId matches confirm_create so the UI can open 运单详情.
        packageId: linked?.id,
        linkedPackageId: linked?.id,
        orderId: targetOrderId,
        orderNo: resolved.orderNo,
      };
    } else {
      const left = into.left ? `单号 ${pkg!.trackingNo} 没有填：${into.left}` : "";
      said = merged ? `${name} 已经在看板里，并进去了，没有新建${left && `。${left}`}` : `这封信归到 ${name}，${left || "信里没有快递单号，单子没有改动"}`;
      said += await carryFees(db, proposed, new Map());
      sideEffect = { orderId: targetOrderId, orderNo: resolved.orderNo, note: said };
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
      // 从哪条核实建的，记在账号键和处理记录里；备注是给人看的，只写商品名
      notes: shownNote([norm.notes, input.note].filter(Boolean).join("；")) || undefined,
      expectedDeliveryDate: norm.expectedDeliveryDate,
      ...(parcelsOf(proposed) ? { parcels: parcelsOf(proposed) } : { items: norm.items, package: norm.package }),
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
    said = `已新建 ${orderNo}`;
  } else {
    return { ok: false as const, message: `未知 action：${input.action}` };
  }

  const updated = await closeReviewItem(db, item, {
    action: input.action,
    targetOrderId: input.targetOrderId,
    note: merged ? MERGED_NOTE : input.note,
    sideEffect,
    actor,
    resolvedBy,
  });
  // 归到单上了，就和自动收进来的信一样：信里写了包裹里是哪几样的，照着分好。自己分过的单不动
  if (input.action !== "ignore" && !cancelling && typeof sideEffect?.orderId === "string") await packFromMails(db, sideEffect.orderId);
  return { ok: true as const, item: updated, sideEffect, said, ...(merged ? { merged: true as const } : {}) };
}

/** 收起一条核实项：改状态、记审计、关掉它的待办。 */
export async function closeReviewItem(
  db: AppDb,
  item: { id: string; rowVersion: number },
  input: { action: ResolveAction | "auto_link" | "auto_done" | "handled"; targetOrderId?: string; note?: string; sideEffect?: Record<string, unknown>; actor: string; resolvedBy: string },
) {
  const at = new Date();
  const resolution = { action: input.action, targetOrderId: input.targetOrderId || null, note: input.note || null, sideEffect: input.sideEffect || null, at: at.toISOString() };
  const status = input.action === "ignore" ? "ignored" : "resolved";
  const [updated] = await db
    .update(reviewItems)
    .set({ status, resolution, resolvedBy: input.resolvedBy, resolvedAt: at, rowVersion: item.rowVersion + 1 })
    .where(eq(reviewItems.id, item.id))
    .returning();
  await db.insert(auditLogs).values({ actor: input.actor, action: "review.resolve", objectType: "review_item", objectId: item.id, summary: `核实${status}：${input.action}`, diff: resolution });
  await db
    .update(tasks)
    .set({ status: input.action === "ignore" ? "ignored" : "done", completedAt: at })
    .where(and(eq(tasks.objectType, "review_item"), eq(tasks.objectId, item.id), eq(tasks.status, "open")));
  return updated;
}
