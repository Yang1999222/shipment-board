/**
 * v2.22.1：物流时间读成日期。查件服务给的时间格式五花八门，读不出来以前会在写库时抛
 * 「Invalid time value」，整轮查件就停了。这里多认几种写法，实在读不出返回 null（调用方跳过那一条）。
 *
 * 认的写法：ISO / 「2026-12-11 19:20:34」/「2026/12/11 19:20」（交给 Date）、
 * 「2026年12月11日 19时20分34秒」「2026年12月11日 星期五 19:20」、
 * 「20261211192034」「20261211」、10 位秒 / 13 位毫秒时间戳，
 * 以及时区写成一位小时的「2026-12-11T19:29:29+8:00」（TrackingMore 给顺丰的就是这样）。
 * 没写时区的照旧按本机时区（和以前一样）。
 */
const MIN_YEAR = 1990;
const MAX_YEAR = 2100;

const ok = (d: Date): Date | null => {
  const t = d.getTime();
  if (!Number.isFinite(t)) return null;
  const y = d.getUTCFullYear();
  return y >= MIN_YEAR && y <= MAX_YEAR ? d : null;
};

export function parseEventTime(raw: unknown): Date | null {
  if (raw instanceof Date) return ok(raw);
  if (typeof raw === "number") return ok(new Date(raw < 1e12 ? raw * 1000 : raw));
  let s = String(raw ?? "").trim();
  if (!s) return null;
  if (/^\d{13}$/.test(s)) return ok(new Date(Number(s)));
  if (/^\d{10}$/.test(s)) return ok(new Date(Number(s) * 1000));
  const compact = /^(\d{4})(\d{2})(\d{2})(?:(\d{2})(\d{2})(\d{2})?)?$/.exec(s);
  if (compact) {
    const [, y, mo, d, h = "00", mi = "00", se = "00"] = compact;
    return ok(new Date(`${y}-${mo}-${d}T${h}:${mi}:${se}`));
  }
  // 时区写成一位小时（TrackingMore 给顺丰的「+8:00」「+8」）：补成 +08:00
  s = s.replace(/([+-])(\d)(?::?(\d{2}))?$/, (_, sign, h, m) => `${sign}0${h}:${m || "00"}`);
  const direct = new Date(s);
  if (Number.isFinite(direct.getTime())) return ok(direct);
  // 中文写法
  s = s
    .replace(/[（(]?(星期|周|礼拜)[一二三四五六日天][)）]?/g, " ")
    .replace(/：/g, ":")
    .replace(/(\d{4})\s*年\s*(\d{1,2})\s*月\s*(\d{1,2})\s*[日号]?/, (_, y, m, d) => `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")} `)
    .replace(/(\d{1,2})\s*[时點点]\s*(\d{1,2})\s*分(?:\s*(\d{1,2})\s*秒)?/, (_, h, m, se) => `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:${String(se || "0").padStart(2, "0")}`)
    .replace(/\s+/g, " ")
    .trim();
  const m = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})(?:[ T](\d{1,2}):(\d{2})(?::(\d{2}))?)?/.exec(s);
  if (!m) return null;
  const [, y, mo, d, h = "0", mi = "0", se = "0"] = m;
  const p2 = (v: string) => v.padStart(2, "0");
  return ok(new Date(`${y}-${p2(mo!)}-${p2(d!)}T${p2(h)}:${p2(mi)}:${p2(se)}`));
}

/** 排序用：读不出的算 0。 */
export const eventTimeMs = (raw: unknown): number => parseEventTime(raw)?.getTime() ?? 0;
