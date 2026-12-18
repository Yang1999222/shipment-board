/**
 * Daily sync (方案 14 · D3): mail → track poll → due Notion mirror jobs, run by
 * the server on a schedule instead of by the page on open. The board's
 * 「立刻同步」 calls the same chain through POST /api/sync/daily.
 *
 * Steps that are not configured (no mailbox, no Notion token) are skipped and
 * do not count as failures, so an unconfigured board stays quiet.
 * Each run is one sync_runs row (kind daily_sync); the per-step runs
 * (mail_sync / track_poll / notion_mirror) are still written by the steps.
 */
import { autoTagOrders } from "./tags.ts";
import { autoClassifyOrders } from "./categories.ts";
import { currentActor } from "../identity.ts";
import type { AppDb } from "../db/client.ts";
import { enqueueDeferredInbound } from "./deferredInbounds.ts";
import { mailPublicStatus } from "./mailIngest/config.ts";
import { syncMailInbox } from "./mailIngest/imapSync.ts";
import { notionConfigured } from "./notionClient.ts";
import { runNotionMirrorSync } from "./notionSync.ts";
import {
  finishSyncRun,
  latestSyncRun,
  startSyncRun,
  withSyncLock,
  type SyncRunStatus,
} from "./syncRuns.ts";
import { pollActivePackages } from "./trackRefresh.ts";
import { refreshIfStale } from "./fxRates.ts";
import { backfillOrderRates } from "./bill.ts";
import { isWriteFrozen } from "./writeFreeze.ts";
import { readAppSettings } from "./appSettings.ts";
import {
  defaultSyncSchedule,
  nextSyncAt,
  syncScheduleLabel,
  type SyncScheduleConfig,
  type SyncScheduleMode,
} from "./syncSchedule.ts";

export type DailyStep = "ok" | "failed" | "skipped";

export type DailySyncResult = {
  ok: boolean;
  runId: string;
  runStatus: SyncRunStatus;
  steps: { mail: DailyStep; track: DailyStep; notion: DailyStep };
  summary: string;
};

export const DEFAULT_DAILY_SYNC_MINUTES = 360;

export function dailySyncMinutes(): number {
  const raw = process.env.DAILY_SYNC_MINUTES;
  if (raw === undefined || raw.trim() === "") return DEFAULT_DAILY_SYNC_MINUTES;
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? n : 0;
}

function overall(steps: DailyStep[]): SyncRunStatus {
  const ran = steps.filter((s) => s !== "skipped");
  const failed = ran.filter((s) => s === "failed").length;
  if (failed === 0) return "ok";
  return failed === ran.length ? "failed" : "partial";
}

export async function runDailySync(
  db: AppDb,
  opts?: { mode?: string; actor?: string },
): Promise<DailySyncResult> {
  const mode = opts?.mode || "manual";
  const actor = opts?.actor || currentActor();
  return withSyncLock("daily_sync", async () => {
    const run = await startSyncRun(db, { kind: "daily_sync", mode });
    const parts: string[] = [];
    const steps: DailySyncResult["steps"] = {
      mail: "skipped",
      track: "skipped",
      notion: "skipped",
    };

    try {
      if (!mailPublicStatus().configured) {
        parts.push("邮件未配置，跳过");
      } else if (mode !== "manual" && !readAppSettings().mailAuto) {
        // v2.38.0 邮件设成手动：定时同步不读邮箱，只在你点「拉取」或「立刻同步」时读
        parts.push("邮件手动模式，跳过");
      } else if (isWriteFrozen()) {
        await enqueueDeferredInbound(db, "mail_sync", { process: true, mode });
        parts.push("停写中：邮件同步已入队");
      } else {
        const mail = await syncMailInbox(db, { process: true, mode });
        steps.mail = mail.ok ? "ok" : "failed";
        parts.push(
          mail.ok
            ? `邮件 拉${mail.fetched ?? 0}/新${mail.inserted ?? 0}/处理${mail.processed ?? 0}`
            : `邮件失败：${mail.message || "未知错误"}`,
        );
      }

      const track = await pollActivePackages(db, { mode, actor });
      steps.track = track.ok ? "ok" : "failed";
      parts.push(
        track.ok
          ? `查件 轮询${track.polled ?? 0}/新事件${track.inserted ?? 0}`
          : `查件失败：${("message" in track && track.message) || "部分包裹失败"}`,
      );

      // Best effort: rates never change the run's status.
      const fx = await refreshIfStale(db);
      const hist = await backfillOrderRates(db);
      parts.push(
        fx.refreshed
          ? `汇率 已更新${"inserted" in hist && hist.inserted ? `/补历史${hist.inserted}天` : ""}`
          : fx.reason === "failed"
            ? "汇率 更新失败（沿用旧汇率）"
            : fx.reason === "disabled"
              ? "汇率 自动更新已关闭"
              : "汇率 已是最新",
      );

      // v2.44.0 按关键词给新订单打转运标签（邮件、导入进来的也算）；出错不影响这次同步的结果
      const auto = await autoTagOrders(db, "all").catch(() => null);
      if (auto?.tagged) parts.push(`自动标签 ${auto.tagged} 个`);
      // v2.47.0 按关键词归货物分类（只动还没归过类的单）
      const cls = await autoClassifyOrders(db, "all").catch(() => null);
      if (cls?.classified) parts.push(`自动归类 ${cls.classified} 单`);

      if (!notionConfigured()) {
        parts.push("镜像未配置");
      } else {
        // Only drain due jobs — never a blind mode=all from the daily path.
        const notion = await runNotionMirrorSync(db, {
          mode: "due",
          actor,
          requireClient: false,
          limit: 20,
        });
        steps.notion = notion.ok ? "ok" : "failed";
        parts.push(
          notion.ok
            ? `镜像到期 同步${"synced" in notion ? notion.synced : 0}/失败${"failed" in notion ? notion.failed : 0}`
            : `镜像失败：${("message" in notion && notion.message) || "未知错误"}`,
        );
      }
    } catch (err) {
      parts.push(`中断：${err instanceof Error ? err.message : String(err)}`);
      const summary = parts.join(" · ");
      await finishSyncRun(db, run.id, { status: "failed", error: summary });
      return { ok: false, runId: run.id, runStatus: "failed", steps, summary };
    }

    const runStatus = overall([steps.mail, steps.track, steps.notion]);
    const summary = parts.join(" · ");
    const ran = Object.values(steps).filter((s) => s !== "skipped");
    await finishSyncRun(db, run.id, {
      status: runStatus,
      total: ran.length,
      synced: ran.filter((s) => s === "ok").length,
      failed: ran.filter((s) => s === "failed").length,
      skipped: 3 - ran.length,
      // sync_runs has no summary column; keep the text for failed runs only.
      error: runStatus === "ok" ? null : summary,
    });
    if (mode !== "daily") void replanHook?.();
    return { ok: runStatus === "ok", runId: run.id, runStatus, steps, summary };
  });
}

export type DailySchedule = {
  enabled: boolean;
  /** interval mode only (0 otherwise), kept for older pages. */
  everyMinutes: number;
  nextAt: string | null;
  mode: SyncScheduleMode;
  /** 「每天 08:00、20:00」「每 6 小时」 */
  label: string;
  source: "settings" | "env" | "default";
};

const OFF: DailySchedule = {
  enabled: false,
  everyMinutes: 0,
  nextAt: null,
  mode: "off",
  label: "定时同步已关闭",
  source: "default",
};

let schedule: DailySchedule = OFF;
/** Set while the scheduler runs: re-plans (after a manual run or a settings change). */
let replanHook: (() => Promise<void>) | null = null;

export function dailySyncSchedule(): DailySchedule {
  return schedule;
}

/** The schedule in force: 设置 → 同步时间 wins; otherwise DAILY_SYNC_MINUTES. */
export function effectiveSyncSchedule(): {
  config: SyncScheduleConfig;
  source: DailySchedule["source"];
  /** When the settings file was last saved (0 = not from settings). */
  savedAtMs: number;
} {
  const settings = readAppSettings();
  if (settings.dailySync) {
    const t = settings.updatedAt ? Date.parse(settings.updatedAt) : 0;
    return { config: settings.dailySync, source: "settings", savedAtMs: Number.isFinite(t) ? t : 0 };
  }
  const raw = process.env.DAILY_SYNC_MINUTES;
  return {
    config: defaultSyncSchedule(dailySyncMinutes()),
    source: raw === undefined || raw.trim() === "" ? "default" : "env",
    savedAtMs: 0,
  };
}

/** Re-plan now (settings changed). Resolves once the next run time is known. */
export async function applyDailySyncSchedule(): Promise<DailySchedule> {
  await replanHook?.();
  return schedule;
}

/** Long timers are capped and re-planned, so clock jumps and sleep do not drift far. */
const MAX_TIMER_MS = 3_600_000;

/**
 * Run the system sync on the schedule from effectiveSyncSchedule(). The next
 * run is timed from the last daily_sync row, so a restart does not re-run a
 * sync that just happened, a manual run pushes an interval run out, and a
 * fixed-time slot missed while the board was off runs once on start.
 */
export function startDailySyncScheduler(db: AppDb) {
  let timer: ReturnType<typeof setTimeout> | null = null;
  let stopped = false;
  let dueAt: number | null = null;
  let lastLog = "";

  const describe = (config: SyncScheduleConfig, source: DailySchedule["source"], nextMs: number | null): DailySchedule => ({
    enabled: nextMs !== null,
    everyMinutes: config.mode === "interval" ? config.everyMinutes : 0,
    nextAt: nextMs === null ? null : new Date(nextMs).toISOString(),
    mode: config.mode,
    label: syncScheduleLabel(config, Date.now()),
    source,
  });

  const log = (line: string) => {
    if (line !== lastLog) console.log(line);
    lastLog = line;
  };

  const plan = async () => {
    if (stopped) return;
    const { config, source, savedAtMs } = effectiveSyncSchedule();
    let lastMs = 0;
    try {
      const last = await latestSyncRun(db, "daily_sync");
      const t = last?.startedAt ? new Date(last.startedAt).getTime() : 0;
      if (Number.isFinite(t)) lastMs = t;
    } catch (err) {
      console.error("[daily] could not read last run", err);
    }
    if (stopped) return;
    const now = Date.now();
    // A slot from before the schedule was saved is not "missed": saving
    // 每天 20:00 at 23:00 must not start a sync right away.
    const next = nextSyncAt(config, Math.max(lastMs, Math.min(savedAtMs, now)), now);
    schedule = describe(config, source, next);
    if (timer) clearTimeout(timer); // two overlapping plans must leave one timer
    timer = null;
    dueAt = next;
    if (next === null) {
      log(
        source === "settings"
          ? "Daily sync scheduler: nothing planned (设置 → 同步时间)."
          : "Daily sync scheduler disabled (DAILY_SYNC_MINUTES=0).",
      );
      return;
    }
    log(`Daily sync scheduler: ${schedule.label}.`);
    timer = setTimeout(() => void tick(), Math.min(Math.max(next - now, 0), MAX_TIMER_MS));
    timer.unref?.();
  };

  const tick = async () => {
    if (stopped) return;
    // Not due yet (a capped timer, or one that fired early): starting before
    // the slot would leave the slot "missed" and run it a second time.
    if (dueAt === null || Date.now() < dueAt) {
      await plan();
      return;
    }
    try {
      const result = await runDailySync(db, { mode: "daily", actor: "scheduler" });
      console.log(`[daily] run=${result.runId} status=${result.runStatus} ${result.summary}`);
    } catch (err) {
      console.error("[daily] failed", err);
    }
    await plan();
  };

  // Known at once when nothing can be planned, before the first DB read.
  const initial = effectiveSyncSchedule();
  schedule = initial.config.mode === "off" && initial.config.dates.length === 0
    ? { ...OFF, source: initial.source }
    : describe(initial.config, initial.source, null);
  replanHook = plan;
  void plan();
  return {
    stop() {
      stopped = true;
      replanHook = null;
      if (timer) clearTimeout(timer);
      schedule = OFF;
    },
  };
}
