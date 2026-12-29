/**
 * Daily sync (方案 14 · D3): mail → track poll, run by the server on a schedule
 * instead of by the page on open. The board's 「立刻同步」 calls the same chain
 * through POST /api/sync/daily. v3 (R1.8): the Notion mirror step is gone.
 *
 * A step that is not configured (no mailbox) is skipped and does not count as
 * a failure, so an unconfigured board stays quiet.
 * Each run is one sync_runs row (kind daily_sync); the per-step runs
 * (mail_sync / track_poll) are still written by the steps.
 */
import { autoTagOrders } from "./tags.ts";
import { autoClassifyOrders } from "./categories.ts";
import { currentActor } from "../identity.ts";
import type { AppDb } from "../db/client.ts";
import { enqueueDeferredInbound } from "./deferredInbounds.ts";
import { backfillMailAmounts } from "./mailIngest/amounts.ts";
import { clearOldTitles } from "./mailIngest/oldTitles.ts";
import { fillOrderDays } from "./mailIngest/orderDays.ts";
import type { MailState } from "../../shared/contracts/mailInbox.ts";
import { backfillMailArrivals } from "./mailIngest/arrivals.ts";
import { settleReviews } from "./mailIngest/reviewSweep.ts";
import { mailPublicStatus } from "./mailIngest/config.ts";
import { syncMailInbox, type MailboxOutcome } from "./mailIngest/imapSync.ts";
import { mailErrorKind } from "./mailIngest/liveState.ts";
import {
  finishSyncRun,
  listSyncRunsByKind,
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

export type DailyStep = "ok" | "partial" | "failed" | "skipped";

export type DailySyncResult = {
  ok: boolean;
  runId: string;
  runStatus: SyncRunStatus;
  steps: { mail: DailyStep; track: DailyStep };
  summary: string;
  /** 拉到了新信：是哪一次、各种状态几封。只有管理员能看，接口上再收一道 */
  mail?: { runId: string; counts: Record<MailState, number> };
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
  if (ran.every((s) => s === "ok")) return "ok";
  return ran.every((s) => s === "failed") ? "failed" : "partial";
}

/** 因为网络没通而没做完的那次，结果前面带着这个标记（重启以后也认得出来，接着补）。 */
const OFFLINE_TAG = "[network] ";
/** 第 1、2、3 次没通以后，过多久再试；都不通就等下一次定时。 */
const RETRY_AFTER_MIN = [5, 15, 30];
/** 只数这段时间里连着没通的。 */
const RETRY_WINDOW_MS = 2 * 3_600_000;

type PastRun = { status: string; error: string | null; startedAt: Date | string; finishedAt: Date | string | null };

const endedAt = (r: PastRun) => new Date(r.finishedAt ?? r.startedAt).getTime();

/** 最近接连几次都碰上网络没通的，runs 从新到旧。 */
function offlineStreak<T extends PastRun>(runs: T[], nowMs: number): T[] {
  let n = 0;
  while (n < runs.length && runs[n]!.error?.startsWith(OFFLINE_TAG) && nowMs - endedAt(runs[n]!) < RETRY_WINDOW_MS) n += 1;
  return runs.slice(0, n);
}

/** v3.4.1 网络没通时什么时候自动再试（null = 不用）。runs 从新到旧。 */
export function offlineRetryAt(runs: PastRun[], nowMs: number): number | null {
  const wait = RETRY_AFTER_MIN[offlineStreak(runs, nowMs).length - 1];
  return wait === undefined ? null : endedAt(runs[0]!) + wait * 60_000;
}

const recentRuns = (db: AppDb) => listSyncRunsByKind(db, { kind: "daily_sync", limit: RETRY_AFTER_MIN.length + 1 });

/** 好几个邮箱时，哪几个这次没读成。 */
function mailTrouble(mailboxes: MailboxOutcome[]): string {
  const bad = mailboxes.filter((m) => !m.ok);
  if (!bad.length) return "";
  return `（${bad.map((m) => `${m.label} ${m.paused ? "登录失败暂停中" : "没读成"}`).join("，")}）`;
}

export async function runDailySync(
  db: AppDb,
  opts?: { mode?: string; actor?: string; /** 网络没通以后的补查 */ retry?: boolean },
): Promise<DailySyncResult> {
  const mode = opts?.mode || "manual";
  const actor = opts?.actor || currentActor();
  return withSyncLock("daily_sync", async () => {
    // 补查只查这一轮断网以来没查到的，查到过的不管多久以前查的都不再查
    const first = opts?.retry ? offlineStreak(await recentRuns(db), Date.now()).at(-1) : undefined;
    const run = await startSyncRun(db, { kind: "daily_sync", mode });
    const parts: string[] = [];
    let offline = false;
    let pulled: DailySyncResult["mail"];
    const steps: DailySyncResult["steps"] = {
      mail: "skipped",
      track: "skipped",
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
        if (mail.ok && mail.inserted && mail.counts) pulled = { runId: mail.runId, counts: mail.counts };
        offline ||= mail.ok
          ? mail.mailboxes.some((m) => !m.ok && mailErrorKind(m.message) === "network")
          : mailErrorKind(mail.message) === "network";
        parts.push(
          mail.ok
            ? `邮件 拉${mail.fetched ?? 0}/新${mail.inserted ?? 0}/处理${mail.processed ?? 0}${mailTrouble(mail.mailboxes)}`
            : `邮件失败：${mail.message || "未知错误"}`,
        );
      }

      const track = await pollActivePackages(db, { mode, actor, missedSince: first?.startedAt });
      steps.track = track.ok ? "ok" : track.runStatus === "partial" ? "partial" : "failed";
      offline ||= track.offline > 0;
      const why = track.offline ? "网络没通" : "message" in track ? track.message : "";
      parts.push(
        track.ok
          ? `查件 ${first ? `补查${track.polled - track.skipped}` : `轮询${track.polled ?? 0}`}/新事件${track.inserted ?? 0}`
          : steps.track === "partial"
            ? `查件 ${first ? `补查到${track.synced - track.skipped}` : `查到${track.synced}`}/没查到${track.failed}${why ? `（${why}）` : ""}/新事件${track.inserted}`
            : `查件失败：${why || "都没查到"}`,
      );

      // 邮件里写了实付、订单还空着的补上；放在取汇率前面，补出来的单当次就有下单那天的汇率
      const prices = isWriteFrozen() ? null : await backfillMailAmounts(db).catch(() => null);
      if (prices?.filled) parts.push(`从邮件补价格 ${prices.filled} 单`);
      const ordered = isWriteFrozen() ? 0 : await fillOrderDays(db).catch(() => 0);
      if (ordered) parts.push(`从确认信补下单日期 ${ordered} 单`);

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
              : fx.reason === "frozen"
                ? "汇率 停写中，没有更新"
                : "汇率 已是最新",
      );

      // 跟买货无关的信只留 90 天的标题
      const cleared = isWriteFrozen() ? 0 : await clearOldTitles(db).catch(() => 0);
      if (cleared) parts.push(`清掉 ${cleared} 封无关旧信的标题`);

      // 以前处理过的发货邮件里写了到货日的，补给还空着的订单（每封只读一次，不联网）
      const dates = isWriteFrozen() ? null : await backfillMailArrivals(db).catch(() => null);
      if (dates?.filled) parts.push(`从旧邮件补到货日 ${dates.filled} 单`);
      // 待核实的信里，单号后来进了看板的并进去
      const settled = isWriteFrozen() ? 0 : await settleReviews(db).catch(() => 0);
      if (settled) parts.push(`核实队列自动并入 ${settled} 封`);

      // v2.44.0 按关键词给新订单打转运标签（邮件、导入进来的也算）；出错不影响这次同步的结果
      const auto = await autoTagOrders(db, "all").catch(() => null);
      if (auto?.tagged) parts.push(`自动标签 ${auto.tagged} 个`);
      // v2.47.0 按关键词归货物分类（只动还没归过类的单）
      const cls = await autoClassifyOrders(db, "all").catch(() => null);
      if (cls?.classified) parts.push(`自动归类 ${cls.classified} 单`);
    } catch (err) {
      parts.push(`中断：${err instanceof Error ? err.message : String(err)}`);
      const summary = parts.join(" · ");
      await finishSyncRun(db, run.id, { status: "failed", error: summary });
      return { ok: false, runId: run.id, runStatus: "failed", steps, summary };
    }

    const runStatus = overall([steps.mail, steps.track]);
    const summary = parts.join(" · ");
    const ran = Object.values(steps).filter((s) => s !== "skipped");
    await finishSyncRun(db, run.id, {
      status: runStatus,
      total: ran.length,
      synced: ran.filter((s) => s === "ok").length,
      failed: ran.filter((s) => s === "failed").length,
      skipped: 2 - ran.length,
      // sync_runs has no summary column; keep the text for failed runs only.
      error: runStatus === "ok" && !offline ? null : `${offline ? OFFLINE_TAG : ""}${summary}`,
    });
    if (mode !== "daily") void replanHook?.();
    return { ok: runStatus === "ok", runId: run.id, runStatus, steps, summary, ...(pulled ? { mail: pulled } : {}) };
  });
}

export type DailySchedule = {
  enabled: boolean;
  /** interval mode only (0 otherwise), kept for older pages. */
  everyMinutes: number;
  nextAt: string | null;
  /** v3.4.1 nextAt 是网络没通以后的补查，不是平常的那一次 */
  retry: boolean;
  mode: SyncScheduleMode;
  /** 「每天 08:00、20:00」「每 6 小时」 */
  label: string;
  source: "settings" | "env" | "default";
};

const OFF: DailySchedule = {
  enabled: false,
  everyMinutes: 0,
  nextAt: null,
  retry: false,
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
const RETRY_MIN_DELAY_MS = 15_000;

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

  const describe = (config: SyncScheduleConfig, source: DailySchedule["source"], nextMs: number | null, retry = false): DailySchedule => ({
    enabled: nextMs !== null,
    everyMinutes: config.mode === "interval" ? config.everyMinutes : 0,
    nextAt: nextMs === null ? null : new Date(nextMs).toISOString(),
    retry,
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
    let retryMs: number | null = null;
    try {
      const runs = await recentRuns(db);
      const t = runs[0]?.startedAt ? new Date(runs[0].startedAt).getTime() : 0;
      if (Number.isFinite(t)) lastMs = t;
      retryMs = offlineRetryAt(runs, Date.now());
    } catch (err) {
      console.error("[daily] could not read last run", err);
    }
    if (stopped) return;
    const now = Date.now();
    // A slot from before the schedule was saved is not "missed": saving
    // 每天 20:00 at 23:00 must not start a sync right away.
    const slot = nextSyncAt(config, Math.max(lastMs, Math.min(savedAtMs, now)), now);
    // 定时关掉的不补查；重启后已经过了补查时间的，等网络几秒再查
    const retry = slot !== null && retryMs !== null && retryMs < slot;
    const next = retry ? Math.max(retryMs!, now + RETRY_MIN_DELAY_MS) : slot;
    schedule = describe(config, source, next, retry);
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
      const retry = schedule.retry;
      const result = await runDailySync(db, { mode: "daily", actor: "scheduler", retry });
      console.log(`[daily] ${retry ? "补查 " : ""}run=${result.runId} status=${result.runStatus} ${result.summary}`);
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
