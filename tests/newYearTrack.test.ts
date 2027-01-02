/** 跨年前后的轨迹时间：没写年份的、没写时区的。 */
import { describe, expect } from "vitest";
import { shanghaiDay } from "../server/services/eta.ts";
import { parseEventTime } from "../src/domain/eventTime.ts";
import { bj, everywhere } from "./everywhere.ts";

describe("轨迹的时间", () => {
  const read = (raw: string, now: string) => parseEventTime(raw, bj(now).getTime())?.toISOString() ?? null;
  const at = (s: string) => bj(s).toISOString();

  everywhere("没写年份的，算离现在最近的那一次，不会变成 2001 年", () => {
    for (const raw of ["12-31 19:20", "12/31 19:20", "12月31日 19:20", "12月31日 19时20分", "Dec 31, 19:20", "Dec 31 19:20", "31 Dec 19:20", "31. Dezember 19:20", "31.12. 19:20"]) {
      expect(read(raw, "2027-01-02 09:00"), raw).toBe(at("2026-12-31 19:20"));
      expect(read(raw, "2026-12-31 20:00"), raw).toBe(at("2026-12-31 19:20"));
    }
    expect(read("01-02 10:00", "2027-01-02 12:00")).toBe(at("2027-01-02 10:00"));
    // 年底给的「1 月 2 日到」的预告，是明年
    expect(read("01-02 10:00", "2026-12-31 12:00")).toBe(at("2027-01-02 10:00"));
    // 三月的轨迹年底才查：还是今年三月
    expect(read("03-01 10:00", "2026-12-31 12:00")).toBe(at("2026-03-01 10:00"));
    expect(read("12-31", "2027-01-02 09:00")).toBe(at("2026-12-31 00:00"));
    // 读不通的不猜
    for (const raw of ["13-31 10:00", "02-30 10:00", "12-31 25:00", "19:20", "待更新"]) expect(read(raw, "2027-01-02 09:00"), raw).toBeNull();
  });

  everywhere("没写时区的，都当北京时间；写了的照写的", () => {
    const now = "2027-01-02 09:00";
    for (const raw of ["2026-12-31 23:30:00", "2026/12/31 23:30", "2026-12-31T23:30:00", "2026-12-31T23:30:00.000", "2026年12月31日 23时30分", "20261231233000", "December 31, 2026 11:30 PM", "31.12.2026 23:30"])
      expect(read(raw, now), raw).toBe(at("2026-12-31 23:30"));
    // 日点月点年：欧洲写法，先日后月
    expect(read("02.01.2027 10:00", now)).toBe(at("2027-01-02 10:00"));
    // 当地还是 12-31，北京已经是 1-1
    expect(read("2026-12-31T20:00:00+01:00", now)).toBe(at("2027-01-01 03:00"));
    expect(read("2026-12-31T20:00:00-8:00", now)).toBe(at("2027-01-01 12:00"));
    expect(read("2026-12-31 20:00:00 -0800", now)).toBe(at("2027-01-01 12:00"));
    expect(read("2026-12-31T20:00:00Z", now)).toBe(at("2027-01-01 04:00"));
    expect(read("Thu, 31 Dec 2026 20:00:00 GMT", now)).toBe(at("2027-01-01 04:00"));
    // 当地已经是 1-1，北京还是 12-31
    expect(read("2027-01-01T00:30:00+09:00", now)).toBe(at("2026-12-31 23:30"));
    // 只有日期的还是那天；记成哪一刻和以前存的一样，再查一次不会多出一条
    expect(read("2026-12-31", now)).toBe("2026-12-31T00:00:00.000Z");
    expect(shanghaiDay(parseEventTime("2026-12-31")!.getTime())).toBe("2026-12-31");
  });
});
