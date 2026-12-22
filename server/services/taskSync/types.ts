/** 待办对接：每家要做的事都一样——列出没完成的、看一条、改完成、改截止。 */
import type { TaskProvider } from "../../../shared/contracts/taskSync.ts";

/** 截止：只有日期（"2026-12-25"），或具体时间（ISO）。 */
export type RemoteDue = string | null;

export type RemoteTask = {
  id: string;
  container: string | null;
  title: string;
  done: boolean;
  due: RemoteDue;
  /** 打开原文的 https 链接 */
  url: string | null;
};

export type RemoteRef = Pick<RemoteTask, "id" | "container">;

export type TaskConnector = {
  provider: TaskProvider;
  /** 没完成的；more = 太多，没列全 */
  listOpen(max: number): Promise<{ tasks: RemoteTask[]; more: boolean }>;
  /** 一条现在的样子；删了、看不到了 = null */
  get(ref: RemoteRef): Promise<RemoteTask | null>;
  setDone(ref: RemoteRef, done: boolean): Promise<void>;
  /** 返回外面存下来的样子（Google Tasks 只存日期）。没有截止这一栏时返回 undefined。 */
  setDue(ref: RemoteRef, due: RemoteDue): Promise<RemoteDue | undefined>;
};

/** stop = 这次别再往下试了（没授权、连不上、太频繁）。 */
export class TaskSyncError extends Error {
  readonly stop: boolean;
  constructor(message: string, stop = false) {
    super(message);
    this.stop = stop;
  }
}

const DAY = /^\d{4}-\d{2}-\d{2}$/;
export const isDay = (due: string) => DAY.test(due);

const shanghaiDay = (d: Date) => new Date(d.getTime() + 8 * 3_600_000).toISOString().slice(0, 10);

/** 看板上只填日期 = 当天 23:59（北京时间，和「新建事项」一样）。 */
export function toBoardDue(due: RemoteDue): Date | null {
  if (!due) return null;
  const at = new Date(isDay(due) ? `${due}T23:59:00+08:00` : due);
  return Number.isNaN(at.getTime()) ? null : at;
}

export function fromBoardDue(at: Date | null): RemoteDue {
  if (!at) return null;
  const day = shanghaiDay(at);
  return at.getTime() === toBoardDue(day)!.getTime() ? day : at.toISOString();
}

/** 只要日期那部分（北京时间）。 */
export const dayOnly = (due: string) => (isDay(due) ? due : shanghaiDay(new Date(due)));

/** 看不见的控制字符、方向字符去掉（表情里的连接符留着）。 */
const INVISIBLE = /(?!\u200D)[\p{Cf}\p{Cc}]/gu;
export const cleanTitle = (v: unknown) => (typeof v === "string" ? v.replace(/\s+/g, " ").replace(INVISIBLE, "").replace(/\s+/g, " ").trim().slice(0, 300) : "") || "（没有标题）";
export const httpsUrl = (v: unknown) => (typeof v === "string" && /^https:\/\/\S+$/.test(v) && v.length <= 2000 ? v : null);
