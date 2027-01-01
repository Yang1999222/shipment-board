/**
 * v2.40.0 运单详情 · 时间规范（Stitch v1.7.1 `78.md` 第一节、「运单详情 · 优先跟进」）：
 * 头部 5 格时间概览和按日期分组的倒序时间线用到的纯函数。全部按北京时间。
 */
import { FUTURE_GRACE_MS } from "../../shared/domain/packageLight.ts";
import { formatRelativeZh } from "./relativeTime.ts";
import { dayInYear, minuteInYear, shanghaiMinute } from "./shanghaiTime.ts";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const SHANGHAI_MS = 8 * HOUR;
const WEEKDAYS = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"];

export function toMs(iso: string | Date | null | undefined): number | null {
  if (!iso) return null;
  const ms = typeof iso === "string" ? Date.parse(iso) : iso.getTime();
  return Number.isFinite(ms) ? ms : null;
}

/** "YYYY-MM-DD" → "周五"（按日历日，不受时区影响）。 */
export function weekdayOfDay(day: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(day);
  if (!m) return "";
  return WEEKDAYS[new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]))).getUTCDay()] || "";
}

/** ms → { day: "2026-12-11", md: "12-11", time: "08:40" }（北京时间）。 */
export function shanghaiParts(ms: number): { day: string; md: string; time: string } {
  const s = shanghaiMinute(ms); // "YYYY-MM-DD HH:mm"
  return { day: s.slice(0, 10), md: s.slice(5, 10), time: s.slice(11, 16) };
}

/** "12-11 08:40"，不是今年的带上年份；没有时间时 ""。 */
export function mdTime(iso: string | null | undefined, nowMs = Date.now()): string {
  const ms = toMs(iso);
  return ms === null ? "" : minuteInYear(ms, nowMs);
}

/** 两条轨迹之间隔了多久："间隔 1 天 6 小时" / "间隔 3 小时" / "间隔 25 分钟" / "间隔不到 1 分钟"。 */
export function gapText(newerMs: number, olderMs: number): string {
  const d = Math.max(0, newerMs - olderMs);
  const days = Math.floor(d / DAY);
  const hours = Math.floor((d % DAY) / HOUR);
  const minutes = Math.floor((d % HOUR) / 60_000);
  if (days) return `间隔 ${days} 天${hours ? ` ${hours} 小时` : ""}`;
  if (hours) return `间隔 ${hours} 小时${minutes && hours < 6 ? ` ${minutes} 分钟` : ""}`;
  if (minutes) return `间隔 ${minutes} 分钟`;
  return "间隔不到 1 分钟";
}

/** 预计送达倒计时："还剩 6 天" / "就是今天" / "已过 2 天"（按北京时间的日历日）。 */
export function etaCountdown(etaDay: string, nowMs = Date.now()): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(etaDay);
  if (!m) return "";
  const target = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  const today = Date.parse(`${new Date(nowMs + SHANGHAI_MS).toISOString().slice(0, 10)}T00:00:00Z`);
  const diff = Math.round((target - today) / DAY);
  if (diff === 0) return "就是今天";
  return diff > 0 ? `还剩 ${diff} 天` : `已过 ${-diff} 天`;
}

/** 标题就是原文、或者原文后面加了个地方「（Shanghai City）」：原文不用再写一遍 */
export const sameWords = (raw: string, title: string): boolean => {
  const [r, t] = [raw.trim(), title.trim()];
  return r === t || (t.startsWith(r) && /^ ?（[^（）]*）$/.test(t.slice(r.length)));
};

export type TimelineInput = {
  key: string;
  title: string;
  occurredAt: string;
  place: string | null;
  raw: string | null;
  /** 服务端标的最后轨迹 */
  latest?: boolean;
};

export type TimelineRow = TimelineInput & {
  ms: number | null;
  time: string;
  relative: string;
  /** 比现在晚 1 小时以上（承运商时区写错，或者是预告）：不算最新 */
  future: boolean;
  /** 和下一条（更早的）之间隔了多久；最后一条或没有时间时为 "" */
  gapToOlder: string;
};

/** 「3 小时后」「2 天后」 */
const untilText = (ms: number) => (ms < DAY ? `${Math.floor(ms / HOUR)} 小时后` : `${Math.floor(ms / DAY)} 天后`);

export type TimelineDay = { day: string; label: string; rows: TimelineRow[] };

/**
 * 倒序时间线按日期分组：同一天的放在一个「12-11 周五」标题下，每条左边只写 HH:mm，
 * 相邻两条之间写间隔。没有时间的轨迹放在最后一组「时间不详」。
 * 输入按新到旧排；这里不重排，只按日期切开。
 */
export function groupTimeline(rows: TimelineInput[], nowMs = Date.now()): TimelineDay[] {
  const withMs: TimelineRow[] = rows.map((r) => {
    const ms = toMs(r.occurredAt);
    const future = ms !== null && ms > nowMs + FUTURE_GRACE_MS;
    return {
      ...r,
      ms,
      future,
      time: ms === null ? "--:--" : shanghaiParts(ms).time,
      relative: ms === null ? "" : future ? untilText(ms - nowMs) : formatRelativeZh(r.occurredAt, nowMs),
      gapToOlder: "",
    };
  });
  for (let i = 0; i < withMs.length - 1; i++) {
    const a = withMs[i]!.ms;
    const b = withMs[i + 1]!.ms;
    if (a !== null && b !== null) withMs[i]!.gapToOlder = gapText(a, b);
  }
  const out: TimelineDay[] = [];
  const unknown: TimelineRow[] = [];
  for (const r of withMs) {
    if (r.ms === null) {
      unknown.push(r);
      continue;
    }
    const p = shanghaiParts(r.ms);
    const last = out[out.length - 1];
    if (last && last.day === p.day) last.rows.push(r);
    else out.push({ day: p.day, label: `${dayInYear(p.day, nowMs)} ${weekdayOfDay(p.day)}`, rows: [r] });
  }
  if (unknown.length) out.push({ day: "", label: "时间不详", rows: unknown });
  return out;
}
