import { currentActor } from "../identity.ts";
import { and, desc, eq, gte, isNotNull, max, ne, sql } from "drizzle-orm";
import {
  mapProviderStatusToStage,
  shouldApplyStageProgress,
} from "../../src/domain/status.ts";
import type { PackageStage } from "../../src/domain/types.ts";
import {
  TRACK_SERVER_COOLDOWN_MS,
  shouldSkipProviderRefresh,
} from "../../src/lib/trackRefreshPolicy.ts";
import { eventTimeMs } from "../../src/domain/eventTime.ts";
import { carrierName, realCarrier, trackedCarrierKey } from "../../shared/domain/names.ts";
import { FUTURE_GRACE_MS } from "../../shared/domain/packageLight.ts";
import type { AppDb } from "../db/client.ts";
import { auditLogs, events, orderPackages, packages } from "../db/schema.ts";
import { appendPackageEvent, refreshOrderStatus } from "./orders.ts";
import { dropOtherArrival, trackTimesByPackageIds } from "./lastTrack.ts";
import { settleNeeds } from "./mailIngest/needsAction.ts";
import { claimTrackEvents, newestTrackEvent } from "./packageLegs.ts";
import { arrivedAtPickup, collected, notePickupSigned } from "./pickupSigned.ts";
import { clearOldArrival } from "./stock/reconcile.ts";
import {
  deriveRunStatus,
  finishSyncRun,
  startSyncRun,
  withSyncLock,
} from "./syncRuns.ts";

// Plain ESM provider adapter (no TypeScript types).
import { queryWithActiveProvider } from "../../scripts/providers/index.mjs";
import { effectiveTrackPollMinutes } from "./appSettings.ts";

export type ProviderTrackEvent = {
  time?: string;
  description?: string;
  location?: string;
};

export type ProviderQueryResult = {
  ok?: boolean;
  events?: ProviderTrackEvent[];
  carrier?: string;
  status?: string;
  message?: string;
  provider?: string;
  errorClass?: string;
};

/** @deprecated use mapProviderStatusToStage — kept for tests that import via refresh path */
export function statusToStage(status?: string): PackageStage | undefined {
  return mapProviderStatusToStage(status);
}

function eventSummary(ev: ProviderTrackEvent): string {
  const desc = (ev.description || "").trim();
  if (!desc) return "";
  return ev.location ? `${desc}（${ev.location}）` : desc;
}

/**
 * 这次查完，包裹的「最新动态」写哪一句：查到的最后一条。
 * 供应商返回不全、比时间线上这个单号的旧，或者时间写在将来的，用时间线上最新那条（状态灯照它认清关）。
 */
async function newestSummary(db: AppDb, packageId: string, ordered: ProviderTrackEvent[]): Promise<string | undefined> {
  const last = ordered[ordered.length - 1];
  if (!last) return undefined;
  await claimTrackEvents(db, packageId, ordered.map((ev) => ({ time: ev.time ?? "", description: eventSummary(ev) })));
  const newest = await newestTrackEvent(db, packageId);
  const lastAt = eventTimeMs(last.time);
  const future = lastAt > Date.now() + FUTURE_GRACE_MS;
  if (newest && (newest.occurredAt.getTime() > lastAt || future)) return newest.summary;
  // 只有将来的预告：不算走到了哪里
  return future ? undefined : eventSummary(last) || undefined;
}

/** 查件补上的承运商，记在操作记录的 diff.carrier 里：「包裹和商品」靠它分清是后台补的、还是人改的（orders/parcels.ts） */
export type FilledCarrier = { from: string | null; to: string };

/** 返回这次查件认出来、补上的承运商；没补是 undefined。 */
async function applyStageAndSummary(
  db: AppDb,
  packageId: string,
  pkg: typeof packages.$inferSelect,
  opts: {
    status?: string;
    carrier?: string;
    latestSummary?: string;
  },
): Promise<FilledCarrier | undefined> {
  const said = mapProviderStatusToStage(opts.status);
  // 轨迹写着到了国内自提点的，供应商还说在路上，也算已签收
  const pickup = pkg.stage !== "delivered" && pkg.stage !== "cancelled" && said !== "delivered" ? await arrivedAtPickup(db, packageId) : null;
  const stage = pickup ? "delivered" : said;
  const patch: {
    updatedAt: Date;
    carrier?: string;
    stage?: PackageStage;
    latestSummary?: string;
  } = { updatedAt: new Date() };

  if (!realCarrier(pkg.carrier, pkg.trackingNo) && opts.carrier) {
    patch.carrier = carrierName(opts.carrier) || undefined;
  }
  if (
    stage &&
    shouldApplyStageProgress(pkg.stage, stage)
  ) {
    patch.stage = stage;
  }
  // stage regression is blocked above, an older summary in newestSummary,
  // so late-old scans do not roll back.
  if (opts.latestSummary) {
    patch.latestSummary = opts.latestSummary;
  }

  // 人撤销过「已签收」、还没对过账的，件上还留着那一次的日期
  if (patch.stage === "delivered") await clearOldArrival(db, packageId);
  await db.update(packages).set(patch).where(eq(packages.id, packageId));
  if (stage === "delivered") await dropOtherArrival(db, packageId);
  if (pickup) await notePickupSigned(db, packageId, pkg.stage, pickup);
  else if (stage === "delivered") await collected(db, packageId);

  const { mirrorPackageOntoOpenLeg } = await import("./packageLegs.ts");
  await mirrorPackageOntoOpenLeg(db, packageId, {
    stage: patch.stage ?? pkg.stage,
    carrier: patch.carrier ?? pkg.carrier,
    trackingNo: pkg.trackingNo,
    carrierTrackingKey: pkg.carrierTrackingKey,
    latestSummary: patch.latestSummary ?? pkg.latestSummary,
  });

  const links = await db
    .select()
    .from(orderPackages)
    .where(eq(orderPackages.packageId, packageId));
  for (const link of links) {
    await refreshOrderStatus(db, link.orderId);
  }
  return patch.carrier ? { from: pkg.carrier, to: patch.carrier } : undefined;
}

export async function refreshPackageTrack(
  db: AppDb,
  packageId: string,
  opts?: { actor?: string; force?: boolean; cooldownMs?: number },
) {
  const [pkg] = await db
    .select()
    .from(packages)
    .where(eq(packages.id, packageId));
  if (!pkg) {
    return { ok: false as const, message: "包裹不存在" };
  }
  if (!pkg.trackingNo) {
    return { ok: false as const, message: "包裹没有运单号，无法查询" };
  }

  let lastProviderCallAt: Date | null = null;
  if (!opts?.force) {
    const [lastAudit] = await db
      .select({ createdAt: auditLogs.createdAt })
      .from(auditLogs)
      .where(
        and(
          eq(auditLogs.objectType, "package"),
          eq(auditLogs.objectId, packageId),
          eq(auditLogs.action, "package.track_refresh"),
        ),
      )
      .orderBy(desc(auditLogs.createdAt))
      .limit(1);
    lastProviderCallAt = lastAudit?.createdAt ?? null;
  }

  const gate = shouldSkipProviderRefresh({
    stage: pkg.stage,
    lastProviderCallAt,
    force: opts?.force,
    cooldownMs: opts?.cooldownMs ?? TRACK_SERVER_COOLDOWN_MS,
  });
  if (gate.skip) {
    const message =
      gate.reason === "terminal_stage"
        ? "已签收/已取消，使用缓存轨迹（未请求物流商）"
        : "距上次刷新不久，使用缓存轨迹（未请求物流商）";
    return {
      ok: true as const,
      cached: true as const,
      skippedProvider: true as const,
      reason: gate.reason,
      package: pkg,
      provider: undefined,
      message,
      inserted: 0,
      skipped: 0,
      eventCount: 0,
      /** Last provider pull time — distinct from package stage / order.updatedAt */
      lastTrackedAt: lastProviderCallAt
        ? lastProviderCallAt.toISOString()
        : null,
      stage: pkg.stage,
    };
  }

  const result = (await queryWithActiveProvider(
    pkg.trackingNo,
    realCarrier(pkg.carrier, pkg.trackingNo) || undefined,
  )) as ProviderQueryResult;

  // v2.62.1: the provider can take many seconds. The person may have saved a
  // new carrier or number meanwhile: decide with the row as it is now, or a
  // stale copy writes the old carrier back onto the open leg. Results for a
  // number that is no longer the package's are dropped.
  const [current] = await db
    .select()
    .from(packages)
    .where(eq(packages.id, packageId));
  const stale = Boolean(current) && current!.trackingNo !== pkg.trackingNo;
  // v3.4.1 网络没通就是没查：不改包裹，也不算「刚查过」，马上能再查
  const offline = result.errorClass === "network" && !result.ok;
  const events = !stale && Array.isArray(result.events) ? result.events : [];

  // Older events first so chronological insert + latestSummary ends newest.
  const ordered = [...events].sort((a, b) => {
    return eventTimeMs(a.time) - eventTimeMs(b.time);
  });

  const write = (target: typeof packages.$inferSelect | null, id: string, note = "") =>
    writeProviderResult(db, target, id, result, ordered, { actor: opts?.actor, note });
  const { inserted, skipped } = await write(
    current && !stale && !offline ? current : null,
    packageId,
    stale ? " 查询期间运单号已改，结果作废" : "",
  );
  // v3 合箱：箱里每个包裹都是这个单号，查一次写给每个，不重复用查件额度。
  const siblings = stale || offline ? [] : await sameNumberPackages(db, pkg);
  for (const s of siblings) await write(s, s.id, " 同单号一起更新");

  if (inserted) await settleByTrack(db);

  const [fresh] = await db
    .select()
    .from(packages)
    .where(eq(packages.id, packageId));

  const softConnected =
    Boolean(result.ok) ||
    Boolean(result.status) ||
    /已建单|接口已连通|暂无轨迹/.test(result.message || "");

  const errorClass =
    result.errorClass ||
    (!softConnected
      ? "unknown"
      : events.length === 0
        ? "empty"
        : undefined);

  return {
    ok: softConnected,
    package: fresh,
    provider: result.provider,
    message:
      result.message ||
      (result.ok ? "已刷新" : softConnected ? "已连通，暂无新轨迹" : "查询失败或无轨迹"),
    inserted,
    skipped,
    eventCount: events.length,
    lastTrackedAt: offline ? (lastProviderCallAt?.toISOString() ?? null) : new Date().toISOString(),
    stage: fresh?.stage || pkg.stage,
    errorClass,
    /** v3 同单号一起更新了的其他包裹 */
    siblingIds: siblings.map((s) => s.id),
  };
}

/** 有新轨迹：来信要的证件交好了的，那几封信收掉。没收成不影响查件，下次再收 */
const settleByTrack = (db: AppDb) => settleNeeds(db).catch((err) => console.warn("[要你办的] 没按轨迹收成，下次再收", err));

/** 单号相同、承运商不矛盾、还没签收的其他包裹（合箱后一箱几个包裹同一个单号）。 */
async function sameNumberPackages(db: AppDb, pkg: typeof packages.$inferSelect) {
  const rows = await db
    .select()
    .from(packages)
    .where(
      and(
        eq(packages.trackingNo, pkg.trackingNo!),
        ne(packages.id, pkg.id),
        ne(packages.stage, "delivered"),
        ne(packages.stage, "cancelled"),
      ),
    );
  const carrier = (v: string | null) => trackedCarrierKey(realCarrier(v, pkg.trackingNo));
  const own = carrier(pkg.carrier);
  return rows.filter((r) => !own || !carrier(r.carrier) || carrier(r.carrier) === own);
}

/** 把查到的结果写进一个包裹：新事件、阶段、操作记录。target = null 时只记这次查过。 */
async function writeProviderResult(
  db: AppDb,
  target: typeof packages.$inferSelect | null,
  packageId: string,
  result: ProviderQueryResult,
  ordered: ProviderTrackEvent[],
  opts: { actor?: string; note: string },
) {
  let inserted = 0;
  let skipped = 0;
  for (const ev of target ? ordered : []) {
    const summary = eventSummary(ev);
    if (!summary || !ev.time) {
      skipped += 1;
      continue;
    }
    const write = await appendPackageEvent(db, packageId, {
      occurredAt: ev.time,
      summary,
      eventType: "track_poll",
      rawText: ev.description,
      isUserConfirmed: false,
    });
    if (write.inserted) inserted += 1;
    else skipped += 1;
  }

  let filled: FilledCarrier | undefined;
  if (target) {
    filled = await applyStageAndSummary(db, packageId, target, {
      status: result.status,
      carrier: result.carrier,
      latestSummary: await newestSummary(db, packageId, ordered),
    });
  }

  await db.insert(auditLogs).values({
    actor: opts.actor || "system",
    // 「上次查件」、冷却、先查谁都只认 track_refresh
    action: result.errorClass === "network" && !result.ok ? "package.track_offline" : "package.track_refresh",
    objectType: "package",
    objectId: packageId,
    summary: `轨迹刷新 inserted=${inserted} skipped=${skipped} provider=${result.provider || "?"}${opts.note}`,
    diff: {
      ok: result.ok,
      message: result.message,
      provider: result.provider,
      status: result.status,
      inserted,
      skipped,
      ...(filled ? { carrier: filled } : {}),
    },
  });
  return { inserted, skipped };
}

/** Read last provider pull time + last logistics event without refreshing. */
/**
 * Query a package right after it got a tracking number (核实队列关联 /
 * 确认新建), so it shows up in 物流动态 at once instead of after the next
 * poll. Waits up to timeoutMs; a slower provider keeps running in the
 * background and the reply says so. Never throws: the link itself already
 * succeeded.
 */
export async function refreshPackageTrackAfterLink(
  db: AppDb,
  packageId: string,
  opts?: { actor?: string; timeoutMs?: number },
) {
  const run = refreshPackageTrack(db, packageId, { actor: opts?.actor || currentActor() })
    .then((r) => ({
      ok: r.ok,
      pending: false as const,
      inserted: r.inserted ?? 0,
      eventCount: "eventCount" in r ? (r.eventCount ?? 0) : 0,
      cached: "cached" in r ? Boolean(r.cached) : false,
      provider: "provider" in r ? r.provider : undefined,
      stage: "stage" in r ? r.stage : undefined,
      message: r.message,
    }))
    .catch((err: unknown) => {
      const message = err instanceof Error ? err.message : String(err);
      console.error("[track] refresh after link failed", packageId, message);
      return {
        ok: false,
        pending: false as const,
        inserted: 0,
        eventCount: 0,
        cached: false,
        provider: undefined,
        stage: undefined,
        message: "查件失败，稍后可在运单详情里手动刷新",
      };
    });
  const timeoutMs = opts?.timeoutMs ?? 8_000;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<{ ok: true; pending: true; message: string }>((resolve) => {
    timer = setTimeout(
      () => resolve({ ok: true, pending: true, message: "物流商响应较慢，正在后台查询" }),
      timeoutMs,
    );
  });
  try {
    return await Promise.race([run, late]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export async function getPackageTrackMeta(db: AppDb, packageId: string) {
  const [pkg] = await db
    .select()
    .from(packages)
    .where(eq(packages.id, packageId));
  if (!pkg) return null;
  const [lastAudit] = await db
    .select({ createdAt: auditLogs.createdAt })
    .from(auditLogs)
    .where(
      and(
        eq(auditLogs.objectType, "package"),
        eq(auditLogs.objectId, packageId),
        eq(auditLogs.action, "package.track_refresh"),
      ),
    )
    .orderBy(desc(auditLogs.createdAt))
    .limit(1);
  const recentEvents = await db
    .select({
      id: events.id,
      occurredAt: events.occurredAt,
      summary: events.summary,
      packageLegId: events.packageLegId,
    })
    .from(events)
    .where(
      and(eq(events.objectType, "package"), eq(events.objectId, packageId)),
    )
    .orderBy(desc(events.occurredAt))
    .limit(20);
  const { ensurePackageLeg, listPackageLegs } = await import("./packageLegs.ts");
  await ensurePackageLeg(db, packageId);
  const legs = await listPackageLegs(db, packageId);
  const times = await trackTimesByPackageIds(db, [packageId]);

  return {
    packageId,
    stage: pkg.stage,
    trackingNo: pkg.trackingNo,
    lastEventAt: times.get(packageId)?.lastEventAt ?? null,
    lastTrackedAt: lastAudit?.createdAt
      ? lastAudit.createdAt.toISOString()
      : null,
    legs,
    recentEvents: recentEvents.map((e) => ({
      id: e.id,
      summary: e.summary,
      packageLegId: e.packageLegId,
      occurredAt: e.occurredAt ? e.occurredAt.toISOString() : null,
    })),
  };
}

/** 一轮最多查这么多个单号，省查件额度。 */
export const TRACK_POLL_BATCH = 50;

export async function pollActivePackages(
  db: AppDb,
  opts?: { mode?: string; actor?: string; /** 补查：只查这个时间以后断网没查到、到现在也没查到的 */ missedSince?: Date },
) {
  const mode = opts?.mode || "manual";
  const actor = opts?.actor || "job";
  return withSyncLock("track_poll", async () => {
    const run = await startSyncRun(db, { kind: "track_poll", mode });
    try {
      // 最久没查过的先查（没查过的最先）：按 updatedAt 倒序的话，查过的又排到最前，
      // 在途超过 50 个时后面的永远轮不到，停更提醒也就不准。
      const lastCheck = db
        .select({ id: auditLogs.objectId, at: max(auditLogs.createdAt).as("last_check") })
        .from(auditLogs)
        .where(and(eq(auditLogs.objectType, "package"), eq(auditLogs.action, "package.track_refresh")))
        .groupBy(auditLogs.objectId)
        .as("lc");
      const lastMiss = db
        .select({ id: auditLogs.objectId, at: max(auditLogs.createdAt).as("last_miss") })
        .from(auditLogs)
        .where(
          and(
            eq(auditLogs.objectType, "package"),
            eq(auditLogs.action, "package.track_offline"),
            gte(auditLogs.createdAt, opts?.missedSince ?? new Date()),
          ),
        )
        .groupBy(auditLogs.objectId)
        .as("lm");
      const all = await db
          .select({ id: packages.id, missed: sql<boolean>`${lastMiss.at} IS NOT NULL AND (${lastCheck.at} IS NULL OR ${lastCheck.at} < ${lastMiss.at})` })
          .from(packages)
          .leftJoin(lastCheck, eq(lastCheck.id, packages.id))
          .leftJoin(lastMiss, eq(lastMiss.id, packages.id))
          .where(
            and(
              isNotNull(packages.trackingNo),
              ne(packages.stage, "delivered"),
              ne(packages.stage, "cancelled"),
            ),
          )
          .orderBy(sql`${lastCheck.at} ASC NULLS FIRST`, desc(packages.updatedAt));

      const rows = opts?.missedSince ? all.filter((p) => p.missed) : all;
      // 补查时不用再查的，照样算进「巡检 N 票」，算成跳过
      const spared = Math.max(0, Math.min(all.length, TRACK_POLL_BATCH) - rows.length);

      const results = [];
      const done = new Set<string>();
      for (const pkg of rows) {
        if (results.length >= TRACK_POLL_BATCH) break;
        if (done.has(pkg.id)) continue;
        // v2.22.1：一票出错只记这一票失败，不再让整轮停下、后面的包裹都没查。
        try {
          const r = await refreshPackageTrack(db, pkg.id, { actor });
          results.push(r);
          for (const id of ("siblingIds" in r && r.siblingIds) || []) done.add(id);
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          console.warn(`[track] package ${pkg.id} failed: ${message}`);
          results.push({ ok: false as const, message: `查件出错：${message}`, inserted: 0 } as Awaited<ReturnType<typeof refreshPackageTrack>>);
        }
      }

      const polled = results.length + (opts?.missedSince ? spared : 0);
      const inserted = results.reduce((n, r) => n + (r.inserted || 0), 0);
      const synced = polled - results.filter((r) => !r.ok).length;
      const failed = results.filter((r) => !r.ok).length;
      const skipped = polled - results.length + results.filter(
        (r) => r.ok && (r.skippedProvider || r.cached),
      ).length;
      const runStatus = deriveRunStatus({ synced, failed, skipped });
      const firstFail = results.find((r) => !r.ok);
      const firstError = firstFail?.message || null;
      const errorClass = firstFail?.errorClass || null;

      await finishSyncRun(db, run.id, {
        status: runStatus,
        total: polled,
        synced,
        failed,
        skipped,
        error: errorClass
          ? `[${errorClass}] ${firstError || ""}`.trim()
          : firstError,
      });

      await db.insert(auditLogs).values({
        actor,
        action: "track.poll",
        objectType: "sync_run",
        objectId: run.id,
        summary: `查件轮询 polled=${polled} inserted=${inserted} failed=${failed}`,
        diff: { mode, polled, inserted, synced, failed, skipped },
      });

      return {
        ok: failed === 0,
        runId: run.id,
        runStatus,
        polled,
        inserted,
        synced,
        failed,
        skipped,
        /** 网络没通、过会儿值得再查的个数 */
        offline: results.filter((r) => !r.ok && "errorClass" in r && r.errorClass === "network").length,
        results,
      };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      await finishSyncRun(db, run.id, {
        status: "failed",
        error: message,
      });
      return {
        ok: false as const,
        runId: run.id,
        runStatus: "failed" as const,
        polled: 0,
        inserted: 0,
        synced: 0,
        failed: 1,
        skipped: 0,
        offline: 0,
        message,
        results: [],
      };
    }
  });
}

export async function ingestTrackWebhook(
  db: AppDb,
  input: {
    trackingNo: string;
    carrier?: string;
    status?: string;
    events?: ProviderTrackEvent[];
  },
) {
  const trackingNo = input.trackingNo.trim();
  const carrier = trackedCarrierKey(input.carrier);
  const sameNo = await db.select().from(packages).where(eq(packages.trackingNo, trackingNo));
  const matches = carrier ? sameNo.filter((p) => trackedCarrierKey(p.carrier) === carrier) : sameNo;

  if (!matches.length) {
    return {
      ok: false as const,
      message: "未找到匹配包裹，未写入",
      trackingNo,
      matched: 0,
    };
  }

  const events = Array.isArray(input.events) ? input.events : [];
  const perPackage = [];
  for (const pkg of matches) {
    let inserted = 0;
    let skipped = 0;
    const ordered = [...events].sort((a, b) => {
      return eventTimeMs(a.time) - eventTimeMs(b.time);
    });
    for (const ev of ordered) {
      const summary = eventSummary(ev);
      if (!summary || !ev.time) {
        skipped += 1;
        continue;
      }
      const write = await appendPackageEvent(db, pkg.id, {
        occurredAt: ev.time,
        summary,
        eventType: "track_webhook",
        rawText: ev.description,
        isUserConfirmed: false,
      });
      if (write.inserted) inserted += 1;
      else skipped += 1;
    }

    await applyStageAndSummary(db, pkg.id, pkg, {
      status: input.status,
      latestSummary: await newestSummary(db, pkg.id, ordered),
    });

    perPackage.push({ packageId: pkg.id, inserted, skipped });
  }
  if (perPackage.some((p) => p.inserted)) await settleByTrack(db);

  await db.insert(auditLogs).values({
    actor: "webhook",
    action: "package.track_webhook",
    objectType: "package",
    objectId: matches[0]!.id,
    summary: `webhook ${trackingNo} matched=${matches.length}`,
    diff: { trackingNo, carrier: input.carrier, perPackage },
  });

  return {
    ok: true as const,
    trackingNo,
    matched: matches.length,
    packages: perPackage,
  };
}

/**
 * Background 查件 poller. The interval comes from the settings page
 * (data/app-settings.json) or TRACK_POLL_MINUTES; changing it on the page
 * calls applyTrackPollSchedule() and takes effect without a restart.
 */
const poller: {
  db: AppDb | null;
  timer: ReturnType<typeof setInterval> | null;
  minutes: number;
  running: boolean;
} = { db: null, timer: null, minutes: 0, running: false };

async function pollTick() {
  const db = poller.db;
  if (!db) return;
  // B4: a slow provider must not start a second overlapping poll.
  if (poller.running) {
    console.log("[poll] previous run still in progress; skipping tick");
    return;
  }
  poller.running = true;
  try {
    const summary = await pollActivePackages(db, { mode: "job", actor: "poller" });
    console.log(
      `[poll] run=${summary.runId} status=${summary.runStatus} packages=${summary.polled} inserted=${summary.inserted} failed=${summary.failed ?? 0}`,
    );
  } catch (err) {
    console.error("[poll] failed", err);
  } finally {
    poller.running = false;
  }
}

/** (Re)arm the poller with the current setting. Returns the minutes in force (0 = off). */
export function applyTrackPollSchedule(opts?: { firstTickMs?: number }) {
  const { minutes } = effectiveTrackPollMinutes();
  if (poller.timer && minutes === poller.minutes) return minutes;
  if (poller.timer) clearInterval(poller.timer);
  poller.timer = null;
  poller.minutes = minutes;
  if (!poller.db || !Number.isFinite(minutes) || minutes <= 0) {
    console.log("Track poller disabled (设置页「自动查件」或 TRACK_POLL_MINUTES>0 可开启).");
    return 0;
  }
  console.log(`Track poller enabled: every ${minutes} minute(s).`);
  poller.timer = setInterval(() => void pollTick(), Math.max(1, minutes) * 60_000);
  poller.timer.unref?.();
  if (opts?.firstTickMs != null) setTimeout(() => void pollTick(), opts.firstTickMs).unref?.();
  return minutes;
}

export function startTrackPoller(db: AppDb) {
  poller.db = db;
  return applyTrackPollSchedule({ firstTickMs: 3_000 });
}

export function stopTrackPoller() {
  if (poller.timer) clearInterval(poller.timer);
  poller.timer = null;
  poller.minutes = 0;
  poller.db = null;
}
