/**
 * v2.22.1：物流时间读成日期。查件服务给的时间格式五花八门，读不出来以前会在写库时抛
 * 「Invalid time value」，整轮查件就停了。这里多认几种写法，实在读不出返回 null（调用方跳过那一条）。
 *
 * 认的写法：ISO / 「2026-12-11 19:20:34」/「2026/12/11 19:20」、
 * 「2026年12月11日 19时20分34秒」「2026年12月11日 星期五 19:20」、「31.12.2026 19:20」（先日后月）、
 * 「20261211192034」「20261211」、10 位秒 / 13 位毫秒时间戳，英文写法交给 Date，
 * 以及时区写成一位小时的「2026-12-11T19:29:29+8:00」（TrackingMore 给顺丰的就是这样）。
 *
 * - 没写时区的都当北京时间，不看电脑在哪个时区：不然电脑在美国时，12-31 上午的轨迹会变成 1-1。
 *   各家文档怎么说（2027-01-01 查的公开文档）：17TRACK 的 time_iso 自己带时区；Ship24、AfterShip 说没写时区的是
 *   当地时间，但没说是哪个地方，换算不了；TrackingMore 只说时区可有可无；快递100、快递鸟、顺丰没查到说明。
 * - 没写年份的（「12-31 19:20」「Dec 31, 19:20」）取最近的那一次。交给 Date 会读成 2001 年。
 */
import { MONTHS, monthNo } from "./mailArrival.ts";

const MIN_YEAR = 1990;
const MAX_YEAR = 2100;

const ok = (d: Date): Date | null => {
  const t = d.getTime();
  if (!Number.isFinite(t)) return null;
  const y = d.getUTCFullYear();
  return y >= MIN_YEAR && y <= MAX_YEAR ? d : null;
};

const p2 = (v: string | number) => String(v).padStart(2, "0");
/** 北京时间的年月日时分秒；没有这一天、这个钟点的是 null */
function beijing(y: number, mo: number, d: number, h = 0, mi = 0, se = 0): Date | null {
  const day = new Date(Date.UTC(y, mo - 1, d));
  if (day.getUTCMonth() !== mo - 1 || day.getUTCDate() !== d) return null;
  return ok(new Date(`${y}-${p2(mo)}-${p2(d)}T${p2(h)}:${p2(mi)}:${p2(se)}+08:00`));
}

/** 取出来的年、月、日在第几组，时分秒总在 4、5、6 */
const read = (m: RegExpExecArray, y: number, mo: number, d: number) => {
  const n = (i: number) => Number(m[i] ?? 0);
  return beijing(n(y), n(mo), n(d), n(4), n(5), n(6));
};

/** 供应商偶尔给「1 月 2 日到」的预告：往后一个月以内的算将来，再远的就是去年的 */
const AHEAD_MS = 30 * 86_400_000;
const CLOCK = "(?:[ ,T]+(\\d{1,2}):(\\d{2})(?::(\\d{2}))?)?$";
/** 没写年份的：「12-31」「31.12.」「Dec 31」「31 Dec」 */
const YEARLESS: [RegExp, month: number, day: number][] = [
  [new RegExp(`^(\\d{1,2})[-/](\\d{1,2})${CLOCK}`), 1, 2],
  [new RegExp(`^(\\d{1,2})\\.(\\d{1,2})\\.${CLOCK}`), 2, 1],
  [new RegExp(`^(${MONTHS})\\.? (\\d{1,2})${CLOCK}`, "i"), 1, 2],
  [new RegExp(`^(\\d{1,2})\\.? (${MONTHS})\\.?${CLOCK}`, "i"), 2, 1],
];
function yearless(s: string, now: number): Date | null {
  const year = new Date(now + 8 * 3_600_000).getUTCFullYear();
  for (const [re, month, day] of YEARLESS) {
    const m = re.exec(s);
    if (!m) continue;
    const mo = /^\d/.test(m[month]!) ? Number(m[month]) : monthNo(m[month]!);
    // 2 月 29 日要往回找到有这一天的那年
    for (let y = year + 1; y > year - 8; y--) {
      const t = beijing(y, mo, Number(m[day]), Number(m[3] ?? 0), Number(m[4] ?? 0), Number(m[5] ?? 0));
      if (t && t.getTime() <= now + AHEAD_MS) return t;
    }
  }
  return null;
}

/** 钟点后面写着时区：Z、GMT、PST、+08:00、-0800 */
const ZONED = /\d:\d{2}(?::\d{2}(?:\.\d+)?)?\s*(?:[a-z]{1,5}(?:[+-]\d{1,2}(?::?\d{2})?)?|[+-]\d{2}(?::?\d{2})?)(?:\s*\([^)]*\))?$/i;

export function parseEventTime(raw: unknown, now = Date.now()): Date | null {
  if (raw instanceof Date) return ok(raw);
  if (typeof raw === "number") return ok(new Date(raw < 1e12 ? raw * 1000 : raw));
  let s = String(raw ?? "").trim();
  if (!s) return null;
  if (/^\d{13}$/.test(s)) return ok(new Date(Number(s)));
  if (/^\d{10}$/.test(s)) return ok(new Date(Number(s) * 1000));
  const compact = /^(\d{4})(\d{2})(\d{2})(?:(\d{2})(\d{2})(\d{2})?)?$/.exec(s);
  if (compact) return read(compact, 1, 2, 3);
  s = s
    .replace(/(\d{1,2})(:\d{2}(?::\d{2})?)\s*([ap])m\b/i, (_, h, rest, half) => `${p2((Number(h) % 12) + (/p/i.test(half) ? 12 : 0))}${rest}`)
    // 时区写成一位小时（TrackingMore 给顺丰的「+8:00」「+8」）：补成 +08:00
    .replace(/(:\d{2}(?:\.\d+)?\s*)([+-])(\d)(?::?(\d{2}))?$/, (_, clock, sign, h, m) => `${clock}${sign}0${h}:${m || "00"}`);
  if (ZONED.test(s) || /^\d{4}-\d{2}-\d{2}$/.test(s)) {
    const direct = ok(new Date(s));
    if (direct) return direct;
  }
  // 中文写法
  s = s
    .replace(/[（(]?(星期|周|礼拜)[一二三四五六日天][)）]?/g, " ")
    .replace(/：/g, ":")
    .replace(/(?:(\d{4})\s*年\s*)?(\d{1,2})\s*月\s*(\d{1,2})\s*[日号]?/, (_, y, m, d) => `${y ? `${y}-` : ""}${m}-${d} `)
    .replace(/(\d{1,2})\s*[时點点]\s*(\d{1,2})\s*分(?:\s*(\d{1,2})\s*秒)?/, (_, h, m, se) => `${h}:${p2(m)}:${p2(se || "0")}`)
    .replace(/\s+/g, " ")
    .trim();
  const ymd = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})(?:[ T](\d{1,2}):(\d{2})(?::(\d{2}))?)?/.exec(s);
  if (ymd) return read(ymd, 1, 2, 3);
  const dmy = /^(\d{1,2})\.(\d{1,2})\.(\d{4})(?:,? (\d{1,2}):(\d{2})(?::(\d{2}))?)?$/.exec(s);
  if (dmy) return read(dmy, 3, 2, 1);
  // 写了年份的英文写法交给 Date
  return /\d{4}|\d[-/.]\d{1,2}[-/.]\d/.test(s) ? ok(new Date(`${s} GMT+0800`)) : yearless(s, now);
}

/** 排序用：读不出的算 0。 */
export const eventTimeMs = (raw: unknown): number => parseEventTime(raw)?.getTime() ?? 0;
