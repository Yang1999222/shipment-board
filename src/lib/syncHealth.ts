import { dateTimeFormat } from "./intlCache.ts";
import { shanghaiMinute } from "./shanghaiTime.ts";
/** Present Notion mirror sync_runs / failed mirrors for the board strip. */

export type SyncRunView = {
  id?: string;
  mode?: string;
  status?: string;
  total?: number;
  synced?: number;
  failed?: number;
  skipped?: number;
  startedAt?: string | null;
  finishedAt?: string | null;
  error?: string | null;
};

export type MirrorFailView = {
  orderId: string;
  lastError?: string | null;
  attempts?: number;
};

/** 「1/3 08:40」，不是今年的「2026/12/27 08:40」（北京时间） */
export function formatSyncClock(iso?: string | null, nowMs = Date.now()): string {
  if (!iso) return "—";
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return "—";
  return dateTimeFormat("zh-CN", {
    timeZone: "Asia/Shanghai",
    ...(shanghaiMinute(ms).slice(0, 4) === shanghaiMinute(nowMs).slice(0, 4) ? {} : { year: "numeric" as const }),
    month: "numeric",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  }).format(new Date(ms));
}

function statusLabel(status?: string | null): string {
  if (status === "ok") return "成功";
  if (status === "partial") return "部分失败";
  if (status === "failed") return "失败";
  if (status === "running") return "进行中";
  return status || "未知";
}

export function describeSyncRun(
  label: string,
  run?: SyncRunView | null,
  emptyText?: string,
): string {
  if (!run) return emptyText || `尚未做过${label}`;
  const when = formatSyncClock(run.finishedAt || run.startedAt);
  const counts = `成功 ${run.synced ?? 0} / 失败 ${run.failed ?? 0} / 跳过 ${run.skipped ?? 0}`;
  return `上次${label} ${when} · ${statusLabel(run.status)} · ${counts}`;
}

export function describeNotionRun(run?: SyncRunView | null): string {
  return describeSyncRun("镜像", run, "尚未做过 Notion 镜像");
}

export function describeMailRun(run?: SyncRunView | null): string {
  return describeSyncRun("邮件", run, "尚未同步邮件");
}

export function describeTrackRun(run?: SyncRunView | null): string {
  return describeSyncRun("查件", run, "尚未轮询查件");
}

/** 首页同步栏：上次自动查件有几个没查到、什么时候再查（v3.4.1）。都查到了是空的。 */
export function trackTrouble(
  run: SyncRunView | null | undefined,
  schedule: { nextAt: string | null; retry?: boolean } | null | undefined,
): string {
  const n = run?.status === "partial" || run?.status === "failed" ? (run.failed ?? 0) : 0;
  if (!n) return "";
  const why = /^\[network\]/.test(run?.error ?? "") ? "网络没通" : (describeTaggedError(run?.error)?.split("：")[0] ?? "");
  const again = schedule?.retry && schedule.nextAt ? `，${formatSyncClock(schedule.nextAt)} 自动再查` : "";
  return `${n} 个包裹没查到${why ? `（${why}）` : ""}${again}`;
}

export function firstMirrorError(mirrors: MirrorFailView[]): string | null {
  const failed = mirrors.filter((m) => m.lastError);
  if (!failed.length) return null;
  const err = String(failed[0]!.lastError || "").trim();
  return err ? err.slice(0, 160) : null;
}

/** Pretty-print sync_runs.error that may be tagged `[auth] …`. */
export function describeTaggedError(error?: string | null): string | null {
  if (!error) return null;
  const m = /^\[([a-z_]+)\]\s*(.*)$/i.exec(String(error).trim());
  if (!m) return String(error).slice(0, 160);
  const cls = m[1]!.toLowerCase();
  const labels: Record<string, string> = {
    auth: "凭证无效或未授权",
    quota: "供应商额度/限流",
    not_found: "供应商暂无此单",
    invalid: "运单号无效",
    network: "网络或超时",
    upstream: "供应商接口异常",
    empty: "已连通但暂无轨迹",
    unknown: "未知错误",
  };
  const label = labels[cls] || cls;
  const rest = (m[2] || "").trim();
  return rest ? `${label}：${rest.slice(0, 120)}` : label;
}

export function packageStageLabel(stage?: string | null): string {
  switch (stage) {
    case "delivered":
      return "最终签收";
    case "at_warehouse":
      return "转运仓 / 待集运";
    case "awaiting_pickup":
      return "待取件";
    case "in_transit":
      return "运输中";
    case "customs":
      return "清关中";
    case "pending_ship":
      return "待发货";
    case "cancelled":
      return "已取消";
    case "unknown":
      return "未知阶段";
    default:
      return stage || "未知阶段";
  }
}
