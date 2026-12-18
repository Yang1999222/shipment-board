/**
 * 待办事情清单（v2.10.0，Stitch「待办事情清单」，Notion 风格）的纯逻辑：
 * 视图（全部 / 今天 / 待完成 / 已完成）、日期显示、状态标签。
 */
import { isShipmentDone } from "./shipmentDone.ts";
import { shanghaiDateKey, formatCompletedClock, type ApiTask } from "./tasksApi.ts";
import type { Shipment } from "../types.ts";

export type TaskView = "all" | "today" | "pending" | "completed";

export const TASK_VIEWS: { id: TaskView; label: string; hint?: string }[] = [
  { id: "all", label: "全部" },
  { id: "today", label: "今天", hint: "今天到期和已经逾期的" },
  { id: "pending", label: "待完成" },
  { id: "completed", label: "已完成", hint: "今天完成的" },
];

/** 今天到期或已逾期（上海日期）。没设日期的不算。 */
export function isDueByToday(task: Pick<ApiTask, "dueAt">, nowMs: number): boolean {
  if (!task.dueAt) return false;
  const ms = Date.parse(task.dueAt);
  if (!Number.isFinite(ms)) return false;
  return shanghaiDateKey(ms) <= shanghaiDateKey(nowMs);
}

export function viewCounts(open: ApiTask[], done: ApiTask[], nowMs: number): Record<TaskView, number> {
  return {
    all: open.length + done.length,
    today: open.filter((t) => isDueByToday(t, nowMs)).length + done.length,
    pending: open.length,
    completed: done.length,
  };
}

/** 这个视图里显示哪些（待完成组、已完成组）。已完成组只放今天完成的。 */
export function rowsForView<T extends Pick<ApiTask, "dueAt">>(
  view: TaskView,
  open: T[],
  done: T[],
  nowMs: number,
): { open: T[]; done: T[] } {
  if (view === "pending") return { open, done: [] };
  if (view === "completed") return { open: [], done };
  if (view === "today") return { open: open.filter((t) => isDueByToday(t, nowMs)), done };
  return { open, done };
}

/**
 * 「今天 12-10」「明天 12-11」「昨天 12-09」「12-13」「2027-01-03」，没设 =「未设置」。
 * 有具体时间（不是 00:00 / 23:59）时加上时间。
 */
export function formatTaskDay(dueAt: string | null | undefined, nowMs: number): string {
  if (!dueAt) return "未设置";
  const ms = Date.parse(dueAt);
  if (!Number.isFinite(ms)) return "未设置";
  const key = shanghaiDateKey(ms);
  const today = shanghaiDateKey(nowMs);
  const day = (k: string) => Date.parse(`${k}T00:00:00Z`);
  const diff = Math.round((day(key) - day(today)) / 86_400_000);
  const md = key.slice(5);
  const base =
    diff === 0 ? `今天 ${md}` : diff === 1 ? `明天 ${md}` : diff === -1 ? `昨天 ${md}` : key.slice(0, 4) === today.slice(0, 4) ? md : key;
  const clock = formatCompletedClock(dueAt);
  return clock && clock !== "00:00" && clock !== "23:59" ? `${base} ${clock}` : base;
}

/** 只填了日期的新事项：截止设成当天 23:59（上海），当天之内不算逾期。 */
export function dueFromDate(date: string): string | null {
  return /^\d{4}-\d{2}-\d{2}$/.test(date) ? new Date(`${date}T23:59:00+08:00`).toISOString() : null;
}

export type TaskBadge = { text: string; tone: "amber" | "teal" | "neutral"; icon?: "clock" };

const STALE_MS = 48 * 3_600_000;

/** 标题后面的小标签：停更 > 逾期 > 类型。手动事项没有。 */
export function taskBadge(
  task: Pick<ApiTask, "type" | "dueAt">,
  typeLabel: string,
  ship: Shipment | undefined,
  nowMs: number,
): TaskBadge | null {
  const at = ship?.eventAt ? Date.parse(ship.eventAt) : NaN;
  if (ship && !isShipmentDone(ship) && Number.isFinite(at) && nowMs - at >= STALE_MS) {
    return { text: `停更 ${Math.floor((nowMs - at) / 3_600_000)} 小时`, tone: "amber", icon: "clock" };
  }
  const due = task.dueAt ? Date.parse(task.dueAt) : NaN;
  if (Number.isFinite(due) && due < nowMs) return { text: "已逾期", tone: "amber" };
  if (task.type === "manual") return null;
  if (task.type === "pickup") return { text: typeLabel, tone: "teal" };
  if (task.type === "customs" || task.type === "payment") return { text: typeLabel, tone: "amber" };
  return { text: typeLabel, tone: "neutral" };
}
