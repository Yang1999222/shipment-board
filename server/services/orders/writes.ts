/** orders · writes (split from server/services/orders.ts). */
import { noteBefore } from "../mailIngest/changed.ts";
import { parseEventTime } from "../../../src/domain/eventTime.ts";
import { parseLooseDay, parseOrderedAt } from "../../../src/domain/orderInput.ts";
import { currentActor } from "../../identity.ts";
import { insertFreight } from "../costs.ts";
import { preferFullerProductName } from "../../../src/domain/extract.ts";
import { lockFields, mergeFieldsWithLocks, unlockFields } from "../../../src/domain/fields.ts";
import type { FieldLocks } from "../../../src/domain/fields.ts";
import { buildMergeKey, buildTrackingKey } from "../../../src/domain/mergeKey.ts";
import { mapOrderStatusToStage, stageGoesBack } from "../../../src/domain/status.ts";
import type { PackageStage } from "../../../src/domain/types.ts";
import { countFix, countLines, rowIds } from "../../../shared/domain/mailCounts.ts";
import type { OrderLine } from "../../../shared/domain/mailItems.ts";
import { carrierName, platformKey, platformName } from "../../../shared/domain/names.ts";
import { type CheckedParcel, newOrderLines } from "../../../shared/domain/newParcels.ts";
import { cleanOrderNo } from "../../../shared/domain/orderNo.ts";
import { shownNote } from "../../../shared/domain/orderNote.ts";
import { sameOrderKey } from "../../../shared/domain/sameOrder.ts";
import { foldRepeats, repeatsOf } from "../../../shared/domain/stock.ts";
import { enrichOrderProductFromMail } from "../productFromMail.ts";
import { carrierForNumber, savedCarrier, savedPlatform } from "../savedNames.ts";
import type { AppDb } from "../../db/client.ts";
import { auditLogs, orderItemAllocations, orderItems, orderPackages, orders, packages } from "../../db/schema.ts";
import { enqueueNotionMirrorJob } from "../syncJobs.ts";
import { and, eq, inArray } from "drizzle-orm";
import { normalizeCurrency } from "../../../src/fx/currencyCode.ts";
import { withBoxes } from "./boxes.ts";
import { dropMailDay } from "./fillDays.ts";
import { idsAfter, idsInOrder } from "./itemIds.ts";
import { refreshOrderStatus } from "./lifecycle.ts";
import { withOrder } from "./lock.ts";
import { backByShipMail, bornCancelled, cancelByMail, cancelState, CANCELLED, SHIPPED } from "./mailCancel.ts";
import { fixSwapped } from "./carrierSwap.ts";
import { emptySeatFor, parcelOnceNumbered } from "./emptyParcel.ts";
import { linkPackage } from "./packageOps.ts";
import { getOrder, sameNumberOrders, sameOrdersInLedger } from "./queries.ts";
import { amountTyped, type MoneyMove, sameMoney } from "./touched.ts";
import { keptApart } from "./apart.ts";
import { mergedInto } from "./mergedInto.ts";

const LOCKABLE_ORDER_FIELDS = [
  "notes",
  "amount",
  "currency",
  "expectedDeliveryDate",
  "latestSummary",
  "platform",
  "orderNo",
  // v2.5.0: edited on the detail page
  "orderedAt",
  "itemName",
] as const;

export function asFieldLocks(value: unknown): FieldLocks {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  const out: FieldLocks = {};
  for (const [key, meta] of Object.entries(value as Record<string, unknown>)) {
    if (!meta || typeof meta !== "object" || Array.isArray(meta)) continue;
    const m = meta as Record<string, unknown>;
    if (m.locked !== true) continue;
    out[key] = {
      locked: true,
      lockedAt: String(m.lockedAt || ""),
      lockedBy: String(m.lockedBy || currentActor()),
      reason: m.reason != null ? String(m.reason) : undefined,
    };
  }
  return out;
}

export type CreateOrderInput = {
  platform: string;
  /** 亚马逊站点的判断来源 */
  siteSource?: string;
  accountKey?: string;
  orderNo?: string;
  orderedAt?: string;
  currency?: string;
  amount?: string | number;
  status?: string;
  notes?: string;
  /** User note (备注); kept apart from notes, which mail ingest rewrites. */
  remark?: string;
  expectedDeliveryDate?: string;
  items?: { name: string; quantity?: number; unitPrice?: string | number; sku?: string }[];
  package?: {
    carrier?: string;
    trackingNo?: string;
    stage?: PackageStage;
  };
  /** 几个包裹、几样物品时用它，不用 items 和 package；先过 checkNewParcels */
  parcels?: CheckedParcel[];
  actor?: string;
};

/**
 * A Date the database can store, or undefined. `new Date("2026-12-10～12-12")`
 * is an Invalid Date, and drizzle's toISOString() on it threw "Invalid time
 * value" (v2.4.0); routes reject such text first, this guards other callers.
 */
function readableDate(v: unknown): Date | undefined {
  if (v == null || v === "") return undefined;
  // 只写了哪一天的（「2026/12/01」），存写的那天：直接 new Date 会按电脑的时区算，差一天
  const day = /^\s*\d{4}\s*\D\s*\d{1,2}\s*\D\s*\d{1,2}\s*日?\s*$/.test(String(v)) ? parseLooseDay(String(v)) : null;
  if (day) return new Date(`${day}T00:00:00Z`);
  if (v instanceof Date) return Number.isFinite(v.getTime()) ? v : undefined;
  // 没写年份的不猜，空着
  const d = /\d{4}/.test(String(v)) ? parseEventTime(v) : null;
  if (d) return d;
  const iso = parseOrderedAt(String(v));
  return iso ? new Date(iso) : undefined;
}

/** 几个包裹各建一条，商品按包裹分好；哪件在哪个包裹写进 order_item_allocations。返回第一个包裹。 */
async function insertParcels(tx: AppDb, orderId: string, parcels: readonly CheckedParcel[], stage: PackageStage, dead: boolean, orderedAt?: Date) {
  const { ensurePackageLeg } = await import("../packageLegs.ts");
  const boxes: (typeof packages.$inferSelect)[] = [];
  const at = Date.now();
  for (const [i, p] of parcels.entries()) {
    const carrier = (await carrierForNumber(tx, p.carrier, p.trackingNo)) || undefined;
    // 错开 1 毫秒：页面按关联的先后列包裹，一样的时间就排不出第 1 个、第 2 个
    const createdAt = new Date(at + i);
    const [pkg] = await tx
      .insert(packages)
      .values({ carrier, trackingNo: p.trackingNo, carrierTrackingKey: buildTrackingKey(carrier, p.trackingNo), stage: dead ? "cancelled" : p.trackingNo ? stage : "pending_ship", createdAt })
      .returning();
    await tx.insert(orderPackages).values({ orderId, packageId: pkg!.id, linkSource: "manual", createdAt });
    await ensurePackageLeg(tx, pkg!.id);
    if (p.fee) await insertFreight(tx, pkg!.id, p.fee, orderedAt);
    boxes.push(pkg!);
  }
  const lines = newOrderLines(parcels);
  const ids = idsInOrder(lines.length);
  const rows = await tx.insert(orderItems).values(lines.map((l, n) => ({ id: ids[n], orderId, name: l.name, quantity: l.quantity, unitPrice: l.unitPrice, cancelled: dead }))).returning({ id: orderItems.id });
  await tx.insert(orderItemAllocations).values(lines.flatMap((l, n) => l.boxes.map((b) => ({ orderItemId: rows[n]!.id, packageId: boxes[b.parcel]!.id, quantity: b.quantity }))));
  return boxes[0]!;
}

export async function createOrder(db: AppDb, given: CreateOrderInput) {
  // 只有一个包裹的，和以前的写法一样存
  const only = given.parcels?.length === 1 ? given.parcels[0]! : null;
  const input: CreateOrderInput = only
    ? { ...given, parcels: undefined, items: only.items.map((it) => ({ ...it, unitPrice: it.unitPrice ?? undefined })), package: { carrier: await carrierForNumber(db, only.carrier, only.trackingNo), trackingNo: only.trackingNo ?? undefined, stage: only.trackingNo ? statusToStage(given.status) : undefined } }
    : given;
  const platform = await savedPlatform(db, input.platform);
  const orderNo = cleanOrderNo(input.orderNo) || undefined;
  const ref = { platform, orderNo, accountKey: input.accountKey };
  const mergeKey = buildMergeKey(ref);

  if (mergeKey) {
    // 旧单存的可能是另一种写法（平台大小写、单号带前缀），键不一样也是同一单
    const same = await sameOrdersInLedger(db, ref);
    const existing = same.length ? await db.select().from(orders).where(inArray(orders.id, same.map((o) => o.id))) : [];
    if (existing.length === 1) {
      return {
        conflict: "duplicate_merge_key" as const,
        existing: existing[0],
      };
    }
    if (existing.length > 1) {
      return {
        conflict: "ambiguous_merge_key" as const,
        existingIds: existing.map((e) => e.id),
      };
    }
  }

  // T03: business row + mirror intent commit together (no orphan order without job).
  return db.transaction(async (tx) => {
    const dbTx = tx as unknown as AppDb;
    const [order] = await dbTx
      .insert(orders)
      .values({
        platform,
        siteSource: input.siteSource,
        accountKey: input.accountKey,
        orderNo,
        mergeKey: mergeKey ?? undefined,
        orderedAt: readableDate(input.orderedAt),
        currency: input.currency,
        amount: input.amount !== undefined ? String(input.amount) : undefined,
        status: input.status || "待发货",
        notes: input.notes,
        remark: normalizeRemark(input.remark),
        expectedDeliveryDate: input.expectedDeliveryDate,
        systemEta: input.expectedDeliveryDate,
      })
      .returning();

    const dead = input.status === CANCELLED;
    if (input.items?.length) {
      const ids = idsInOrder(input.items.length);
      await dbTx.insert(orderItems).values(
        input.items.map((it, n) => ({
          id: ids[n],
          orderId: order!.id,
          name: it.name,
          quantity: it.quantity ?? 1,
          unitPrice:
            it.unitPrice !== undefined ? String(it.unitPrice) : undefined,
          sku: it.sku,
          cancelled: dead,
        })),
      );
    }

    let pkg = null;
    // 填了运费、还没单号的，也先有个包裹，钱才有地方记
    if (input.package?.trackingNo || input.package?.carrier || only?.fee) {
      const trackingNo = input.package?.trackingNo;
      const carrier = (await savedCarrier(dbTx, input.package?.carrier, trackingNo)) || undefined;
      const carrierTrackingKey = buildTrackingKey(carrier, trackingNo);
      const [createdPkg] = await dbTx
        .insert(packages)
        .values({
          carrier,
          trackingNo,
          carrierTrackingKey: carrierTrackingKey ?? undefined,
          stage: dead ? "cancelled" : input.package?.stage || "pending_ship",
        })
        .returning();
      pkg = createdPkg;
      await dbTx.insert(orderPackages).values({
        orderId: order!.id,
        packageId: createdPkg!.id,
        linkSource: "manual",
      });
      const { ensurePackageLeg } = await import("../packageLegs.ts");
      await ensurePackageLeg(dbTx, createdPkg!.id);
      if (only?.fee) await insertFreight(dbTx, createdPkg!.id, only.fee, order!.orderedAt ?? undefined);
    }
    if (input.parcels?.length) pkg = await insertParcels(dbTx, order!.id, input.parcels, statusToStage(input.status) ?? "pending_ship", dead, order!.orderedAt ?? undefined);

    await dbTx.insert(auditLogs).values({
      actor: input.actor || currentActor(),
      action: "order.create",
      objectType: "order",
      objectId: order!.id,
      summary: `创建订单 ${mergeKey || order!.id}`,
      // 只有一个包裹的也留着页面交来的 parcels：几样东西是人列的（listedByHand）
      diff: { input: { ...input, parcels: given.parcels } },
    });

    if (dead) await bornCancelled(dbTx, order!.id, input.actor || currentActor());
    await refreshOrderStatus(dbTx, order!.id);
    await enqueueNotionMirrorJob(dbTx, order!.id);
    const full = await getOrder(dbTx, order!.id);
    return { conflict: null, order: full, package: pkg };
  });
}

function statusToStage(status?: string | null): PackageStage | undefined {
  return mapOrderStatusToStage(status);
}

export type MailExtractUpdateInput = {
  status?: string;
  notes?: string;
  currency?: string;
  amount?: string | number;
  orderedAt?: string;
  expectedDeliveryDate?: string;
  latestSummary?: string;
  items?: { name: string; quantity?: number; unitPrice?: number }[];
  /**
   * 信里的商品和单里的名字对不上时：same = 两边都只有一样就当同一样（不写就是它）；
   * other = 是另一样，列了价格就加一行；skip = 不是这一张的，不加
   */
  unmatched?: "same" | "other" | "skip";
  /** 发货、签收邮件里的合计可能只是这一个包裹的：只在订单还没金额时用 */
  amountIfEmpty?: boolean;
  package?: {
    carrier?: string;
    trackingNo?: string;
    stage?: PackageStage;
  };
  /** 商家的发货、派送、签收信里写的商品（没写的是 []）：单号先往「待填单号」的包裹里填，不另建 */
  fillEmpty?: { name: string; quantity: number; unitPrice?: number }[];
  /** 没写单号，但看得出是又发的一箱：另建一个等填单号 */
  another?: boolean;
  actor?: string;
  matchReason?: string;
};

/**
 * Apply extracted mail onto an existing order (P2-4 update path).
 * Empty incoming fields do not overwrite; locked human fields are preserved
 * and conflicting candidates are audited (T11).
 */
export function applyMailExtractUpdate(db: AppDb, orderId: string, input: MailExtractUpdateInput) {
  return withOrder(db, orderId, async (tx) => {
    await noteBefore(tx, orderId);
    return applyMail(tx, orderId, input);
  });
}

async function applyMail(db: AppDb, orderId: string, input: MailExtractUpdateInput) {
  const [existing] = await db
    .select()
    .from(orders)
    .where(eq(orders.id, orderId));
  if (!existing) {
    return { ok: false as const, message: "订单不存在" };
  }

  if (input.status === CANCELLED) return applyCancelMail(db, existing, input);
  const back = await backByShipMail(db, existing, input);
  // 还是取消的，又来一封确认、延误一类的信：最新动态不写成「待发货」
  const stillOff = existing.status === CANCELLED && !back && !SHIPPED.has(input.status ?? "");

  const keepAmount = Boolean(input.amountIfEmpty) && existing.amount != null;
  // 人填过、改过的金额（没锁的旧单也算），信不能改；信里写的不一样，记在下面的操作记录里
  const byMail = (input.actor ?? "mail_job") === "mail_job";
  const typed = byMail && !keepAmount && existing.amount != null && (input.amount != null || Boolean(input.currency)) && (await amountTyped(db, orderId));
  const sameAmount = typed && input.amount != null && Number(input.amount) === Number(existing.amount);
  const locks = asFieldLocks(existing.fieldLocks);
  const held: FieldLocks = typed ? { amount: { locked: true, lockedAt: "", lockedBy: "user" }, currency: { locked: true, lockedAt: "", lockedBy: "user" }, ...locks } : locks;
  // 看板自己记的那几句不参加比较；信里的名字不比现在的全，存着的备注就不动
  const own = shownNote(existing.notes) ?? undefined;
  const fuller = preferFullerProductName(own, input.notes) || input.notes || own;
  const sameName = own !== existing.notes && fuller === (preferFullerProductName(own) || own);
  const mergeResult = mergeFieldsWithLocks(
    {
      status: existing.status,
      notes: existing.notes,
      currency: existing.currency,
      amount: existing.amount,
      expectedDeliveryDate: existing.expectedDeliveryDate,
      latestSummary: existing.latestSummary,
      orderedAt: existing.orderedAt
        ? existing.orderedAt.toISOString()
        : undefined,
    },
    {
      status: input.status,
      notes: sameName ? undefined : fuller,
      currency: keepAmount ? undefined : input.currency,
      amount:
        input.amount !== undefined && input.amount !== null && !keepAmount && !sameAmount
          ? String(input.amount)
          : undefined,
      expectedDeliveryDate: input.expectedDeliveryDate,
      latestSummary: stillOff
        ? (existing.latestSummary && existing.latestSummary !== "待发货" ? undefined : CANCELLED)
        : input.latestSummary || (input.notes ? fuller : undefined),
      // 信的正文里写的下单日期只填空着的
      orderedAt: byMail && existing.orderedAt ? undefined : input.orderedAt,
    },
    held,
  );
  const merged = mergeResult.merged;
  // 没有包裹的旧单，「已签收」是人写的：晚到的信不能把它算回待发货
  const closed = existing.status === "已签收" && !(await db.$count(orderPackages, eq(orderPackages.orderId, orderId)));
  const money = { was: { amount: existing.amount, currency: existing.currency }, now: { amount: merged.amount as string | null, currency: merged.currency as string | null } } satisfies MoneyMove;

  await db
    .update(orders)
    .set({
      // 取消了的，只有真的发货了才变
      status: closed ? existing.status : existing.status === CANCELLED && !back ? CANCELLED : (merged.status as string) || existing.status,
      notes: (merged.notes as string | null) ?? existing.notes,
      currency: (merged.currency as string | null) ?? existing.currency,
      amount: (merged.amount as string | null) ?? existing.amount,
      expectedDeliveryDate:
        (merged.expectedDeliveryDate as string | null) ??
        existing.expectedDeliveryDate,
      // v2.19.0：手动锁定了也记下系统的新日期（恢复系统估算用）。
      systemEta: input.expectedDeliveryDate || existing.systemEta,
      latestSummary:
        (merged.latestSummary as string | null) ?? existing.latestSummary,
      orderedAt: readableDate(merged.orderedAt) ?? existing.orderedAt,
      updatedAt: new Date(),
    })
    .where(eq(orders.id, orderId));

  if (input.items?.length) {
    const currentItems = await db
      .select()
      .from(orderItems)
      .where(eq(orderItems.orderId, orderId));
    const lines = input.items.map((it) => ({ ...it, quantity: it.quantity ?? 1 }));
    // 还并着别的单的，商品和件数照的是人选的那张：名字对不上的不改名，也不加，由「按邮件核对」列出来。不然恢复以后两张单各有一份
    const unmatched = currentItems.length && (await mergedInto(db, [orderId])).has(orderId) ? "skip" : (input.unmatched ?? "same");
    const hits = countLines(foldRepeats(await withBoxes(db, currentItems)), lines, unmatched === "same");
    // 整单取消以后才补上的商品，也是取消的
    const allOff = existing.status === CANCELLED && !back && (await cancelState(db, orderId)).whole;
    let last = currentItems.map((i) => i.id).sort().at(-1);
    for (const it of lines) {
      const said = hits.get(it);
      if (said) {
        const hit = said.row;
        // v2.5.0: a name edited on the page (lock itemName) is not renamed by mail.
        const fuller = locks.itemName?.locked ? hit.name : preferFullerProductName(hit.name, it.name) || hit.name;
        // 标价只补空的。数量对不上不在这里改，也不多插一行（多一行就多算一份货），由「按邮件核对」列出来让人定
        const blank = said.rows.filter((r) => r.unitPrice == null).map((r) => r.priceRow);
        if (blank.length && it.unitPrice != null) await db.update(orderItems).set({ unitPrice: String(it.unitPrice) }).where(inArray(orderItems.id, blank));
        // 同名的几行一起改名：只改一行，库存会当成两样各算一份
        if (fuller !== hit.name) await db.update(orderItems).set({ name: fuller }).where(inArray(orderItems.id, rowIds(said.rows)));
        continue;
      }
      // 有几行都像、分不清的，和不是这一张的，不加
      if (said === null || unmatched === "skip") continue;
      // 没见过的商品：订单还没有明细，或者邮件逐件列了价格，才补一行
      if (currentItems.length && (it.unitPrice == null || locks.itemName?.locked)) continue;
      [last] = idsAfter(last, 1);
      await db.insert(orderItems).values({ id: last, orderId, name: it.name, quantity: it.quantity, unitPrice: it.unitPrice == null ? undefined : String(it.unitPrice), cancelled: allOff });
    }
  }

  let linkedPackageId: string | undefined;
  if (input.package?.trackingNo || input.package?.carrier) {
    const trackingKey = buildTrackingKey(carrierName(input.package.carrier), input.package.trackingNo);
    const linked = await db
      .select({ pkg: packages })
      .from(orderPackages)
      .innerJoin(packages, eq(orderPackages.packageId, packages.id))
      .where(eq(orderPackages.orderId, orderId));

    const already = linked.find((l) => {
      const key =
        buildTrackingKey(carrierName(l.pkg.carrier), l.pkg.trackingNo) || l.pkg.carrierTrackingKey;
      if (trackingKey && key === trackingKey) return true;
      return (
        input.package?.trackingNo &&
        l.pkg.trackingNo === input.package.trackingNo
      );
    });

    if (already) {
      linkedPackageId = already.pkg.id;
      const stage =
        input.package.stage || statusToStage(input.status) || undefined;
      // 信到得晚不代表事情发生得晚：阶段只往前走，已签收的不会被一封发货邮件改回运输中
      if (stage && stage !== already.pkg.stage && !stageGoesBack(already.pkg.stage, stage)) {
        await db
          .update(packages)
          .set({ stage, updatedAt: new Date() })
          .where(eq(packages.id, already.pkg.id));
      }
      if (input.fillEmpty) await fixSwapped(db, already.pkg, input.package.carrier);
    } else if ((linkedPackageId = await parcelOnceNumbered(db, orderId, input.package.trackingNo))) {
      // 合过箱、换过后续单号的，商家的信还写着前一段的：说的是那个包裹，不另建；它现在走到哪了，不看前一段的
    } else {
      const seat = input.fillEmpty && input.package.trackingNo ? await emptySeatFor(db, orderId, { trackingNo: input.package.trackingNo, carrier: input.package.carrier, items: input.fillEmpty }) : undefined;
      const pkg = await linkPackage(db, orderId, {
        carrier: input.package.carrier,
        trackingNo: input.package.trackingNo,
        stage:
          input.package.stage ||
          statusToStage(input.status) ||
          "in_transit",
        linkSource: "auto",
        items: input.fillEmpty,
        arrived: input.status === "已签收",
        another: input.another,
        fillEmpty: seat?.id,
        swap: seat?.swap,
        letter: true,
      });
      linkedPackageId = pkg?.id;
    }
  }

  await db.insert(auditLogs).values({
    actor: input.actor || "mail_job",
    action: "order.mail_update",
    objectType: "order",
    objectId: orderId,
    summary: mergeResult.conflicts.length
      ? `邮件匹配更新 ${input.matchReason || "update"}（${mergeResult.conflicts.length} 个人改过的字段和信里不一样，没有动）`
      : `邮件匹配更新 ${input.matchReason || "update"}`,
    diff: {
      input,
      linkedPackageId,
      applied: mergeResult.applied,
      skippedLocked: mergeResult.skippedLocked,
      conflicts: mergeResult.conflicts,
      ...(byMail && !sameMoney(money.was, money.now) ? { money } : {}),
    },
  });

  if (!closed) await refreshOrderStatus(db, orderId);
  // 别的信里有更全的商品名就补上
  await enrichOrderProductFromMail(db, orderId);
  return {
    ok: true as const,
    packageId: linkedPackageId,
    conflicts: mergeResult.conflicts,
    skippedLocked: mergeResult.skippedLocked,
  };
}

/** 取消信只管取消哪几样；金额、商品名、包裹、到货日都不看它的。只有快递单号对上的，说的多半是取件、配送，不算。 */
async function applyCancelMail(db: AppDb, order: typeof orders.$inferSelect, input: MailExtractUpdateInput) {
  const done = { ok: true as const, packageId: undefined, conflicts: [], skippedLocked: [] };
  if (input.matchReason === "tracking_fallback") return done;
  const { summary } = await cancelByMail(db, order.id, input.items ?? [], input.actor || "mail_job");
  await db.update(orders).set({
    // 没有商品明细的单，取消只能记在状态上
    ...(summary === CANCELLED ? { status: CANCELLED } : {}),
    ...(asFieldLocks(order.fieldLocks).latestSummary?.locked ? {} : { latestSummary: summary }), updatedAt: new Date(),
  }).where(eq(orders.id, order.id));
  await refreshOrderStatus(db, order.id);
  return { ...done, cancelNote: summary };
}

/**
 * 又来了一封信，件数跟着走。`before`、`now` 是这一单所有的信合起来的（不含、含这一封），所以同一封处理几遍也不会重复加。
 * 登记的和之前那些信说的一样才跟；不一样的是人定的，或者旧版本记错的，列在「按邮件核对」里等人点。
 * 要在锁着这一单的事务里调。
 */
export async function followMailQuantities(db: AppDb, orderId: string, before: readonly OrderLine[], now: readonly OrderLine[]): Promise<void> {
  const own = foldRepeats(await withBoxes(db, await db.select().from(orderItems).where(and(eq(orderItems.orderId, orderId), eq(orderItems.cancelled, false)))));
  const said = new Map([...countLines(own, before)].flatMap(([l, c]) => (c?.rows ?? []).map((r) => [r, l] as const)));
  const changed = [...countLines(own, now)].flatMap(([l, c]) => {
    if (!c) return [];
    const { row: i, had } = c;
    const last = said.get(i);
    // 分开买的几行要减，不知道减哪行，不动
    const follows = l.quantity > had ? !last || last.quantity === had : l.quantity < had && c.rows.length === 1 && l.exact && last?.quantity === had;
    return follows ? [{ itemId: i.id, name: i.name, from: had, to: l.quantity, ...countFix(c, l) }] : [];
  });
  if (!changed.length) return;
  for (const c of changed) await db.update(orderItems).set({ quantity: c.to - (c.besides ?? 0) }).where(inArray(orderItems.id, [c.itemId, ...(c.repeats ?? [])]));
  await db.insert(auditLogs).values({
    actor: "mail_job", action: "order.mail_quantity", objectType: "order", objectId: orderId,
    summary: `按来信改件数：${changed.map((c) => `「${c.name.slice(0, 40)}」${c.from} → ${c.to}`).join("，")}`, diff: { lines: changed },
  });
  await refreshOrderStatus(db, orderId);
}

export type PatchOrderFieldsInput = {
  /** v2.5.0 (detail page 编辑): 平台 / 订单号 also move the merge key. */
  platform?: string;
  orderNo?: string | null;
  /** ISO instant (routes run checkOrderFields first); null clears it. */
  orderedAt?: string | null;
  /** Renames the order's first item (adds one when there is none). */
  itemName?: string;
  notes?: string | null;
  amount?: string | number | null;
  currency?: string | null;
  expectedDeliveryDate?: string | null;
  latestSummary?: string | null;
  /** Fields to unlock (auditable). */
  unlock?: string[];
  /** Optimistic concurrency; omit to skip check. */
  expectedVersion?: number;
  actor?: string;
  reason?: string;
};

/**
 * Human patch: write values and lock changed fields so auto re-parse cannot overwrite (T11).
 */
export function patchOrderFields(db: AppDb, orderId: string, input: PatchOrderFieldsInput) {
  return withOrder(db, orderId, (tx) => patchFields(tx, orderId, input));
}

async function patchFields(db: AppDb, orderId: string, input: PatchOrderFieldsInput) {
  const [existing] = await db
    .select()
    .from(orders)
    .where(eq(orders.id, orderId));
  if (!existing) {
    return { ok: false as const, message: "订单不存在" };
  }
  if (
    input.expectedVersion != null &&
    existing.rowVersion !== input.expectedVersion
  ) {
    return {
      ok: false as const,
      conflict: "version_mismatch" as const,
      message: `版本冲突：当前 ${existing.rowVersion}，提交 ${input.expectedVersion}`,
      currentVersion: existing.rowVersion,
    };
  }

  const actor = input.actor || currentActor();
  let locks = asFieldLocks(existing.fieldLocks);
  if (input.unlock?.length) {
    locks = unlockFields(locks, input.unlock);
  }

  const patch: Record<string, unknown> = {};
  const lockedNow: string[] = [];
  const setNotes = Object.prototype.hasOwnProperty.call(input, "notes");
  const setAmount = Object.prototype.hasOwnProperty.call(input, "amount");
  const setCurrency = Object.prototype.hasOwnProperty.call(input, "currency");
  const setEta = Object.prototype.hasOwnProperty.call(
    input,
    "expectedDeliveryDate",
  );
  const setSummary = Object.prototype.hasOwnProperty.call(
    input,
    "latestSummary",
  );

  const has = (k: keyof PatchOrderFieldsInput) => Object.prototype.hasOwnProperty.call(input, k);
  if (has("platform") || has("orderNo")) {
    const typed = platformName(input.platform);
    // 只改大小写、空格的，照用户写的存；换成另一个平台的，跟着库里已有的写法
    const platform = !has("platform") ? existing.platform : platformKey(typed) === platformKey(existing.platform) ? typed : await savedPlatform(db, typed);
    const orderNo = has("orderNo") ? cleanOrderNo(input.orderNo) || null : existing.orderNo;
    if (!platform) return { ok: false as const, code: "invalid_field" as const, field: "platform", message: "购物平台不能为空" };
    const ref = { platform, orderNo, accountKey: existing.accountKey };
    let mergeKey = buildMergeKey(ref);
    if (mergeKey && mergeKey !== existing.mergeKey) {
      const clash = (await sameOrdersInLedger(db, ref)).filter((o) => o.id !== orderId);
      // 单号、平台没真的变（只是去掉前缀、换了写法）：早就重复着的另一张不拦，不然连金额都存不了；合并键撞了就先不换
      const moved = sameOrderKey(ref) !== sameOrderKey(existing) || platformKey(platform) !== platformKey(existing.platform);
      // 说过「不是重复的」也放行：要和同号的每一张都说过才算
      const others = moved && clash.length ? new Set([...clash, ...(await sameNumberOrders(db, ref))].map((o) => o.id).filter((id) => id !== orderId)) : new Set<string>();
      const apart = others.size ? await keptApart(db) : null;
      const allowed = !moved || (apart !== null && [...others].every((id) => apart(orderId, id)));
      if (allowed && clash.some((o) => o.mergeKey === mergeKey)) mergeKey = existing.mergeKey;
      if (!allowed && clash.length) {
        return {
          ok: false as const,
          conflict: "duplicate_merge_key" as const,
          message: `已有「${platform}」订单号 ${orderNo} 的另一笔订单，没有修改。是同一单的话，可以在「重复的订单」里合并。`,
        };
      }
    }
    if (has("platform")) {
      patch.platform = platform;
      if (platformKey(platform) !== platformKey(existing.platform)) patch.siteSource = "manual";
      lockedNow.push("platform");
    }
    if (has("orderNo")) {
      patch.orderNo = orderNo;
      lockedNow.push("orderNo");
    }
    patch.mergeKey = mergeKey ?? null;
  }
  if (has("orderedAt")) {
    const d = input.orderedAt ? new Date(input.orderedAt) : null;
    if (d && !Number.isFinite(d.getTime())) {
      return { ok: false as const, code: "invalid_field" as const, field: "orderedAt", message: "下单时间看不懂" };
    }
    patch.orderedAt = d;
    lockedNow.push("orderedAt");
  }
  // 信记的日期说的是旧号那一单
  else if (has("orderNo") && existing.orderedAt && !locks.orderedAt?.locked && (await dropMailDay(db, orderId, existing.orderedAt, patch.orderNo as string | null))) patch.orderedAt = null;
  const itemName = has("itemName") ? String(input.itemName ?? "").trim() : null;
  if (has("itemName") && !itemName) {
    return { ok: false as const, code: "invalid_field" as const, field: "itemName", message: "商品名称不能为空" };
  }
  if (itemName) lockedNow.push("itemName");
  if (setNotes) {
    patch.notes = input.notes;
    lockedNow.push("notes");
  }
  if (setAmount) {
    patch.amount =
      input.amount === null || input.amount === undefined
        ? null
        : String(input.amount);
    lockedNow.push("amount");
  }
  if (setCurrency) {
    patch.currency = input.currency;
    lockedNow.push("currency");
    // 锁定的汇率是「1 旧币种 = 多少人民币」，换了币种就不能再用：清掉，按下单那天的自动查
    if (existing.fxRate != null && normalizeCurrency(input.currency) !== normalizeCurrency(existing.currency)) patch.fxRate = null;
  }
  if (setEta) {
    // v2.19.0：第一次手动设定前，现在的日期是系统给的，先留到 system_eta。
    const wasManual = Boolean(asFieldLocks(existing.fieldLocks).expectedDeliveryDate?.locked);
    if (!wasManual && existing.expectedDeliveryDate) patch.systemEta = existing.expectedDeliveryDate;
    patch.expectedDeliveryDate = input.expectedDeliveryDate;
    lockedNow.push("expectedDeliveryDate");
  }
  if (setSummary) {
    patch.latestSummary = input.latestSummary;
    lockedNow.push("latestSummary");
  }

  const toLock = lockedNow.filter((f) =>
    (LOCKABLE_ORDER_FIELDS as readonly string[]).includes(f),
  );
  if (toLock.length) {
    locks = lockFields(locks, toLock, {
      lockedBy: actor,
      reason: input.reason || "human_patch",
    });
  }

  const nextVersion = existing.rowVersion + 1;
  await db
    .update(orders)
    .set({
      ...patch,
      fieldLocks: locks,
      rowVersion: nextVersion,
      updatedAt: new Date(),
    })
    .where(eq(orders.id, orderId));

  if (itemName) {
    const own = await db.select().from(orderItems).where(eq(orderItems.orderId, orderId));
    const first = own[0]; // the same row the list shows first (reads have no ORDER BY either)
    if (first) {
      // 同名重复的几行一起改名：只改一行，库存会当成两样各算一份
      if (first.name !== itemName) await db.update(orderItems).set({ name: itemName }).where(inArray(orderItems.id, repeatsOf(own, first.id)));
    } else {
      await db.insert(orderItems).values({ orderId, name: itemName, quantity: 1 });
    }
    patch.itemName = itemName; // for the audit diff only
  }

  await db.insert(auditLogs).values({
    actor,
    action: "order.field_patch",
    objectType: "order",
    objectId: orderId,
    summary: toLock.length
      ? `人工修正并锁定：${toLock.join(", ")}`
      : input.unlock?.length
        ? `解除字段锁：${input.unlock.join(", ")}`
        : "人工修正订单字段",
    diff: {
      patch,
      locked: toLock,
      unlocked: input.unlock || [],
      rowVersion: nextVersion,
    },
  });

  await enqueueNotionMirrorJob(db, orderId, { targetVersion: nextVersion });
  const full = await getOrder(db, orderId);
  return { ok: true as const, order: full, locked: toLock };
}

/** Longest note kept; longer input is cut (a note, not a document). */
export const REMARK_MAX_LENGTH = 2000;

export function normalizeRemark(raw: unknown): string | null {
  if (raw === null || raw === undefined) return null;
  const text = String(raw).replace(/\r\n?/g, "\n").trim();
  if (!text) return null;
  return text.slice(0, REMARK_MAX_LENGTH);
}

/**
 * Set or clear the user's note on an order. Separate from patchOrderFields:
 * no field lock or row version is needed because nothing but the user ever
 * writes this column, and editing a note must not conflict with other edits.
 */
export function setOrderRemark(db: AppDb, orderId: string, rawRemark: unknown, opts?: { actor?: string }) {
  return withOrder(db, orderId, (tx) => writeRemark(tx, orderId, rawRemark, opts));
}

async function writeRemark(db: AppDb, orderId: string, rawRemark: unknown, opts?: { actor?: string }) {
  const [existing] = await db
    .select({ id: orders.id, remark: orders.remark })
    .from(orders)
    .where(eq(orders.id, orderId));
  if (!existing) return { ok: false as const, message: "订单不存在" };
  const remark = normalizeRemark(rawRemark);
  if ((existing.remark ?? null) === remark) {
    return { ok: true as const, remark, unchanged: true as const };
  }
  await db.transaction(async (tx) => {
    await tx
      .update(orders)
      .set({ remark, updatedAt: new Date() })
      .where(eq(orders.id, orderId));
    await tx.insert(auditLogs).values({
      actor: opts?.actor || currentActor(),
      action: "order.remark",
      objectType: "order",
      objectId: orderId,
      summary: remark ? `备注：${remark.slice(0, 60)}` : "清空备注",
      diff: { before: existing.remark ?? null, after: remark },
    });
  });
  return { ok: true as const, remark };
}

/**
 * 锁定或清除订单汇率（v2.3.0，汇率换算页「写入该订单账单」）。
 * rate = 1 单位订单币种折合多少人民币；null 清除，恢复按订单日期自动查汇率。
 * 人民币订单和没有金额 / 币种的订单不接受。
 */
export function setOrderFxRate(db: AppDb, orderId: string, rawRate: unknown, opts?: { actor?: string }) {
  return withOrder(db, orderId, (tx) => writeFxRate(tx, orderId, rawRate, opts));
}

async function writeFxRate(db: AppDb, orderId: string, rawRate: unknown, opts?: { actor?: string }) {
  const [existing] = await db
    .select({ id: orders.id, fxRate: orders.fxRate, currency: orders.currency, amount: orders.amount })
    .from(orders)
    .where(eq(orders.id, orderId));
  if (!existing) return { ok: false as const, message: "订单不存在" };
  let rate: string | null = null;
  if (rawRate !== null && rawRate !== "") {
    const v = typeof rawRate === "number" ? String(rawRate) : typeof rawRate === "string" ? rawRate.trim() : "";
    if (!/^\d{1,7}(\.\d{1,8})?$/.test(v) || !(Number(v) > 0)) {
      return { ok: false as const, code: "invalid_rate", message: "汇率须为大于 0 的数字（最多 8 位小数）" };
    }
    const cur = normalizeCurrency(existing.currency);
    if (!cur || existing.amount == null) {
      return { ok: false as const, code: "no_amount", message: "这单没有金额或币种，不能锁定汇率" };
    }
    if (cur === "CNY") {
      return { ok: false as const, code: "cny_order", message: "人民币订单不需要汇率" };
    }
    rate = v;
  }
  const before = existing.fxRate == null ? null : String(existing.fxRate);
  if (before === rate || (before && rate && Number(before) === Number(rate))) {
    return { ok: true as const, fxRate: before, unchanged: true as const };
  }
  await db.transaction(async (tx) => {
    await tx.update(orders).set({ fxRate: rate, updatedAt: new Date() }).where(eq(orders.id, orderId));
    await tx.insert(auditLogs).values({
      actor: opts?.actor || currentActor(),
      action: "order.fx_rate",
      objectType: "order",
      objectId: orderId,
      summary: rate ? `锁定汇率：1 ${normalizeCurrency(existing.currency)} = ${rate} CNY` : "清除锁定汇率，恢复自动",
      diff: { before, after: rate },
    });
  });
  // Notion 镜像带「汇率」列，跟着更新。
  await enqueueNotionMirrorJob(db, orderId, { reason: "fx_rate" });
  return { ok: true as const, fxRate: rate };
}

