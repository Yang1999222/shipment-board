import { describe, expect, it } from "vitest";
import {
  CATCH_UP_MS,
  MIN_DELAY_MS,
  checkSyncSchedule,
  defaultSyncSchedule,
  nextSyncAt,
  shanghaiDateTimeMs,
  syncScheduleLabel,
  type SyncScheduleConfig,
} from "../server/services/syncSchedule.ts";

const sh = (s: string) => shanghaiDateTimeMs(s)!;
const times = (over: Partial<SyncScheduleConfig> = {}): SyncScheduleConfig => ({
  ...defaultSyncSchedule(),
  mode: "times",
  times: ["08:00", "20:00"],
  ...over,
});

describe("sync schedule", () => {
  it("reads Shanghai date-times and rejects impossible ones", () => {
    expect(new Date(sh("2026-12-10T08:00")).toISOString()).toBe("2026-12-10T00:00:00.000Z");
    expect(shanghaiDateTimeMs("2026-02-30T08:00")).toBeNull();
    expect(shanghaiDateTimeMs("2026-12-10 08:00")).toBeNull();
  });

  it("times mode: next clock time on an allowed weekday", () => {
    // Thu 2026-12-10 09:00 → 20:00 the same day
    expect(nextSyncAt(times(), sh("2026-12-10T08:00"), sh("2026-12-10T09:00"))).toBe(sh("2026-12-10T20:00"));
    // workdays only, Fri 21:00 → Mon 08:00
    expect(nextSyncAt(times({ weekdays: [1, 2, 3, 4, 5] }), sh("2026-12-11T20:00"), sh("2026-12-11T21:00"))).toBe(
      sh("2026-12-14T08:00"),
    );
    // Sunday only
    expect(nextSyncAt(times({ times: ["10:30"], weekdays: [7] }), 0, sh("2026-12-10T09:00"))).toBe(sh("2026-12-13T10:30"));
  });

  it("runs a slot missed while the board was off, once", () => {
    const now = sh("2026-12-10T09:30");
    // last sync yesterday evening, 08:00 missed → soon
    expect(nextSyncAt(times(), sh("2026-12-09T20:00"), now)).toBe(now + MIN_DELAY_MS);
    // already caught up at 09:00 → the evening slot
    expect(nextSyncAt(times(), sh("2026-12-10T09:00"), now)).toBe(sh("2026-12-10T20:00"));
    // missed too long ago → not caught up
    const late = sh("2026-12-10T08:00") + CATCH_UP_MS + 60_000;
    expect(nextSyncAt(times(), sh("2026-12-09T20:00"), late)).toBe(sh("2026-12-10T20:00"));
  });

  it("interval mode times from the last run; off plans only one-off dates", () => {
    const now = sh("2026-12-10T09:00");
    const every = { ...defaultSyncSchedule(), everyMinutes: 360 };
    expect(nextSyncAt(every, now - 3_600_000, now)).toBe(now + 5 * 3_600_000);
    expect(nextSyncAt(every, 0, now)).toBe(now + MIN_DELAY_MS);
    const off: SyncScheduleConfig = { ...defaultSyncSchedule(), mode: "off" };
    expect(nextSyncAt(off, 0, now)).toBeNull();
    expect(nextSyncAt({ ...off, dates: ["2026-12-20T09:30"] }, 0, now)).toBe(sh("2026-12-20T09:30"));
    // a one-off date comes before the next fixed time
    expect(nextSyncAt(times({ dates: ["2026-12-10T12:15"] }), now, now)).toBe(sh("2026-12-10T12:15"));
  });

  it("validates what the page sends", () => {
    const now = sh("2026-12-10T09:00");
    const ok = checkSyncSchedule(
      { mode: "times", everyMinutes: 360, times: ["20:00", "08:00", "08:00"], weekdays: [5, 1], dates: ["2026-12-20T09:30", "2026-12-01T09:00"] },
      now,
    );
    expect(ok).toEqual({
      ok: true,
      value: { mode: "times", everyMinutes: 360, times: ["08:00", "20:00"], weekdays: [1, 5], dates: ["2026-12-20T09:30"] },
    });
    expect(checkSyncSchedule({ mode: "times", times: [], weekdays: [1] }, now).ok).toBe(false);
    expect(checkSyncSchedule({ mode: "times", times: ["8:00"] }, now).ok).toBe(false);
    expect(checkSyncSchedule({ mode: "times", times: ["08:00"], weekdays: [] }, now).ok).toBe(false);
    expect(checkSyncSchedule({ mode: "interval", everyMinutes: 7 }, now).ok).toBe(false);
    expect(checkSyncSchedule({ mode: "weekly" }, now).ok).toBe(false);
    expect(checkSyncSchedule({ mode: "off", dates: ["2026-13-01T09:00"] }, now).ok).toBe(false);
  });

  it("labels the schedule", () => {
    const now = sh("2026-12-10T09:00");
    expect(syncScheduleLabel(times(), now)).toBe("每天 08:00、20:00");
    expect(syncScheduleLabel(times({ weekdays: [1, 2, 3, 4, 5], dates: ["2026-12-20T09:30"] }), now)).toBe(
      "工作日 08:00、20:00 · 另有 1 个指定时间",
    );
    expect(syncScheduleLabel(times({ weekdays: [2, 4] }), now)).toBe("每周二、四 08:00、20:00");
    expect(syncScheduleLabel(defaultSyncSchedule(), now)).toBe("每 6 小时");
  });
});
