/** orders · packageOps (split from server/services/orders.ts). */
import { currentActor } from "../../identity.ts";
import { parseEventTime } from "../../../src/domain/eventTime.ts";
import { buildTrackingKey } from "../../../src/domain/mergeKey.ts";
import { stageGoesBack } from "../../../src/domain/status.ts";
import type { PackageStage } from "../../../src/domain/types.ts";
import { eventFingerprint } from "../../../src/lib/eventDedupe.ts";
import type { MailLine } from "../../../shared/domain/mailItems.ts";
import { carrierKey, carrierName } from "../../../shared/domain/names.ts";
import { carrierForNumber, savedCarrier } from "../savedNames.ts";
import type { AppDb } from "../../db/client.ts";
import { auditLogs, costEntries, events, mediaImages, orderPackages, packageLegs, packages } from "../../db/schema.ts";
import { recentOwnLines, UNDOABLE } from "../lastTrack.ts";
import { collected, notCollected } from "../pickupSigned.ts";
import { DOC_KINDS } from "../mediaImages.ts";
import { ensurePackageLeg, getOpenPackageLeg, mirrorPackageOntoOpenLeg, newestTrackEvent } from "../packageLegs.ts";
import { and, asc, desc, eq, inArray, notInArray, sql } from "drizzle-orm";
import { clearOldArrival, ensureStock } from "../stock/reconcile.ts";
import { dropShares, keepApart } from "./boxes.ts";
import { fixSwapped, noteMailFill, swapCarrier } from "./carrierSwap.ts";
import { parcelsByCarrier, waitingParcels } from "./emptyParcel.ts";
import { usedInBoxMessage, usedUnits } from "./usedUnits.ts";
import { refreshOrderStatus } from "./lifecycle.ts";
import { withOrder } from "./lock.ts";
import { resolveOrderRef } from "./queries.ts";

type LinkInput = {
  carrier?: string;
  trackingNo?: string;
  stage?: PackageStage;
  linkSource?: string;
  /**
   * Put the tracking number into a package of this order that has none yet
   * (e.g. only a carrier was entered) instead of adding a second package,
   * which would leave the empty one under 「缺运单号」. A package id fills that one only.
   */
  fillEmpty?: boolean | string;
  /** 信里写的商品：没写单号时，靠它看说的是不是已有的那个包裹 */
  items?: readonly MailLine[];
  /** 信说已经送到了 */
  arrived?: boolean;
  /** 没写单号，但看得出是又发的一箱（mailParcels.ts 的 sentAgain）：不当成已有的那个 */
  another?: boolean;
  /** 单号是信里带来的，不是人填的 */
  letter?: boolean;
  /** 填之前，先把 `fillEmpty` 那个写着的快递，和这个填反了的对调（carrierSwap.ts） */
  swap?: string;
};

export async function linkPackage(db: AppDb, orderIdOrRef: string, pkgInput: LinkInput) {
  const resolved = await resolveOrderRef(db, orderIdOrRef);
  if (!resolved.ok) {
    throw new Error(resolved.message);
  }
  const orderId = resolved.orderId;
  const done = await withOrder(db, orderId, async (tx) => ({ ok: true as const, pkg: await link(tx, orderId, pkgInput) }));
  if (!done.ok) throw new Error(done.message);
  return done.pkg;
}

/**
 * 把刚加的包裹排在这一单原来的后面，一次加几个的按加的先后。
 * 不能只写「现在」：电脑的钟往回拨过，新的会插到前面，「包裹 2」就换了一个。
 */
export async function putLast(db: AppDb, orderId: string, packageId: string): Promise<void> {
  await db
    .update(orderPackages)
    .set({ createdAt: sql`greatest(now(), (SELECT max(o.created_at) + interval '1 millisecond' FROM order_packages o WHERE o.order_id = ${orderId} AND o.package_id <> ${packageId}))` })
    .where(and(eq(orderPackages.orderId, orderId), eq(orderPackages.packageId, packageId)));
}

async function link(db: AppDb, orderId: string, pkgInput: LinkInput) {
  // 人填单号时承运商留空，就按单号认（和「自动识别」写的一样）；信里带来的不猜
  const nameFor = pkgInput.linkSource === "manual" ? carrierForNumber : savedCarrier;
  const newCarrier = (await nameFor(db, pkgInput.carrier, pkgInput.trackingNo)) || undefined;
  const carrierTrackingKey = buildTrackingKey(
    newCarrier,
    pkgInput.trackingNo,
  );

  // Reuse an already-linked package on this order (same tracking / key).
  const linked = await db
    .select({ pkg: packages })
    .from(orderPackages)
    .innerJoin(packages, eq(orderPackages.packageId, packages.id))
    .where(eq(orderPackages.orderId, orderId));
  const existing = linked.find((row) => {
    const key =
      buildTrackingKey(carrierName(row.pkg.carrier), row.pkg.trackingNo) || row.pkg.carrierTrackingKey;
    if (carrierTrackingKey && key === carrierTrackingKey) return true;
    return Boolean(
      pkgInput.trackingNo && row.pkg.trackingNo === pkgInput.trackingNo,
    );
  });
  // 从邮件、核实队列来的默认写「运输中」，不能把已签收的改回去；人手动改的照办
  const auto = pkgInput.linkSource === "auto" || pkgInput.linkSource === "review";
  if (existing) {
    const stage = pkgInput.stage;
    if (stage && stage !== existing.pkg.stage && !(auto && stageGoesBack(existing.pkg.stage, stage))) {
      await db
        .update(packages)
        .set({ stage, updatedAt: new Date() })
        .where(eq(packages.id, existing.pkg.id));
      existing.pkg.stage = stage;
    }
    if (pkgInput.letter) await fixSwapped(db, existing.pkg, newCarrier);
    await refreshOrderStatus(db, orderId);
    return existing.pkg;
  }

  // 信里只写了哪家在送、没写单号的：说的就是这家（或者还不知道哪家）的那个包裹。每来一封都新建，会多出一串空的
  if (auto && newCarrier && !pkgInput.trackingNo && !pkgInput.another) {
    const may = await parcelsByCarrier(db, orderId, { carrier: newCarrier, items: pkgInput.items ?? [] });
    const said = linked.find((row) => row.pkg.id === may[0]?.id)?.pkg;
    // 只剩签收了的，单子却还有货没到、信也没说送到了：是又发了一个
    if (said && (said.stage !== "delivered" || pkgInput.arrived || (await refreshOrderStatus(db, orderId)) === "已签收")) {
      // 就这一个、还写着待发货的：信说发货了，改成运输中。送没送到不照它改
      if (may.length === 1 && said.stage === "pending_ship" && pkgInput.stage === "in_transit") {
        await db.update(packages).set({ stage: "in_transit", updatedAt: new Date() }).where(eq(packages.id, said.id));
        await mirrorPackageOntoOpenLeg(db, said.id, { stage: "in_transit" });
        said.stage = "in_transit";
        await refreshOrderStatus(db, orderId);
      }
      return said;
    }
  }

  if (pkgInput.fillEmpty && pkgInput.trackingNo) {
    const inputCarrier = carrierKey(newCarrier);
    const swap = linked.find((row) => row.pkg.id === pkgInput.swap)?.pkg;
    const empty = linked.find(
      (row) =>
        (pkgInput.fillEmpty === true || row.pkg.id === pkgInput.fillEmpty) &&
        !String(row.pkg.trackingNo || "").trim() &&
        row.pkg.stage !== "delivered" &&
        row.pkg.stage !== "cancelled" &&
        (!inputCarrier ||
          swap ||
          !row.pkg.carrier ||
          carrierKey(row.pkg.carrier) === inputCarrier),
    );
    if (empty) {
      const carrier = newCarrier || carrierName(empty.pkg.carrier) || undefined;
      if (swap && carrier) await swapCarrier(db, orderId, swap, empty.pkg, { trackingNo: pkgInput.trackingNo, carrier });
      else if (pkgInput.letter && !carrier) {
        const others = (await waitingParcels(db, orderId)).flatMap((p) => (p.id !== empty.pkg.id && p.carrier?.trim() ? [p.id] : []));
        if (others.length) await noteMailFill(db, { id: empty.pkg.id, orderId, trackingNo: pkgInput.trackingNo, others });
      }
      const [filled] = await db
        .update(packages)
        .set({
          carrier,
          trackingNo: pkgInput.trackingNo,
          carrierTrackingKey: buildTrackingKey(carrier, pkgInput.trackingNo) ?? null,
          stage: pkgInput.stage && !(auto && stageGoesBack(empty.pkg.stage, pkgInput.stage)) ? pkgInput.stage : empty.pkg.stage,
          updatedAt: new Date(),
        })
        .where(eq(packages.id, empty.pkg.id))
        .returning();
      await mirrorPackageOntoOpenLeg(db, empty.pkg.id, {
        stage: filled?.stage,
        carrier: filled?.carrier ?? null,
        trackingNo: filled?.trackingNo ?? null,
        carrierTrackingKey: filled?.carrierTrackingKey ?? null,
      });
      await refreshOrderStatus(db, orderId);
      return filled ?? empty.pkg;
    }
  }

  const [pkg] = await db
    .insert(packages)
    .values({
      carrier: newCarrier,
      trackingNo: pkgInput.trackingNo,
      carrierTrackingKey: carrierTrackingKey ?? undefined,
      stage: pkgInput.stage || "in_transit",
    })
    .returning();

  await db.insert(orderPackages).values({
    orderId,
    packageId: pkg!.id,
    linkSource: pkgInput.linkSource || "manual",
  });
  const { ensurePackageLeg } = await import("../packageLegs.ts");
  await ensurePackageLeg(db, pkg!.id);

  await refreshOrderStatus(db, orderId);
  return pkg;
}

/**
 * Detach a package from an order. Deletes the package when it has no other
 * order links (events/legs cascade via FK or are cleaned with the package).
 */
export async function unlinkPackageFromOrder(
  db: AppDb,
  orderIdOrRef: string,
  packageId: string,
) {
  const resolved = await resolveOrderRef(db, orderIdOrRef);
  if (!resolved.ok) {
    return { ok: false as const, message: resolved.message };
  }
  const orderId = resolved.orderId;
  const links = await db.select({ orderId: orderPackages.orderId }).from(orderPackages).where(eq(orderPackages.packageId, packageId));
  // 件在哪个包裹先对齐；和「最近删除」同一条：里面有上架、卖出、出库的件，先挪走
  await ensureStock(db).catch((err) => console.error("[解绑包裹] 解绑之前对账失败", err instanceof Error ? err.message : err));
  const used = links.some((l) => l.orderId === orderId) ? await usedUnits(db, orderId, packageId) : [];
  if (used.length) return { ok: false as const, code: "stock_in_use" as const, message: `没有解绑：${usedInBoxMessage(used)}` };
  if (links.length === 1 && links[0]!.orderId === orderId) {
    // 解绑后包裹会一起删掉；挂在它上面的费用留着，账单和成本就对不上了
    const [cost] = await db.select({ id: costEntries.id }).from(costEntries).where(and(eq(costEntries.scopeType, "package"), eq(costEntries.scopeId, packageId))).limit(1);
    if (cost) return { ok: false as const, message: "这个包裹记过税费或转运费。先在运单详情里删掉那笔费用（或记到别的包裹上），再解绑。" };
  }
  const removed = await db
    .delete(orderPackages)
    .where(
      and(
        eq(orderPackages.orderId, orderId),
        eq(orderPackages.packageId, packageId),
      ),
    )
    .returning();
  if (!removed.length) {
    return { ok: false as const, message: "订单未关联该包裹" };
  }

  // 单据和发票是订单的：退回挂在订单上，不跟着包裹删掉
  await db
    .update(mediaImages)
    .set({ packageId: null })
    .where(and(eq(mediaImages.orderId, orderId), eq(mediaImages.packageId, packageId), inArray(mediaImages.kind, [...DOC_KINDS])));

  // 分配跟着去掉：分开买的几行先记下来，不然件数会变少
  await keepApart(db, packageId, orderId);
  await dropShares(db, orderId, packageId);

  const stillLinked = await db
    .select()
    .from(orderPackages)
    .where(eq(orderPackages.packageId, packageId));
  let packageDeleted = false;
  if (!stillLinked.length) {
    // events use polymorphic object_id — clear package-scoped rows first.
    await db
      .delete(events)
      .where(
        and(eq(events.objectType, "package"), eq(events.objectId, packageId)),
      );
    await db.delete(packages).where(eq(packages.id, packageId));
    packageDeleted = true;
  }

  await refreshOrderStatus(db, orderId);
  await db.insert(auditLogs).values({
    actor: "user",
    action: "order.unlink_package",
    objectType: "order",
    objectId: orderId,
    summary: `解绑包裹 ${packageId}${packageDeleted ? "（已删除）" : ""}`,
    diff: { packageId, packageDeleted },
  });
  return { ok: true as const, orderId, packageId, packageDeleted };
}

export async function appendPackageEvent(
  db: AppDb,
  packageId: string,
  input: {
    occurredAt: string;
    summary: string;
    eventType?: string;
    rawText?: string;
    isUserConfirmed?: boolean;
    packageLegId?: string | null;
  },
) {
  // v2.22.1：读不出的时间不再抛「Invalid time value」把整轮查件停掉，只跳过这一条。
  // 指纹仍用原始文字，和以前写进去的对得上。
  const occurredAt = parseEventTime(input.occurredAt);
  if (!occurredAt) {
    return { inserted: false, reason: "bad_time" as const };
  }
  const fingerprint = eventFingerprint({
    time: input.occurredAt,
    description: input.summary,
  });

  let packageLegId = input.packageLegId ?? null;
  if (packageLegId === null) {
    const open = await getOpenPackageLeg(db, packageId);
    if (open) {
      packageLegId = open.id;
    } else {
      const ensured = await ensurePackageLeg(db, packageId);
      packageLegId = ensured?.id ?? null;
    }
  }

  try {
    const [ev] = await db
      .insert(events)
      .values({
        objectType: "package",
        objectId: packageId,
        packageLegId: packageLegId || undefined,
        eventType: input.eventType,
        occurredAt,
        summary: input.summary,
        rawText: input.rawText,
        fingerprint,
        isUserConfirmed: input.isUserConfirmed ?? false,
      })
      .returning();

    // 补录的旧轨迹、时间写在将来的，进时间线，不当成最新动态；撤销「已签收」也不当，原来那句已经放回去了
    const isTrack = !input.eventType || input.eventType.startsWith("track");
    const isLatest = isTrack ? (await newestTrackEvent(db, packageId))?.id === ev!.id : input.eventType !== "user_complete_undo";
    const patch = { ...(isLatest ? { latestSummary: input.summary } : {}), updatedAt: new Date() };
    await db.update(packages).set(patch).where(eq(packages.id, packageId));

    if (packageLegId) {
      await db
        .update(packageLegs)
        .set(patch)
        .where(eq(packageLegs.id, packageLegId));
    }

    const links = await db
      .select()
      .from(orderPackages)
      .where(eq(orderPackages.packageId, packageId));
    for (const link of links) {
      await refreshOrderStatus(db, link.orderId);
    }
    return { inserted: true, event: ev };
  } catch (err) {
    const message = [
      err instanceof Error ? err.message : String(err),
      err && typeof err === "object" && "cause" in err
        ? String((err as { cause?: unknown }).cause)
        : "",
    ].join("\n");
    if (/unique|duplicate|23505/i.test(message)) {
      return { inserted: false, reason: "duplicate_fingerprint" as const };
    }
    throw err;
  }
}

/** Manually mark a package as delivered (user confirmed). */
export async function completePackage(
  db: AppDb,
  packageId: string,
  opts?: { actor?: string; summary?: string },
) {
  const [pkg] = await db
    .select()
    .from(packages)
    .where(eq(packages.id, packageId));
  if (!pkg) {
    return { ok: false as const, message: "包裹不存在" };
  }
  if (pkg.stage === "delivered") {
    return { ok: true as const, package: pkg, already: true as const };
  }
  await clearOldArrival(db, packageId);

  const summary = opts?.summary?.trim() || "手动标记已签收";
  const now = new Date();
  const [saved] = await db
    .update(packages)
    .set({
      stage: "delivered",
      latestSummary: summary,
      updatedAt: now,
    })
    .where(eq(packages.id, packageId))
    .returning();

  const { mirrorPackageOntoOpenLeg } = await import("../packageLegs.ts");
  await mirrorPackageOntoOpenLeg(db, packageId, {
    stage: "delivered",
    latestSummary: summary,
    // The row as saved, not the copy read earlier (v2.62.1).
    carrier: (saved ?? pkg).carrier,
    trackingNo: (saved ?? pkg).trackingNo,
    carrierTrackingKey: (saved ?? pkg).carrierTrackingKey,
  });

  await appendPackageEvent(db, packageId, {
    occurredAt: now.toISOString(),
    summary,
    eventType: "user_complete",
    isUserConfirmed: true,
  });

  await db.insert(auditLogs).values({
    actor: opts?.actor || currentActor(),
    action: "package.complete",
    objectType: "package",
    objectId: packageId,
    summary,
    diff: { from: pkg.stage, to: "delivered", latest: pkg.latestSummary },
  });
  await collected(db, packageId);

  const links = await db
    .select()
    .from(orderPackages)
    .where(eq(orderPackages.packageId, packageId));
  for (const link of links) {
    await refreshOrderStatus(db, link.orderId);
  }

  const [fresh] = await db
    .select()
    .from(packages)
    .where(eq(packages.id, packageId));
  return { ok: true as const, package: fresh, already: false as const, boxmates: await boxmates(db, packageId) };
}

/** 和它装在同一箱、走着同一段、还没标完的别的包裹：一箱是一起到的，标完一个顺口问一句。已经另开了一段的不算。 */
async function boxmates(db: AppDb, packageId: string): Promise<string[]> {
  const last = sql`${packageLegs.seq} = (SELECT max(l.seq) FROM package_legs l WHERE l.package_id = ${packageLegs.packageId})`;
  const [own] = await db.select({ box: packageLegs.consolidationId }).from(packageLegs).where(and(eq(packageLegs.packageId, packageId), last));
  if (!own?.box) return [];
  const rows = await db
    .select({ id: packages.id })
    .from(packageLegs)
    .innerJoin(packages, eq(packages.id, packageLegs.packageId))
    .where(and(eq(packageLegs.consolidationId, own.box), last, notInArray(packages.stage, ["delivered", "cancelled"])))
    .orderBy(asc(packages.createdAt), asc(packages.id));
  return rows.map((r) => r.id);
}

/**
 * §5.4: undo manual complete — restore prior stage from audit, write correction event, recompute.
 * Only undoes packages closed by hand (`user_complete`) or by the pick-up rule (`pickup_signed`).
 */
export async function undoCompletePackage(
  db: AppDb,
  packageId: string,
  opts?: { actor?: string; note?: string },
) {
  const [pkg] = await db
    .select()
    .from(packages)
    .where(eq(packages.id, packageId));
  if (!pkg) {
    return { ok: false as const, message: "包裹不存在" };
  }
  if (pkg.stage !== "delivered") {
    return {
      ok: false as const,
      message: "这个包裹现在不是「已签收」，不用撤销",
    };
  }

  const [userComplete] = await db
    .select()
    .from(events)
    .where(
      and(
        eq(events.objectType, "package"),
        eq(events.objectId, packageId),
        inArray(events.eventType, UNDOABLE),
      ),
    )
    .orderBy(desc(events.receivedAt))
    .limit(1);
  if (!userComplete) {
    return {
      ok: false as const,
      message: "是快递签收的，不能这样撤销；要改的话在运单详情里改状态",
    };
  }

  const [completeAudit] = await db
    .select()
    .from(auditLogs)
    .where(
      and(
        eq(auditLogs.objectType, "package"),
        eq(auditLogs.objectId, packageId),
        inArray(auditLogs.action, ["package.complete", "package.pickup_signed"]),
      ),
    )
    .orderBy(desc(auditLogs.createdAt))
    .limit(1);

  const diff = (completeAudit?.diff || {}) as { from?: string; latest?: string | null };
  const restoreRaw = diff.from || "in_transit";
  const allowedRestore: PackageStage[] = [
    "pending_ship",
    "in_transit",
    "awaiting_pickup",
    "at_warehouse",
    "cancelled",
    "unknown",
  ];
  const restoreStage: PackageStage = allowedRestore.includes(
    restoreRaw as PackageStage,
  )
    ? (restoreRaw as PackageStage)
    : "in_transit";

  const actor = opts?.actor || currentActor();
  const summary =
    opts?.note?.trim() ||
    `撤销「已签收」，改回「${STAGE_NAMES[restoreStage] ?? restoreStage}」`;
  const now = new Date();
  // 最新动态也退回原来那句：清关中、国内派送是看这句话认的。签收以后快递又有新的，用新的；以前标的没记原来那句，用快递最新那条
  const [line] = await recentOwnLines(db, packageId, 1);
  const kept = "latest" in diff;
  const latest = line && (!kept || line.saved > userComplete.receivedAt.getTime()) ? line.text : kept ? (diff.latest ?? null) : summary;

  const [saved] = await db
    .update(packages)
    .set({
      stage: restoreStage,
      latestSummary: latest,
      updatedAt: now,
    })
    .where(eq(packages.id, packageId))
    .returning();

  const { mirrorPackageOntoOpenLeg: mirrorUndoLeg } = await import(
    "../packageLegs.ts"
  );
  await mirrorUndoLeg(db, packageId, {
    stage: restoreStage,
    latestSummary: latest,
    // The row as saved, not the copy read earlier (v2.62.1).
    carrier: (saved ?? pkg).carrier,
    trackingNo: (saved ?? pkg).trackingNo,
    carrierTrackingKey: (saved ?? pkg).carrierTrackingKey,
  });

  await appendPackageEvent(db, packageId, {
    occurredAt: now.toISOString(),
    summary,
    eventType: "user_complete_undo",
    isUserConfirmed: true,
  });

  await db.insert(auditLogs).values({
    actor,
    action: "package.complete_undo",
    objectType: "package",
    objectId: packageId,
    summary,
    diff: {
      from: "delivered",
      to: restoreStage,
      undoneEventId: userComplete.id,
    },
  });
  await notCollected(db, packageId, userComplete.receivedAt);

  const links = await db
    .select()
    .from(orderPackages)
    .where(eq(orderPackages.packageId, packageId));
  for (const link of links) {
    await refreshOrderStatus(db, link.orderId);
  }

  const [fresh] = await db
    .select()
    .from(packages)
    .where(eq(packages.id, packageId));
  return { ok: true as const, package: fresh, restoredStage: restoreStage };
}

/**
 * T10: auditable human stage correction (incl. intentional regression).
 * Keeps original events; writes correction event + audit; recomputes orders.
 */
/** Timeline wording (v2.5.0): 「运输中 → 待取件」, not the stage codes. */
const STAGE_NAMES: Record<string, string> = {
  pending_ship: "待发货",
  in_transit: "运输中",
  awaiting_pickup: "待取件",
  at_warehouse: "待集运 / 到仓",
  delivered: "已签收",
  cancelled: "已取消",
  unknown: "未知",
};

export async function correctPackageStage(
  db: AppDb,
  packageId: string,
  opts: {
    toStage: PackageStage;
    reason: string;
    actor?: string;
  },
) {
  const [pkg] = await db
    .select()
    .from(packages)
    .where(eq(packages.id, packageId));
  if (!pkg) {
    return { ok: false as const, message: "包裹不存在" };
  }
  const reason = String(opts.reason || "").trim();
  if (!reason) {
    return { ok: false as const, message: "更正原因必填" };
  }
  const allowed: PackageStage[] = [
    "pending_ship",
    "in_transit",
    "awaiting_pickup",
    "at_warehouse",
    "delivered",
    "cancelled",
    "unknown",
  ];
  if (!allowed.includes(opts.toStage)) {
    return { ok: false as const, message: "无效目标阶段" };
  }
  if (pkg.stage === opts.toStage) {
    return {
      ok: true as const,
      package: pkg,
      unchanged: true as const,
    };
  }

  const actor = opts.actor || currentActor();
  if (opts.toStage === "delivered") await clearOldArrival(db, packageId);
  const fromStage = (pkg.stage || "unknown") as PackageStage;
  const summary = `阶段更正：${STAGE_NAMES[fromStage] ?? fromStage} → ${STAGE_NAMES[opts.toStage] ?? opts.toStage}（${reason}）`;
  const now = new Date();

  const [saved] = await db
    .update(packages)
    .set({
      stage: opts.toStage,
      latestSummary: summary,
      updatedAt: now,
    })
    .where(eq(packages.id, packageId))
    .returning();

  const { mirrorPackageOntoOpenLeg: mirrorCorrectLeg } = await import(
    "../packageLegs.ts"
  );
  await mirrorCorrectLeg(db, packageId, {
    stage: opts.toStage,
    latestSummary: summary,
    // The row as saved, not the copy read earlier (v2.62.1).
    carrier: (saved ?? pkg).carrier,
    trackingNo: (saved ?? pkg).trackingNo,
    carrierTrackingKey: (saved ?? pkg).carrierTrackingKey,
  });

  await appendPackageEvent(db, packageId, {
    occurredAt: now.toISOString(),
    summary,
    eventType: "user_stage_correct",
    isUserConfirmed: true,
  });

  await db.insert(auditLogs).values({
    actor,
    action: "package.stage_correct",
    objectType: "package",
    objectId: packageId,
    summary,
    diff: {
      from: fromStage,
      to: opts.toStage,
      reason,
    },
  });
  if (opts.toStage === "delivered") await collected(db, packageId);

  const links = await db
    .select()
    .from(orderPackages)
    .where(eq(orderPackages.packageId, packageId));
  for (const link of links) {
    await refreshOrderStatus(db, link.orderId);
  }

  const [fresh] = await db
    .select()
    .from(packages)
    .where(eq(packages.id, packageId));
  return {
    ok: true as const,
    package: fresh,
    unchanged: false as const,
    fromStage,
    toStage: opts.toStage,
  };
}
