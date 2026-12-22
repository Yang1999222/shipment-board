import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { runDailySync } from "../lib/dailySync.ts";
import {
  fetchNotionSyncStatus,
  runNotionSync,
  type NotionSyncStatus,
} from "../lib/notionSyncApi.ts";
import {
  describeMailRun,
  describeNotionRun,
  describeTaggedError,
  describeTrackRun,
  firstMirrorError,
  formatSyncClock,
} from "../lib/syncHealth.ts";
import { formatRelativeZh } from "../lib/relativeTime.ts";
import { useMailPull } from "../lib/useMailPull.ts";
import { boardKeys } from "../queries/boardData.ts";
import { HomeMailPullButton, HomeMailPullStatus } from "./HomeMailPull.tsx";

function formatEvery(minutes: number): string {
  if (minutes % 60 === 0) return `${minutes / 60} 小时`;
  return `${minutes} 分钟`;
}

export function DailySyncBar({
  apiOnline,
  onSynced,
  compact = false,
  onOpenMailSettings,
}: {
  apiOnline: boolean;
  onSynced?: () => void | Promise<void>;
  /** Stitch home strip: last sync + primary action only. */
  compact?: boolean;
  /** 打开「设置 → 数据接入」（邮箱没接、登录失败时用）。 */
  onOpenMailSettings?: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [retryBusy, setRetryBusy] = useState(false);
  const [msg, setMsg] = useState("");
  // The server runs the daily sync on its schedule (方案 14); the page only
  // watches: every 2 min while the tab is visible, and when it becomes
  // visible again (refetchOnWindowFocus listens to visibilitychange).
  const qc = useQueryClient();
  // v3 按日期拉邮件，只在主界面的同步栏上
  const mail = useMailPull({ enabled: apiOnline && compact, remember: false, onSynced });
  const { data } = useQuery({
    queryKey: boardKeys.syncStatus,
    queryFn: fetchNotionSyncStatus,
    enabled: apiOnline,
    staleTime: 0,
    refetchInterval: 120_000,
    refetchOnWindowFocus: true,
  });
  const notion: NotionSyncStatus | null = apiOnline ? (data ?? null) : null;

  // A finished daily_sync this page has not seen means the server synced in
  // the background, so the board should refresh. undefined = not loaded yet;
  // the first run seen is only recorded. Runs started here are skipped: run()
  // already refreshes the board.
  const latest = notion?.daily?.latest;
  const finishedRunId =
    !notion || notion.ok === false
      ? undefined
      : latest && latest.status !== "running"
        ? latest.id
        : null;
  const seenDailyRun = useRef<string | null | undefined>(undefined);
  const ownRuns = useRef(new Set<string>());
  const onSyncedRef = useRef(onSynced);
  useEffect(() => {
    onSyncedRef.current = onSynced;
  }, [onSynced]);
  useEffect(() => {
    if (finishedRunId === undefined) return;
    const prev = seenDailyRun.current;
    seenDailyRun.current = finishedRunId;
    if (
      prev !== undefined &&
      finishedRunId &&
      prev !== finishedRunId &&
      !ownRuns.current.has(finishedRunId)
    ) {
      void onSyncedRef.current?.();
    }
  }, [finishedRunId]);

  async function refreshNotionHealth() {
    await qc.refetchQueries({ queryKey: boardKeys.syncStatus, exact: true });
  }

  async function run() {
    if (busy || !apiOnline) return;
    setBusy(true);
    setMsg("");
    try {
      const result = await runDailySync();
      if (result.runId) ownRuns.current.add(result.runId);
      setMsg(
        result.ok
          ? `同步完成：${result.summary}`
          : `同步部分失败：${result.summary}`,
      );
      await refreshNotionHealth();
      await onSynced?.();
    } catch (err) {
      setMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  async function retryNotionFails() {
    if (retryBusy || !apiOnline) return;
    setRetryBusy(true);
    setMsg("");
    try {
      const result = await runNotionSync({ mode: "due", limit: 50 });
      if (!result.ok) {
        setMsg(
          result.message ||
            "Notion 重试失败（本地台账不受影响，可稍后再试）",
        );
      } else {
        setMsg(
          `镜像到期冲刷：同步 ${result.synced ?? 0}，失败 ${result.failed ?? 0}，跳过 ${result.skipped ?? 0}`,
        );
      }
      await refreshNotionHealth();
    } catch (err) {
      setMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setRetryBusy(false);
    }
  }

  if (!apiOnline) return null;

  if (compact) {
    const lastAt = notion?.daily?.lastOkAt || null;
    const trackRun = notion?.latest?.track_poll || null;
    const inTransitCount =
      trackRun && typeof trackRun.total === "number" ? trackRun.total : null;
    const next = notion?.daily?.schedule;
    const nextHint = next?.enabled && next.nextAt ? ` · 下次自动同步 ${formatSyncClock(next.nextAt)}` : "";
    const providerHint =
      inTransitCount != null
        ? `自动巡检 ${inTransitCount} 票在途包裹 · 数据源 TrackingMore`
        : "自动巡检在途包裹 · 拉邮件 · 到期镜像";
    return (
      <section
        className="section daily-sync daily-sync-compact"
        aria-labelledby="daily-sync-heading"
      >
        <div className="daily-sync-row">
          {/* v2.39.0 聚焦跟进：压成一行，「最近系统同步 5 分钟前」在前，绝对时间放在提示里 */}
          <div className="daily-sync-copy daily-sync-oneline">
            <h2 id="daily-sync-heading" className="daily-sync-pill" title={lastAt ? `最近系统同步 ${formatSyncClock(lastAt)}` : undefined}>
              <span aria-hidden="true">☁</span>
              最近系统同步 {lastAt ? formatRelativeZh(lastAt) : "尚未同步"}
            </h2>
            <p>
              {providerHint}
              {nextHint}
            </p>
          </div>
          <div className="daily-sync-actions">
            <HomeMailPullButton mail={mail} disabled={busy} onOpenSettings={onOpenMailSettings} />
            <button
              type="button"
              className="btn-primary"
              disabled={busy || mail.busy}
              onClick={() => void run()}
            >
              {busy ? "同步中…" : "立即同步"}
            </button>
          </div>
        </div>
        <HomeMailPullStatus mail={mail} onOpenSettings={onOpenMailSettings} />
        {msg ? (
          <p className="form-msg" role="status">
            {msg}
          </p>
        ) : null}
      </section>
    );
  }

  const failedMirrors =
    notion?.summary?.failedMirrors ??
    notion?.mirrors?.filter((m) =>
      ["failed", "retry_wait", "uncertain"].includes(m.status),
    ).length ??
    0;
  const lastRun =
    notion?.latest?.notion_mirror ||
    notion?.summary?.lastRun ||
    notion?.runs?.[0] ||
    null;
  const mailConfigured = notion?.mailConfigured !== false;
  const mailRun = notion?.latest?.mail_sync || null;
  const lastAt = notion?.daily?.lastOkAt || null;
  const schedule = notion?.daily?.schedule;
  const trackRun = notion?.latest?.track_poll || null;
  const mirrorError =
    notion?.summary?.lastError ||
    firstMirrorError(
      (notion?.mirrors || [])
        .filter((m) => m.status === "failed")
        .map((m) => ({
          orderId: m.orderId,
          lastError: m.lastError,
          attempts: m.attempts,
        })),
    );
  const pipelineError =
    describeTaggedError(
      mailConfigured &&
        (mailRun?.status === "failed" || mailRun?.status === "partial")
        ? mailRun.error
        : null,
    ) ||
    describeTaggedError(
      trackRun?.status === "failed" || trackRun?.status === "partial"
        ? trackRun.error
        : null,
    ) ||
    mirrorError;

  return (
    <section className="section daily-sync" aria-labelledby="daily-sync-heading">
      <div className="daily-sync-row">
        <div className="daily-sync-copy">
          <h2 id="daily-sync-heading">今日同步</h2>
          <p>
            拉邮件 + 刷新在途查件 + 到期镜像。上次成功：
            {formatSyncClock(lastAt)}（上海时区）
          </p>
          <p className="daily-sync-notion">
            {schedule?.enabled
              ? `服务端自动同步：${schedule.label ?? `每 ${formatEvery(schedule.everyMinutes)}`}，下次 ${formatSyncClock(schedule.nextAt)}`
              : "服务端没有安排自动同步，可手动同步；在「设置 → 同步时间」里选时间"}
          </p>
          <p className="daily-sync-notion">
            {mailConfigured
              ? describeMailRun(mailRun)
              : "没有接邮箱：同步时跳过邮件。订单可以手动导入，或用接口推送（侧栏「更多 → 设置 → 数据接入」）"}
          </p>
          <p className="daily-sync-notion">{describeTrackRun(trackRun)}</p>
          <p className="daily-sync-notion">
            {notion?.configured === false
              ? "Notion 未配置：本地记账可用，配置令牌后再镜像。"
              : describeNotionRun(lastRun)}
            {failedMirrors > 0
              ? ` · ${failedMirrors} 条镜像待重试`
              : ""}
          </p>
          {pipelineError ? (
            <p className="field-hint daily-sync-error" role="status">
              原因：{pipelineError}
            </p>
          ) : null}
        </div>
        <div className="daily-sync-actions">
          <button
            type="button"
            className="btn-primary"
            disabled={busy}
            onClick={() => void run()}
          >
            {busy ? "同步中…" : "立刻同步"}
          </button>
          {failedMirrors > 0 ? (
            <button
              type="button"
              className="btn-ghost"
              disabled={retryBusy}
              onClick={() => void retryNotionFails()}
            >
              {retryBusy ? "冲刷中…" : "冲刷到期镜像"}
            </button>
          ) : null}
        </div>
      </div>
      {msg ? (
        <p className="form-msg" role="status">
          {msg}
        </p>
      ) : null}
    </section>
  );
}
