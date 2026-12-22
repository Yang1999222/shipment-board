/** v2.17.3：自动备份挑没人用的时候跑；页面自己定时拉的接口不算「有人在用」。 */
import { afterEach, describe, expect, it } from "vitest";
import { msSinceUserRequest, noteRequest, resetActivity } from "../../server/http/activity.ts";
import { BACKUP_IDLE_MS, BACKUP_MAX_DEFER_MS, backupMayRunNow } from "../../server/services/autoBackup.ts";

describe("有人在用", () => {
  afterEach(() => resetActivity());

  it("启动后没人用过 = 一直空闲", () => {
    expect(msSinceUserRequest(1_000)).toBe(Infinity);
  });

  it("页面定时拉的和健康检查不算；别的接口、写操作都算", () => {
    noteRequest("GET", "/api/health", 1_000);
    noteRequest("GET", "/api/sync/notion", 1_000);
    noteRequest("GET", "/api/sync/status", 1_000);
    noteRequest("GET", "/api/google/status", 1_000);
    noteRequest("GET", "/assets/index.js", 1_000);
    expect(msSinceUserRequest(2_000)).toBe(Infinity);
    noteRequest("GET", "/api/orders", 5_000);
    expect(msSinceUserRequest(6_000)).toBe(1_000);
    noteRequest("POST", "/api/sync/notion", 9_000);
    expect(msSinceUserRequest(9_500)).toBe(500);
  });
});

describe("backupMayRunNow", () => {
  const due = 1_000_000;
  it("安静够久就备份", () => {
    expect(backupMayRunNow({ now: due, dueAt: due, sinceUserRequestMs: BACKUP_IDLE_MS })).toBe(true);
    expect(backupMayRunNow({ now: due, dueAt: due, sinceUserRequestMs: Infinity })).toBe(true);
  });
  it("刚有人用过就等", () => {
    expect(backupMayRunNow({ now: due + 60_000, dueAt: due, sinceUserRequestMs: 10_000 })).toBe(false);
  });
  it("一直有人用：到点后最多推迟 3 小时，之后照样备份", () => {
    expect(backupMayRunNow({ now: due + BACKUP_MAX_DEFER_MS - 1, dueAt: due, sinceUserRequestMs: 0 })).toBe(false);
    expect(backupMayRunNow({ now: due + BACKUP_MAX_DEFER_MS, dueAt: due, sinceUserRequestMs: 0 })).toBe(true);
  });
});
