/** v2.60.2：上海日期改成固定 +8 小时后，和原来的格式器写法逐一对得上。 */
import { describe, expect, it } from "vitest";
import { shanghaiDay } from "../server/services/eta.ts";
import { stamp } from "../src/lib/transitMapApi.ts";

const oldDay = (ms: number) => new Date(ms).toLocaleDateString("en-CA", { timeZone: "Asia/Shanghai" });
const oldStamp = (iso: string) => {
  const s = new Date(iso).toLocaleString("sv-SE", { timeZone: "Asia/Shanghai" });
  return `${s.slice(5, 10)} ${s.slice(11, 16)}`;
};

describe("上海日期（固定 +8）", () => {
  it("跨午夜、跨年、闰日、很早和很晚的时间都与原写法一致", () => {
    const points = [
      "2026-12-31T15:59:59.999Z", "2026-12-31T16:00:00.000Z", "2024-02-28T16:00:00Z", "2024-02-29T15:59:59Z",
      "1970-01-01T00:00:00Z", "2000-06-15T23:30:00Z", "2099-12-31T16:00:00Z", "2026-03-08T02:30:00Z", "2026-11-01T06:30:00Z",
    ].map((s) => Date.parse(s));
    for (let ms = Date.parse("2025-01-01T00:00:00Z"); ms < Date.parse("2027-01-01T00:00:00Z"); ms += 3_600_000 * 7 + 61_000) points.push(ms);
    for (const ms of points) expect(shanghaiDay(ms)).toBe(oldDay(ms));
    expect(shanghaiDay(Number.NaN)).toBe("Invalid Date");
  });

  it("地图上的「MM-DD HH:mm」与原写法一致，空和坏时间回空", () => {
    for (let ms = Date.parse("2026-01-01T00:00:00Z"); ms < Date.parse("2026-12-31T00:00:00Z"); ms += 3_600_000 * 5 + 17_000) {
      const iso = new Date(ms).toISOString();
      expect(stamp(iso, ms)).toBe(oldStamp(iso));
    }
    expect(stamp("2026-12-31T16:05:00+00:00", Date.parse("2027-01-02T00:00:00Z"))).toBe("01-01 00:05");
    expect(stamp(null)).toBe("");
    expect(stamp("not a date")).toBe("");
  });
});
