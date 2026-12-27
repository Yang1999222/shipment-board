/**
 * §5.1 transport legs — independent segments under a physical package.
 */
import { currentActor } from "../identity.ts";
import { and, asc, desc, eq, inArray, isNotNull, isNull, lt, ne, or, sql } from "drizzle-orm";
import type { PackageStage } from "../../src/domain/types.ts";
import { eventFingerprint } from "../../src/lib/eventDedupe.ts";
import { buildTrackingKey } from "../../src/domain/mergeKey.ts";
import { carrierName, realCarrier } from "../../shared/domain/names.ts";
import { newestOwnTrack } from "./lastTrack.ts";
import { carrierForNumber, savedCarrier } from "./savedNames.ts";
import { guessCarrier, normalizeTrackingNo } from "../../shared/domain/tracking.ts";
import type { AppDb } from "../db/client.ts";
import {
  auditLogs,
  events,
  orderPackages,
  packageLegs,
  packages,
} from "../db/schema.ts";

const STAGES: PackageStage[] = [
  "pending_ship",
  "in_transit",
  "awaiting_pickup",
  "at_warehouse",
  "delivered",
  "cancelled",
  "unknown",
];

function asStage(raw?: string | null): PackageStage {
  if (raw && (STAGES as string[]).includes(raw)) return raw as PackageStage;
  return "pending_ship";
}

export async function listPackageLegs(db: AppDb, packageId: string) {
  return db
    .select()
    .from(packageLegs)
    .where(eq(packageLegs.packageId, packageId))
    .orderBy(asc(packageLegs.seq));
}

type PackageLegRow = typeof packageLegs.$inferSelect;

export async function getOpenPackageLeg(db: AppDb, packageId: string) {
  const [open] = await db
    .select()
    .from(packageLegs)
    .where(
      and(eq(packageLegs.packageId, packageId), isNull(packageLegs.closedAt)),
    )
    .orderBy(desc(packageLegs.seq))
    .limit(1);
  return open || null;
}

/**
 * 包裹现在这个单号最新的一条轨迹（查件、推送、手动加的）；时间写在将来的不算。
 * 看板自己记的（改阶段、签收、关联单号）不算，上一个单号的也不算。
 */
export async function newestTrackEvent(db: AppDb, packageId: string) {
  await ensurePackageLeg(db, packageId);
  return newestOwnTrack(db, packageId);
}

/**
 * 这次查件返回、时间线里早就有的轨迹，认到现在这一段。
 * 同一个单号重新填的（改错又改回来、拆箱后重新合箱、删掉再加），旧轨迹去重跳过，还挂在删掉的段上或算改单号以前收到的，不认就会说「新单号还没查到物流」。
 * 挂在别的包裹的段上的也认回来：合并订单后查过件、再恢复合掉的单，轨迹搬回来了，段还是留下那个包裹的。
 */
export async function claimTrackEvents(db: AppDb, packageId: string, seen: readonly { time: string; description: string }[]) {
  const prints = [...new Set(seen.map((e) => eventFingerprint(e)))];
  const leg = prints.length ? await ensurePackageLeg(db, packageId) : null;
  if (!leg) return;
  const early = lt(events.receivedAt, leg.createdAt);
  await db
    .update(events)
    .set({ packageLegId: leg.id, receivedAt: new Date() })
    .where(
      and(
        eq(events.objectType, "package"),
        eq(events.objectId, packageId),
        inArray(events.fingerprint, prints),
        or(
          and(eq(events.packageLegId, leg.id), early),
          and(isNotNull(events.packageLegId), sql`NOT EXISTS (SELECT 1 FROM package_legs l WHERE l.id = ${events.packageLegId} AND l.package_id = ${events.objectId})`),
          leg.seq === 1 ? and(isNull(events.packageLegId), early) : undefined,
        ),
      ),
    );
}

/** Ensure at least one leg exists (mirrors package row). */
export async function ensurePackageLeg(db: AppDb, packageId: string) {
  const existing = await listPackageLegs(db, packageId);
  if (existing.length) {
    return (
      existing.find((l) => !l.closedAt) || existing[existing.length - 1]!
    );
  }
  const [pkg] = await db
    .select()
    .from(packages)
    .where(eq(packages.id, packageId));
  if (!pkg) return null;
  const [leg] = await db
    .insert(packageLegs)
    .values({
      packageId,
      // 补建的第一段从建包裹时算起，已经有的轨迹都是它的
      createdAt: pkg.createdAt,
      seq: 1,
      carrier: pkg.carrier,
      trackingNo: pkg.trackingNo,
      carrierTrackingKey: pkg.carrierTrackingKey,
      stage: asStage(pkg.stage),
      latestSummary: pkg.latestSummary,
    })
    .returning();
  return leg!;
}

/**
 * Mirror package-level stage/carrier/summary onto the open leg.
 * Closing rules: delivered/cancelled always close; at_warehouse closes the
 * segment (T07) so a later forwarder leg can open without rewriting history.
 */
export async function mirrorPackageOntoOpenLeg(
  db: AppDb,
  packageId: string,
  patch: {
    stage?: string | null;
    carrier?: string | null;
    trackingNo?: string | null;
    carrierTrackingKey?: string | null;
    latestSummary?: string | null;
  },
) {
  let open: PackageLegRow | null = await getOpenPackageLeg(db, packageId);
  if (!open) {
    open = await ensurePackageLeg(db, packageId);
  }
  if (!open) return null;

  const nextStage = patch.stage != null ? asStage(patch.stage) : asStage(open.stage);
  const closeSegment =
    nextStage === "delivered" ||
    nextStage === "cancelled" ||
    nextStage === "at_warehouse";

  const no = (v: string | null | undefined) => normalizeTrackingNo(v ?? "");
  // 单号填错改对了：这一段从现在重新算，之前收到的轨迹是错单号的
  const renumbered = Boolean(no(open.trackingNo) && no(patch.trackingNo) && no(open.trackingNo) !== no(patch.trackingNo));

  const [fresh] = await db
    .update(packageLegs)
    .set({
      ...(renumbered ? { createdAt: new Date() } : {}),
      stage: nextStage,
      carrier: patch.carrier !== undefined ? patch.carrier : open.carrier,
      trackingNo:
        patch.trackingNo !== undefined ? patch.trackingNo : open.trackingNo,
      carrierTrackingKey:
        patch.carrierTrackingKey !== undefined
          ? patch.carrierTrackingKey
          : open.carrierTrackingKey,
      latestSummary:
        patch.latestSummary !== undefined
          ? patch.latestSummary
          : open.latestSummary,
      // Terminal / warehouse closes the segment; other stages reopen if needed (T10 undo).
      closedAt: closeSegment ? open.closedAt || new Date() : null,
      updatedAt: new Date(),
    })
    .where(eq(packageLegs.id, open.id))
    .returning();
  return fresh!;
}

/** Open a new transport leg (e.g. warehouse → final mile) and mirror onto package. */
export async function openPackageLeg(
  db: AppDb,
  packageId: string,
  input: {
    carrier?: string;
    trackingNo?: string;
    stage?: string;
    origin?: string;
    destination?: string;
    latestSummary?: string;
    /** v3 合箱发出开的段 */
    consolidationId?: string;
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

  await ensurePackageLeg(db, packageId);
  const open = await getOpenPackageLeg(db, packageId);
  // v2.58.0 记下上一段原来是不是开着的（删掉后续段时照原样恢复）
  const prev = open ?? (await listPackageLegs(db, packageId)).at(-1) ?? null;
  const prevClosedAt = prev?.closedAt ? prev.closedAt.toISOString() : null;
  if (open) {
    await db
      .update(packageLegs)
      .set({
        closedAt: open.closedAt || new Date(),
        updatedAt: new Date(),
      })
      .where(eq(packageLegs.id, open.id));
  }

  const [{ maxSeq }] = await db
    .select({ maxSeq: sql<number>`coalesce(max(${packageLegs.seq}), 0)` })
    .from(packageLegs)
    .where(eq(packageLegs.packageId, packageId));

  const stage = asStage(input.stage || "in_transit");
  const carrier = await savedCarrier(db, input.carrier, input.trackingNo);
  const carrierTrackingKey = buildTrackingKey(
    carrier,
    input.trackingNo,
  );
  const [leg] = await db
    .insert(packageLegs)
    .values({
      packageId,
      seq: Number(maxSeq) + 1,
      carrier: carrier || null,
      trackingNo: input.trackingNo || null,
      carrierTrackingKey: carrierTrackingKey ?? null,
      stage,
      origin: input.origin || null,
      destination: input.destination || null,
      latestSummary: input.latestSummary || "新运输段",
      consolidationId: input.consolidationId ?? null,
    })
    .returning();

  await db
    .update(packages)
    .set({
      carrier: input.carrier === undefined ? pkg.carrier : carrier || null,
      trackingNo: input.trackingNo ?? pkg.trackingNo,
      // 换了单号就用新单号的键；没有承运商时清空，不留着旧单号的
      carrierTrackingKey: input.trackingNo ? carrierTrackingKey : (carrierTrackingKey ?? pkg.carrierTrackingKey),
      stage,
      latestSummary: input.latestSummary || "新运输段",
      updatedAt: new Date(),
    })
    .where(eq(packages.id, packageId));

  await db.insert(auditLogs).values({
    actor: input.actor || currentActor(),
    action: "package.leg_open",
    objectType: "package",
    objectId: packageId,
    summary: `开启运输段 #${leg!.seq}`,
    diff: {
      legId: leg!.id,
      seq: leg!.seq,
      carrier: input.carrier,
      trackingNo: input.trackingNo,
      stage,
      prevLegId: prev?.id ?? null,
      prevClosedAt,
    },
  });

  const linked = await db
    .select()
    .from(orderPackages)
    .where(eq(orderPackages.packageId, packageId));
  const { refreshOrderStatus } = await import("./orders.ts");
  for (const link of linked) {
    await refreshOrderStatus(db, link.orderId);
  }

  return { ok: true as const, leg: leg! };
}

/**
 * Manually set / fill the package's current tracking number onto the open leg.
 * Prefer this over openPackageLeg when the first waybill is still missing.
 */
/** 同一单里另一个包裹已经用着这个单号的，返回要说的话。合箱里的几个本来就同号，走合箱那边改，不经过这里。 */
export async function sameNumberInOrder(db: AppDb, packageId: string, trackingNo: string): Promise<string | null> {
  const no = trackingNo.replace(/\s+/g, "").toUpperCase();
  if (!no) return null;
  const mine = db.select({ id: orderPackages.orderId }).from(orderPackages).where(eq(orderPackages.packageId, packageId));
  const others = await db.select({ no: packages.trackingNo }).from(packages).innerJoin(orderPackages, eq(orderPackages.packageId, packages.id)).where(and(inArray(orderPackages.orderId, mine), ne(packages.id, packageId), ne(packages.stage, "cancelled")));
  return others.some((o) => String(o.no ?? "").replace(/\s+/g, "").toUpperCase() === no) ? "这一单里已经有一个包裹在用这个单号，没有改" : null;
}

export async function setPackageTracking(
  db: AppDb,
  packageId: string,
  input: {
    trackingNo: string;
    carrier?: string;
    stage?: string;
    actor?: string;
  },
) {
  const trackingNo = String(input.trackingNo || "")
    .trim()
    .replace(/\s+/g, "")
    .toUpperCase();
  if (!trackingNo) {
    return { ok: false as const, message: "运单号不能为空" };
  }

  const [pkg] = await db
    .select()
    .from(packages)
    .where(eq(packages.id, packageId));
  if (!pkg) {
    return { ok: false as const, message: "包裹不存在" };
  }

  const carrier = (await carrierForNumber(db, input.carrier !== undefined ? input.carrier : realCarrier(pkg.carrier, pkg.trackingNo), trackingNo)) || null;
  const carrierTrackingKey = buildTrackingKey(carrier, trackingNo);
  const stage =
    input.stage != null
      ? asStage(input.stage)
      : asStage(pkg.stage || "in_transit");
  const hadTracking = Boolean(String(pkg.trackingNo || "").trim());
  const summary = hadTracking
    ? `运单号已更新为 ${trackingNo}`
    : `已补全运单号 ${trackingNo}`;

  await db
    .update(packages)
    .set({
      trackingNo,
      carrier,
      carrierTrackingKey: carrierTrackingKey ?? null,
      stage: stage === "pending_ship" && !hadTracking ? "in_transit" : stage,
      latestSummary: summary,
      updatedAt: new Date(),
    })
    .where(eq(packages.id, packageId));

  const nextStage =
    stage === "pending_ship" && !hadTracking ? "in_transit" : stage;

  await mirrorPackageOntoOpenLeg(db, packageId, {
    trackingNo,
    carrier,
    carrierTrackingKey: carrierTrackingKey ?? null,
    stage: nextStage,
    latestSummary: summary,
  });

  await db.insert(auditLogs).values({
    actor: input.actor || currentActor(),
    action: "package.tracking_set",
    objectType: "package",
    objectId: packageId,
    summary,
    diff: {
      fromTrackingNo: pkg.trackingNo,
      toTrackingNo: trackingNo,
      fromCarrier: pkg.carrier,
      toCarrier: carrier,
      stage: nextStage,
    },
  });

  const linked = await db
    .select()
    .from(orderPackages)
    .where(eq(orderPackages.packageId, packageId));
  const { refreshOrderStatus } = await import("./orders.ts");
  for (const link of linked) {
    await refreshOrderStatus(db, link.orderId);
  }

  const [fresh] = await db
    .select()
    .from(packages)
    .where(eq(packages.id, packageId));

  return {
    ok: true as const,
    package: fresh!,
    message: summary,
  };
}

// ── v2.58.0 手动加入后续转运单 ─────────────────────────────────────────

/** 手填的下一段单号和承运商；没填承运商就按单号认，认不出留空（不沿用上一段的，否则新单号会拿旧承运商去查）。 */
export function readNextTracking(input: { trackingNo?: unknown; carrier?: unknown }): { trackingNo: string; carrier: string } | { error: string } {
  const trackingNo = normalizeTrackingNo(String(input.trackingNo ?? ""));
  if (!trackingNo) return { error: "单号不能为空" };
  if (trackingNo.length > 64 || !/^[A-Z0-9-]+$/.test(trackingNo)) {
    return { error: "单号只能是字母、数字和短横线，最多 64 位" };
  }
  const carrier = realCarrier(String(input.carrier ?? "").trim().slice(0, 60), trackingNo) || carrierName(guessCarrier(trackingNo)?.name);
  return { trackingNo, carrier };
}

/** 这个单号已经是包裹的第几段；没有返回 null。 */
export function legWithTracking(legs: PackageLegRow[], trackingNo: string): PackageLegRow | null {
  return legs.find((l) => normalizeTrackingNo(l.trackingNo ?? "") === trackingNo) ?? null;
}

/**
 * 运单详情「＋ 添加后续单号」：转运商回传的国内单号 / 下一段转运单。
 * 开一段新的运输段（上一段关掉），包裹的当前单号换成新单号，之后自动查件跟着新单号走；旧单号留在前一段。
 */
export async function addFollowupLeg(
  db: AppDb,
  packageId: string,
  input: { carrier?: unknown; trackingNo?: unknown; actor?: string },
) {
  const next = readNextTracking(input);
  if ("error" in next) return { ok: false as const, status: 400, message: next.error };
  const { trackingNo, carrier } = next;
  const [pkg] = await db.select({ id: packages.id }).from(packages).where(eq(packages.id, packageId));
  if (!pkg) return { ok: false as const, status: 404, message: "包裹不存在" };
  await ensurePackageLeg(db, packageId);
  const dup = legWithTracking(await listPackageLegs(db, packageId), trackingNo);
  if (dup) return { ok: false as const, status: 409, message: `这个单号已经在第 ${dup.seq} 段了` };
  const r = await openPackageLeg(db, packageId, {
    carrier,
    trackingNo,
    stage: "in_transit",
    latestSummary: `手动加入后续单号 ${trackingNo}`,
    actor: input.actor,
  });
  if (!r.ok) return { ok: false as const, status: 400, message: r.message };
  return { ok: true as const, leg: r.leg };
}

/**
 * 删掉最后一段（填错了）：只能删第 2 段以后的最后一段；上一段照加之前的样子恢复（原来开着就重新打开），
 * 包裹的单号、承运商、阶段换回上一段的。
 */
export async function removeLastPackageLeg(
  db: AppDb,
  packageId: string,
  legId: string,
  actor?: string,
  /** 拆箱时整箱一起删，单独删合箱的段会和箱子对不上 */
  opts?: { fromBox?: boolean },
) {
  const legs = await listPackageLegs(db, packageId);
  const last = legs.at(-1);
  if (!last || last.id !== legId) return { ok: false as const, status: 409, message: "只能删除最后一段" };
  if (legs.length < 2) return { ok: false as const, status: 409, message: "第一段不能删除" };
  if (last.consolidationId && !opts?.fromBox) {
    return { ok: false as const, status: 409, message: "这一段是合箱发出的，请到「转运仓库」或「我的转运」改箱子的单号，或把箱子拆开" };
  }
  const prev = legs.at(-2)!;
  const [opened] = await db
    .select({ diff: auditLogs.diff })
    .from(auditLogs)
    .where(and(eq(auditLogs.action, "package.leg_open"), eq(auditLogs.objectId, packageId), sql`${auditLogs.diff}->>'legId' = ${legId}`))
    .limit(1);
  const diff = (opened?.diff ?? {}) as { prevLegId?: string | null; prevClosedAt?: string | null };
  // 没有记录（旧版本开的段）时按「上一段原来开着」处理
  const reopen = diff.prevLegId === prev.id ? !diff.prevClosedAt : true;
  await db.delete(packageLegs).where(eq(packageLegs.id, legId));
  await db
    .update(packageLegs)
    .set({ closedAt: reopen ? null : prev.closedAt, updatedAt: new Date() })
    .where(eq(packageLegs.id, prev.id));
  await db
    .update(packages)
    .set({
      carrier: prev.carrier,
      trackingNo: prev.trackingNo,
      carrierTrackingKey: prev.carrierTrackingKey,
      stage: asStage(prev.stage),
      latestSummary: prev.latestSummary,
      updatedAt: new Date(),
    })
    .where(eq(packages.id, packageId));
  await db.insert(auditLogs).values({
    actor: actor || currentActor(),
    action: "package.leg_remove",
    objectType: "package",
    objectId: packageId,
    summary: `删除运输段 #${last.seq}（${last.trackingNo || "无单号"}）`,
    diff: { legId, seq: last.seq, carrier: last.carrier, trackingNo: last.trackingNo, restoredTrackingNo: prev.trackingNo, reopened: reopen },
  });
  const linked = await db.select().from(orderPackages).where(eq(orderPackages.packageId, packageId));
  const { refreshOrderStatus } = await import("./orders.ts");
  for (const link of linked) await refreshOrderStatus(db, link.orderId);
  return { ok: true as const, restoredTrackingNo: prev.trackingNo };
}
